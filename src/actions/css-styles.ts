/**
 * `page_styles` (0.9.1): the CSS that makes one element look the way it does.
 *
 * Read-only, through the debugger BrowserZap already holds: the element is
 * resolved exactly as `page_measure` resolves it (the page engine's matcher, so
 * an ambiguous target is refused rather than guessed), and the browser is then
 * asked about the node it resolved to — CSS.getMatchedStylesForNode gives the
 * matched rules with their origin, selector, @media/@container/@layer/@supports
 * wrappers, declarations and source position, and CSS.getComputedStyleForNode
 * gives the values that actually applied, including custom properties.
 *
 * Two deliberate limits:
 *   - Only CSS is returned. The element's text, its attribute values, its
 *     `style` attribute block and its presentational attributes
 *     (CSS.getMatchedStylesForNode's `attributesStyle`) are never returned: this
 *     tool answers "why does it look like this", not "what does it contain".
 *   - Everything is bounded (rules, declarations, custom properties, computed
 *     values), and the result says when it was cut short.
 *
 * A page target is a ref/role/name, not a CSS selector, so DOM.querySelector
 * cannot be used: the node is the one at the target's own centre
 * (DOM.getNodeForLocation), confirmed against the box the engine measured
 * (DOM.getBoxModel) — and, when the centre belongs to a nested child, the
 * ancestor whose box is the target's, found through the tracked DOM tree.
 */

import { onCdpEvent } from './cdp-events';
import type { ActionResult } from '../types/protocol';
import type { EngineFailure } from '../types/engine';
import { originAllowed, originOf, pageState, type ActionContext, type Params } from './context';
import { cdp, ensureDebuggerAttached } from './input';
import { engine } from './engine-client';
import { redactCssUrls, redactUrl } from './secret-redact';
import { ActionFailure, completed, failed, fromEngine } from './results';

// ─── Bounds ─────────────────────────────────────────────────────────────────
//
// A big app's element matches hundreds of rules from a dozen style sheets. The
// answer has to fit in one transfer and stay readable, so every list is capped
// and the result says what was dropped.

const MAX_RULES = 200;
const MAX_DECLARATIONS = 400;
const MAX_PER_RULE = 40;
const MAX_COMPUTED = 200;
const MAX_CUSTOM_PROPERTIES = 100;
const MAX_SHEETS = 500;
const MAX_TREE_NODES = 50_000;
const MAX_ANCESTORS = 40;
const SELECTOR_MAX = 300;
const VALUE_MAX = 300;

/** A CSS value for the result: the addresses inside `url(…)` lose their credentials (a signed image), then it is cut to size. */
function cssValue(raw: string): string {
  return clip(redactCssUrls(raw), VALUE_MAX);
}
const CONDITION_MAX = 200;
const URL_MAX = 300;
/** Box sizes are compared in CSS pixels; a transformed element can be a hair off. */
const BOX_TOLERANCE = 1.5;

// ─── The page's style sheets, for a rule's source position ───────────────────

interface SheetInfo {
  url: string;
  /** 0-based line of the <style> block in its document, for an inline sheet. */
  startLine: number;
}

/** Per tab: styleSheetId → where the sheet came from. Per debugger session, so it is dropped on detach. */
const sheets = new Map<number, Map<string, SheetInfo>>();

function sheetFor(tabId: number): Map<string, SheetInfo> {
  let map = sheets.get(tabId);
  if (!map) {
    map = new Map();
    sheets.set(tabId, map);
  }
  return map;
}

// Chrome replays every sheet it knows about when the CSS domain is enabled, which
// is what makes the source position of a rule knowable at all: the rule itself
// carries a styleSheetId, and this event carries that sheet's URL.
onCdpEvent(['CSS.styleSheetAdded', 'CSS.styleSheetRemoved'], (source, method, params) => {
  const tabId = source.tabId;
  if (tabId === undefined) return;
  if (method === 'CSS.styleSheetAdded') {
    const header = (params as { header?: { styleSheetId?: string; sourceURL?: string; startLine?: number } } | undefined)?.header;
    const id = header?.styleSheetId;
    if (!id) return;
    const map = sheetFor(tabId);
    if (map.size >= MAX_SHEETS && !map.has(id)) return;
    map.set(id, {
      url: typeof header?.sourceURL === 'string' ? header.sourceURL : '',
      startLine: typeof header?.startLine === 'number' ? header.startLine : 0,
    });
    return;
  }
  if (method === 'CSS.styleSheetRemoved') {
    const id = (params as { styleSheetId?: string } | undefined)?.styleSheetId;
    if (id) sheets.get(tabId)?.delete(id);
  }
});

chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId !== undefined) sheets.delete(source.tabId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  sheets.delete(tabId);
});

// ─── CDP shapes (only the fields this action reads) ──────────────────────────

interface CssProperty {
  name?: string;
  value?: string;
  important?: boolean;
  implicit?: boolean;
  disabled?: boolean;
  /** Where the declaration is in the source. Present on what the author wrote; absent on Chrome's parsed copies. */
  range?: unknown;
}

interface CssStyle {
  cssProperties?: CssProperty[];
  cssText?: string;
}

interface CssText {
  text?: string;
}

interface CssRule {
  styleSheetId?: string;
  selectorList?: { text?: string };
  /** user-agent | injected | user | author | inspector | regular */
  origin?: string;
  style?: CssStyle;
  media?: CssText[];
  containerQueries?: CssText[];
  layers?: CssText[];
  supports?: CssText[];
  startingLine?: number;
}

interface RuleMatch {
  rule: CssRule;
  matchingSelectors?: number[];
}

interface MatchedStyles {
  inlineStyle?: CssStyle;
  attributesStyle?: CssStyle;
  matchedCSSRules?: RuleMatch[];
  pseudoElements?: Array<{ pseudoType?: string; matches?: RuleMatch[] }>;
  inherited?: Array<{ matchedCSSRules?: RuleMatch[] }>;
}

interface ComputedEntry {
  name: string;
  value: string;
}

interface BoxModel {
  model?: { border?: number[]; width?: number; height?: number };
}

interface DomNode {
  nodeId: number;
  parentId?: number;
  backendNodeId?: number;
  children?: DomNode[];
}

/** What the page engine's `measure` operation returns, of what is used here. */
interface MeasureResult {
  ok: boolean;
  ref?: string;
  role?: string;
  box?: {
    x: number;
    y: number;
    width: number;
    height: number;
    viewport?: { x: number; y: number };
    offscreen?: boolean;
  };
}

// ─── Result shapes ───────────────────────────────────────────────────────────

export type RuleOrigin = 'user-agent' | 'user' | 'author' | 'injected' | 'inspector' | 'unknown';

export interface Declaration {
  property: string;
  value: string;
  /** A more specific rule already set this property, so this one does not apply. */
  overloaded: boolean;
}

export interface MatchedRule {
  origin: RuleOrigin;
  /** The rule's own selector list; '' for a style sheet rule Chrome reports without one. */
  selector: string;
  media: string[];
  container: string[];
  layer: string[];
  supports: string[];
  declarations: Declaration[];
  source: { url: string; line?: number } | null;
}

export interface SeenCustomProperty {
  name: string;
  value: string;
  /** False when the property is declared but Chrome resolved no value for the element. */
  resolved: boolean;
}

export interface SeenValue {
  property: string;
  value: string;
}

// ─── Small helpers ───────────────────────────────────────────────────────────

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function texts(list: CssText[] | undefined): string[] {
  return (list ?? [])
    .map((entry) => (typeof entry.text === 'string' ? clip(entry.text, CONDITION_MAX) : ''))
    .filter(Boolean);
}

/**
 * The cascade origin of a rule, in the four layers the tool contract names.
 * 'regular' is CDP's legacy spelling for a plain author rule; a rule Chrome
 * reports without an origin is reported as unknown rather than guessed.
 */
function ruleOrigin(value: string | undefined): RuleOrigin {
  if (value === 'user-agent' || value === 'user' || value === 'injected' || value === 'inspector') return value;
  if (value === 'author' || value === 'regular') return 'author';
  return 'unknown';
}

/** The page must be a real http(s) page the session may act on — the same gate every page action uses. */
async function requirePage(ctx: ActionContext): Promise<{ url: string; origin: string }> {
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(ctx.tabId);
  } catch {
    throw new ActionFailure('NO_ACTIVE_TAB', 'The session tab no longer exists.');
  }
  const url = tab.url ?? '';
  if (!/^https?:/i.test(url)) {
    throw new ActionFailure(
      'UNSUPPORTED_PAGE',
      url === 'about:blank' || !url
        ? 'This tab has no web page yet.'
        : `BrowserZap only reads styles on http(s) pages; this tab shows ${url.split(':')[0]}:.`,
      { nextAction: 'Call browser_navigate with an http(s) URL.' },
    );
  }
  const origin = originOf(url);
  if (!originAllowed(ctx, origin)) {
    throw new ActionFailure('POLICY_BLOCKED', `${origin} is outside the allowed origins for this session.`);
  }
  return { url, origin };
}

// ─── Resolving the target to a DOM node ──────────────────────────────────────

/** The border box's size, in CSS pixels, from DOM.getBoxModel's quad. */
function quadSize(quad: number[] | undefined): { width: number; height: number } | null {
  if (!quad || quad.length < 8) return null;
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < 8; i += 2) {
    xs.push(quad[i]);
    ys.push(quad[i + 1]);
  }
  return { width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
}

async function boxOf(tabId: number, nodeId: number): Promise<{ width: number; height: number } | null> {
  const model = await cdp<BoxModel>(tabId, 'DOM.getBoxModel', { nodeId }).catch(() => null);
  return quadSize(model?.model?.border);
}

/** Is this node the element the engine measured? Its border box is the measured box. */
async function boxMatches(tabId: number, nodeId: number, box: { width: number; height: number }): Promise<boolean> {
  const size = await boxOf(tabId, nodeId);
  if (!size) return false;
  return Math.abs(size.width - box.width) <= BOX_TOLERANCE && Math.abs(size.height - box.height) <= BOX_TOLERANCE;
}

/**
 * nodeId → parentId for the whole tracked document, so an ancestor can be walked
 * up to. Only read when the point lands on a nested child, which is the case that
 * needs it; the tree can be large, so the walk is bounded too.
 */
function parentIndex(root: DomNode): Map<number, number | undefined> {
  const parents = new Map<number, number | undefined>();
  const stack: DomNode[] = [root];
  while (stack.length && parents.size < MAX_TREE_NODES) {
    const node = stack.pop()!;
    parents.set(node.nodeId, node.parentId);
    for (const child of node.children ?? []) stack.push(child);
  }
  return parents;
}

interface NodePoint {
  nodeId?: number;
  backendNodeId?: number;
}

/**
 * The node for the element the engine resolved.
 *
 * A page target has no CSS selector, so the DOM is asked for the node at the
 * target's own centre (the same point a trusted click uses), and that node is
 * accepted only when its box is the measured one. A centre that lands on a nested
 * `<span>` or `<a>` is walked up: the first ancestor whose box is the target's is
 * the target. Anything else is refused rather than answered with another
 * element's styles.
 */
/**
 * The node by the structural path the engine computed for the element it resolved — no hit test, so an overlay
 * over the element (BrowserZap's own cursor or border, a page's sticky banner) cannot get in the way. Accepted only
 * when its box is the measured one; anything else falls back to the hit test.
 */
async function nodeByPath(
  tabId: number,
  rootId: number,
  path: string | null,
  box: { width: number; height: number },
): Promise<{ nodeId: number; how: 'path' } | null> {
  if (!path) return null;
  const found = await cdp<{ nodeId?: number }>(tabId, 'DOM.querySelector', { nodeId: rootId, selector: path }).catch(() => null);
  const nodeId = found?.nodeId ?? 0;
  if (!nodeId || !await boxMatches(tabId, nodeId, box)) return null;
  return { nodeId, how: 'path' };
}

async function locateNode(
  tabId: number,
  box: NonNullable<MeasureResult['box']>,
  parents: Map<number, number | undefined>,
): Promise<{ nodeId: number; how: 'point' | 'ancestor' }> {
  const view = box.viewport ?? { x: box.x, y: box.y };
  const x = Math.round(view.x + box.width / 2);
  const y = Math.round(view.y + box.height / 2);
  const at = await cdp<NodePoint>(tabId, 'DOM.getNodeForLocation', {
    x,
    y,
    includeUserAgentShadowDOM: true,
    ignorePointerEventsNone: true,
  }).catch(() => null);
  let nodeId = at?.nodeId ?? 0;
  if (!nodeId && at?.backendNodeId) {
    const { nodeIds } = await cdp<{ nodeIds: number[] }>(tabId, 'DOM.pushNodesByBackendIdsToFrontend', {
      backendNodeIds: [at.backendNodeId],
    }).catch(() => ({ nodeIds: [] as number[] }));
    nodeId = nodeIds[0] ?? 0;
  }
  if (nodeId && await boxMatches(tabId, nodeId, box)) return { nodeId, how: 'point' };

  // The centre belongs to a child: the target is an ancestor of it.
  let current = nodeId;
  for (let depth = 0; current && depth < MAX_ANCESTORS; depth += 1) {
    const parent = parents.get(current);
    if (!parent) break;
    if (await boxMatches(tabId, parent, box)) return { nodeId: parent, how: 'ancestor' };
    current = parent;
  }
  throw new ActionFailure(
    'TARGET_NOT_INTERACTABLE',
    'The element could not be identified in the rendered DOM: the point at its centre belongs to another element, and no ancestor matched its measured box.',
    {
      evidence: { box: { x: box.x, y: box.y, width: box.width, height: box.height } },
      nextAction: 'Target the element itself (a ref from page_inspect), or the nested element that covers it, and call again.',
    },
  );
}

// ─── The action ──────────────────────────────────────────────────────────────

/**
 * `page_styles { target }`: the matched rules for one element, highest
 * precedence first, with the declarations an earlier rule overloads marked, the
 * custom properties resolved for the element and the computed values of the
 * properties that appear.
 */
export async function doStyles(id: string, ctx: ActionContext, params: Params): Promise<ActionResult> {
  await requirePage(ctx);
  const tabId = ctx.tabId;

  // The same resolver element_click and page_measure use: exact, and an
  // ambiguous target is refused with candidates rather than guessed.
  const measured = await engine<MeasureResult & { path?: string | null }>(tabId, 'measure', { target: params.target, withPath: true });
  if (!measured.ok) throw fromEngine(measured as unknown as EngineFailure);
  const box = measured.box;
  if (!box || box.width <= 0 || box.height <= 0) {
    throw new ActionFailure('TARGET_NOT_INTERACTABLE',
      'The element has no visible box, so the browser has no rendered style for it.', {
        nextAction: 'Target an element that is rendered (a parent, or the element once it is shown).',
      });
  }
  if (box.offscreen) {
    throw new ActionFailure('TARGET_NOT_INTERACTABLE',
      'The element is outside the viewport, so it cannot be located in the rendered DOM.', {
        nextAction: 'Scroll it into view (browser_scroll, or bring it into view with that action), then call page_styles again.',
      });
  }

  try {
    await ensureDebuggerAttached(tabId);
  } catch (err) {
    return failed(id, 'PERMISSION_REQUIRED',
      `Chrome refused BrowserZap's debugger, so the styles could not be read (${err instanceof Error ? err.message : String(err)}).`, {
        nextAction: 'Ask the user to allow BrowserZap to control this tab, or to hand control back in the side panel.',
      }, await pageState(tabId));
  }

  // Fresh sheet headers for this call: they are replayed when the domain is
  // enabled, and the map must not describe sheets from an earlier page.
  sheets.get(tabId)?.clear();
  let matched: MatchedStyles = {};
  let computedStyle: ComputedEntry[] = [];
  try {
    await cdp(tabId, 'DOM.enable');
    // One full read of the tree, before anything else: every later DOM.getDocument would invalidate the node ids
    // getNodeForLocation hands back, and a node the front end has not been sent has no box model to compare.
    const { root } = await cdp<{ root: DomNode }>(tabId, 'DOM.getDocument', { depth: -1, pierce: false });
    const located = await nodeByPath(tabId, root.nodeId, measured.path ?? null, box)
      ?? await locateNode(tabId, box, parentIndex(root));
    await cdp(tabId, 'CSS.enable');
    matched = await cdp<MatchedStyles>(tabId, 'CSS.getMatchedStylesForNode', { nodeId: located.nodeId });
    const computed = await cdp<{ computedStyle?: ComputedEntry[] }>(tabId, 'CSS.getComputedStyleForNode', { nodeId: located.nodeId });
    computedStyle = computed.computedStyle ?? [];
  } catch (err) {
    if (err instanceof ActionFailure) throw err;
    return failed(id, 'INTERNAL',
      `Chrome could not read the matched styles: ${err instanceof Error ? err.message : String(err)}.`, {
        nextAction: 'The page may have re-rendered while the styles were read. Repeat page_styles once the page is quiet.',
      }, await pageState(tabId));
  } finally {
    // Nothing else needs either domain, and both stream a notification per style
    // sheet / DOM mutation to a worker that does not listen for them: both are
    // switched off again on every path, including an error, so a failed call leaves
    // no domain enabled and no node map behind.
    await cdp(tabId, 'CSS.disable').catch(() => {});
    await cdp(tabId, 'DOM.disable').catch(() => {});
  }

  // Chrome lists the matched rules lowest precedence first (the inverse of the
  // DevTools Styles pane, devtools-protocol#109); the contract of this tool is
  // highest precedence first, so the list is reversed once, here.
  const matches = [...(matched.matchedCSSRules ?? [])].reverse();
  const sheetMap = sheets.get(tabId) ?? new Map<string, SheetInfo>();
  const computedByName = new Map<string, string>();
  for (const entry of computedStyle) {
    if (typeof entry.name === 'string' && typeof entry.value === 'string') computedByName.set(entry.name, entry.value);
  }

  const rules: MatchedRule[] = [];
  const declaredCustom: Array<{ name: string; value: string }> = [];
  let declarations = 0;
  let totalRules = 0;
  let truncated = false;
  // The cascade, from the strongest rule down: a property already set by a
  // stronger rule is overloaded here. `!important` wins regardless of position,
  // so important declarations are tracked separately.
  const seenAny = new Set<string>();
  const seenImportant = new Set<string>();

  for (const match of matches) {
    totalRules += 1;
    const rule = match.rule ?? {};
    if (rules.length >= MAX_RULES || declarations >= MAX_DECLARATIONS) {
      truncated = true;
      continue;
    }
    const all = rule.style?.cssProperties ?? [];
    // Chrome lists each declaration the author wrote (with its source range) and then its parsed copies — the same
    // property again, and a shorthand's longhands — without one. Only what was written: when a rule has ranges at
    // all, the entries without one are those copies. (A user-agent rule has no ranges, so nothing is dropped there.)
    const authored = all.some((property) => property.range !== undefined);
    const properties = all
      .filter((property) => typeof property.name === 'string' && property.name !== '' && property.implicit !== true && property.disabled !== true)
      .filter((property) => !authored || property.range !== undefined);
    const view: MatchedRule = {
      origin: ruleOrigin(rule.origin),
      selector: clip(String(rule.selectorList?.text ?? ''), SELECTOR_MAX),
      media: texts(rule.media),
      container: texts(rule.containerQueries),
      layer: texts(rule.layers),
      supports: texts(rule.supports),
      declarations: [],
      source: null,
    };
    const sheet = rule.styleSheetId ? sheetMap.get(rule.styleSheetId) : undefined;
    if (sheet?.url) {
      const line = typeof rule.startingLine === 'number' ? rule.startingLine + sheet.startLine + 1 : undefined;
      // A signed CDN stylesheet URL (X-Amz-Signature, ?token=) loses its credential parameters.
      view.source = { url: clip(redactUrl(sheet.url), URL_MAX), ...(line === undefined ? {} : { line }) };
    }
    for (const property of properties) {
      const name = String(property.name);
      const value = cssValue(String(property.value ?? ''));
      if (name.startsWith('--')) {
        if (declaredCustom.length < MAX_CUSTOM_PROPERTIES) declaredCustom.push({ name: clip(name, 80), value });
      }
      if (view.declarations.length >= MAX_PER_RULE || declarations >= MAX_DECLARATIONS) {
        truncated = true;
        break;
      }
      const important = property.important === true;
      const overloaded = seenImportant.has(name) || (!important && seenAny.has(name));
      view.declarations.push({ property: clip(name, 80), value, overloaded });
      declarations += 1;
      seenAny.add(name);
      if (important) seenImportant.add(name);
    }
    rules.push(view);
  }

  // Custom properties resolved for this element: what the computed style holds,
  // and — when Chrome resolved none — the declared value, marked unresolved.
  const customProperties: SeenCustomProperty[] = [];
  for (const [name, value] of computedByName) {
    if (!name.startsWith('--') || customProperties.length >= MAX_CUSTOM_PROPERTIES) continue;
    customProperties.push({ name: clip(name, 80), value: cssValue(value), resolved: true });
  }
  for (const declared of declaredCustom) {
    if (customProperties.length >= MAX_CUSTOM_PROPERTIES) break;
    if (computedByName.has(declared.name)) continue;
    customProperties.push({ name: declared.name, value: declared.value, resolved: false });
  }

  // The values that actually applied, for the properties that appear above.
  const appearing = new Set<string>();
  for (const rule of rules) for (const declaration of rule.declarations) appearing.add(declaration.property);
  const values: SeenValue[] = [];
  for (const property of appearing) {
    if (values.length >= MAX_COMPUTED) break;
    const value = computedByName.get(property);
    if (typeof value === 'string') values.push({ property, value: cssValue(value) });
  }

  const inline = (matched.inlineStyle?.cssProperties ?? []).filter((property) => property.disabled !== true).length;
  const pseudoElementRules = (matched.pseudoElements ?? []).reduce((sum, entry) => sum + (entry.matches?.length ?? 0), 0);
  const inheritedRules = (matched.inherited ?? []).reduce((sum, entry) => sum + (entry.matchedCSSRules?.length ?? 0), 0);
  const what = measured.role && measured.role !== 'generic' ? measured.role : 'element';

  const summary = [
    rules.length
      ? `${rules.length} matched rule(s) for the ${what}, highest precedence first: ${declarations} declaration(s)`
      : `No style sheet rule matches the ${what} directly, so its look comes from inherited values and Chrome's defaults.`,
    rules.length ? `, ${rules.filter((rule) => rule.origin === 'user-agent').length} of the rules from the browser's own style sheet` : '',
    rules.length ? '.' : '',
    truncated ? ` The list was cut at ${MAX_RULES} rules / ${MAX_DECLARATIONS} declarations.` : '',
    values.length ? ` ${values.length} computed value(s) and ${customProperties.length} custom propert${customProperties.length === 1 ? 'y' : 'ies'} resolved.` : '',
    inline ? ` The element's own style attribute holds ${inline} declaration(s), which are not returned (attribute values never are).` : '',
  ].join('');

  return completed(id, summary, {
    evidence: { rules: rules.length, declarations, truncated },
    payload: {
      styles: {
        target: {
          role: measured.role ?? null,
          ref: measured.ref ?? null,
          box: { width: Math.round(box.width), height: Math.round(box.height) },
        },
        rules,
        customProperties,
        computed: values,
        truncated,
        totals: {
          rules: totalRules,
          declarations,
          pseudoElementRules,
          inheritedRules,
          inlineDeclarations: inline,
        },
      },
    },
    nextAction: 'To change how it looks, use style_apply; to see it change in context, take a screenshot_capture.',
  }, await pageState(tabId));
}
