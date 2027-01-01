/**
 * Page engine: the bounded semantic snapshot, and target resolution for actions.
 */

import type { EngineFailure, ResolvedTarget, SnapshotElement, Target } from '../types/engine';
import { canvasEditor } from './canvas';
import { collectClickable, markSurface } from './clickable';
import { containerChain, containerLabel, nearestContainer } from './context';
import { clean, clip, composedContains, norm, pageHidden, textOf } from './dom';
import { type Entry, collectInteractive, detectChallenge, pruneRefs, refFor, riskOf, visibleOf } from './entries';
import { fail, isDialogElement, match, notInteractable, quoted, resolveRef, withinMatches } from './match';
import { accessibleName, labelsOf } from './names';
import { isOverlayNode } from './overlay';
import { isFileInput } from './upload';
import { riskierUnder } from './under-point';
import { armHitGuard, disarmHitGuard } from './hit-guard';
import { rememberDisclosure } from './disclosure';
import { yieldOverlays } from './yield';
import { type ModalLayer, closeControlOf, consentControlsOf, modalLayers } from './popup';
import { type ModalLayerRole, closeName } from './popup-rules';
import { siteErrorOf } from './site-error';
import { type Root, state } from './state';
import { clickProxy, controlState, firstRect, isDisabled, isVisible, sensitivity } from './visibility';
import { DEFAULT_MAX_ELEMENTS, DEFAULT_TEXT_CHARS, HARD_MAX_ELEMENTS, HARD_TEXT_CHARS, MAX_CLICKABLE, MAX_CONTEXT, MAX_HEADINGS, MAX_NAME, SNAPSHOT_BUDGET_BYTES } from './vocabulary';

// ─── Operations ──────────────────────────────────────────────────────────────

export function snapshot(args: Record<string, unknown>) {
  const maxElements = Math.min(Number(args.maxElements) || DEFAULT_MAX_ELEMENTS, HARD_MAX_ELEMENTS);
  const includeText = args.includeText !== false;
  const maxText = Math.min(Number(args.maxTextChars) || DEFAULT_TEXT_CHARS, HARD_TEXT_CHARS);

  state.snapshotId += 1;
  const all = collectInteractive();
  const pageVisible = all.filter(visibleOf);
  // Only what the user can reach: inside the layer that is actually on top (an inner dialog wins over the overlay it
  // sits in), and inside `within`.
  // On a page with hundreds of look-alike controls this keeps the snapshot
  // small and puts the dialog's own buttons first instead of past the cap.
  const layers = modalLayers();
  const modal = layers?.chosen ?? null;
  let visible = modal ? pageVisible.filter((e) => composedContains(modal, e.el)) : pageVisible;
  const within = typeof args.within === 'string' && args.within ? args.within : null;
  if (within) visible = withinMatches(visible, within);
  pruneRefs();

  const elements: SnapshotElement[] = [];
  let bytes = 0;
  let truncated = false;
  const toItem = (entry: Entry): SnapshotElement => {
    const context = nearestContainer(entry.el);
    const item: SnapshotElement = {
      ref: refFor(entry.el, entry.role, entry.name, context),
      role: entry.role,
      name: clip(entry.name, MAX_NAME),
      ...controlState(entry.el),
    };
    if (entry.source === 'placeholder' || entry.source === 'none' || entry.source === 'hint') item.nameSource = entry.source;
    if (context) item.context = clip(context, MAX_CONTEXT);
    if (entry.el instanceof HTMLAnchorElement && entry.el.href) item.href = clip(entry.el.href, 200);
    const sensitive = sensitivity(entry.el, entry.name);
    if (sensitive) item.sensitive = true;
    const rect = entry.el.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > innerHeight) item.offscreen = true;
    return item;
  };
  /** Add one entry if the element and byte caps allow it; false means stop. */
  const push = (entry: Entry): boolean => {
    if (elements.length >= maxElements) return false;
    const item = toItem(entry);
    const size = JSON.stringify(item).length;
    if (bytes + size > SNAPSHOT_BUDGET_BYTES) return false;
    bytes += size;
    elements.push(item);
    return true;
  };
  const clickables = collectClickable();
  const reachable = modal ? clickables.filter((e) => composedContains(modal, e.el)) : clickables;
  const clickableInScope = reachable.filter(visibleOf);
  // A popup's close control comes first, whatever markup it uses (a "×" <div> is only a clickable region and could
  // otherwise fall past the cap; backlog E-9).
  const closeEl = modal ? closeControlOf(modal) : null;
  let close: { ref: string; name: string } | null = null;
  // A "×" <div> is a clickable region, not one of `visible`.
  let closeOutsideControls = 0;
  const listed = new Set<Element>();
  if (closeEl) {
    const known = [...visible, ...clickables].find((e) => e.el === closeEl);
    const entry: Entry = known ?? { el: closeEl, role: 'clickable', name: clean(accessibleName(closeEl).name || textOf(closeEl)) || 'Close', source: 'content', proxy: false };
    if (push(entry)) {
      listed.add(closeEl);
      if (!visible.some((e) => e.el === closeEl)) closeOutsideControls = 1;
      close = { ref: elements[elements.length - 1].ref, name: closeName(elements[elements.length - 1].name) };
    }
  }
  // A cookie or consent banner's choices come next: Reject, Accept, then its settings (they decide what the person
  // shares, so an agent must see them at once; Accept still asks for approval like any "accept").
  const consentFound = consentControlsOf([...visible, ...clickableInScope], modal);
  const consent: Record<string, { ref: string; name: string } | null> | null = consentFound ? { reject: null, accept: null, settings: null } : null;
  if (consentFound && consent) {
    for (const choice of ['reject', 'accept', 'settings'] as const) {
      const entry = consentFound[choice];
      if (!entry || listed.has(entry.el) || !push(entry)) continue;
      listed.add(entry.el);
      if (!visible.some((e) => e.el === entry.el)) closeOutsideControls += 1;
      consent[choice] = { ref: elements[elements.length - 1].ref, name: elements[elements.length - 1].name };
    }
  }
  // A canvas editor (Google Docs, Sheets, Slides, Figma): its page has no control of its own, so the agent gets one to
  // click to put the caret there (backlog E-11). Not inside a popup: the popup comes first.
  const editor = modal || within ? null : canvasEditor();
  let canvas: { app: string; surface: { ref: string; name: string; width: number; height: number } | null; spreadsheet?: boolean } | null = null;
  if (editor) {
    canvas = { app: editor.app, surface: null, ...(editor.spreadsheet ? { spreadsheet: true } : {}) };
    const surfaceEl = editor.surface;
    if (surfaceEl && !listed.has(surfaceEl)) {
      const known = [...visible, ...clickables].find((e) => e.el === surfaceEl);
      const name = editor.app === 'a canvas editor' ? editor.surfaceName : `${editor.surfaceName} (${editor.app})`;
      if (!known) markSurface(surfaceEl, name);
      if (push(known ?? { el: surfaceEl, role: 'clickable', name, source: 'content', proxy: false })) {
        listed.add(surfaceEl);
        if (!visible.some((e) => e.el === surfaceEl)) closeOutsideControls += 1;
        const box = surfaceEl.getBoundingClientRect();
        canvas.surface = { ref: elements[elements.length - 1].ref, name: elements[elements.length - 1].name, width: Math.round(box.width), height: Math.round(box.height) };
      }
    }
  }
  for (const entry of visible) {
    if (listed.has(entry.el)) continue;
    if (!push(entry)) {
      truncated = true;
      break;
    }
  }

  // Non-semantic clickable regions (pointer-cursor rows, cards, divs with JS
  // handlers) come after the controls, in the room `maxElements` leaves them.
  // They share the byte budget, so neither list can flood the snapshot.
  const clickableWanted = within ? withinMatches(clickableInScope, within) : clickableInScope;
  // A close control that is a clickable region was listed first: it counts as one of them.
  let clickableReturned = closeOutsideControls;
  let clickableTruncated = false;
  for (const entry of clickableWanted) {
    if (listed.has(entry.el)) continue;
    if (clickableReturned >= MAX_CLICKABLE || !push(entry)) {
      clickableTruncated = true;
      break;
    }
    clickableReturned += 1;
  }

  // The nesting the scoped layer sits in, named once for both `modal.stack` and the note.
  const stack = modal ? stackEntries(layers) : [];
  const wantedScope = within ? norm(within) : null;
  const headings = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6'))
    .filter((h) => isVisible(h))
    // While a modal is open only it is in reach, as for its controls: the page behind lists no headings (SEC-M9).
    .filter((h) => !modal || composedContains(modal, h))
    // A scoped snapshot keeps only the headings of that scope.
    .filter((h) => !wantedScope || norm(textOf(h)) === wantedScope || containerChain(h).some((l) => norm(l) === wantedScope))
    .slice(0, MAX_HEADINGS)
    .map((h) => ({ level: Number(h.tagName[1]), text: clip(textOf(h), MAX_NAME) }));

  const frames = Array.from(document.querySelectorAll('iframe,frame'));
  const crossOriginFrames = frames.filter((f) => {
    try {
      return !(f as HTMLIFrameElement).contentDocument;
    } catch {
      return true;
    }
  }).length;

  let text: string | undefined;
  let textTruncated = false;
  if (includeText) {
    const full = clean(document.body?.innerText ?? '');
    textTruncated = full.length > maxText;
    text = full.slice(0, maxText);
  }

  return {
    ok: true,
    snapshotId: `s${state.snapshotId}`,
    docId: state.docId,
    url: location.href,
    title: clip(document.title, 200),
    elements,
    headings,
    text,
    challenge: detectChallenge(),
    // The site's own error page, e.g. an in-app 500 after replay acted too
    // early. `network5xx` comes from the service worker, which alone can see
    // the page's requests (docs/design/SITE_SETTLE_AND_ERROR_RECOVERY.md).
    siteError: siteErrorOf(args.network5xx === true),
    counts: {
      interactive: all.length,
      visible: pageVisible.length,
      returned: elements.length,
      hidden: all.length - pageVisible.length,
      ...(modal || within ? { inScope: visible.length } : {}),
      ...(clickableWanted.length ? { clickable: clickableWanted.length, clickableReturned } : {}),
    },
    modal: modal ? {
      kind: isDialogElement(modal) ? 'dialog' : 'popup',
      name: clip(accessibleName(modal).name || containerLabel(modal), MAX_NAME),
      outside: pageVisible.length - pageVisible.filter((e) => composedContains(modal, e.el)).length,
      close,
      // The overlays the scoped layer sits in, outermost first (0.9.1). One entry when nothing is nested.
      stack,
    } : null,
    consent,
    canvas,
    within,
    limits: {
      truncated,
      textTruncated,
      clickableTruncated,
      frames: frames.length,
      crossOriginFrames,
      note: [
        modal ? modalNote(modal, close, consent !== null) : '',
        // A layer inside another one: say so, or an agent reads the short list as the whole page (0.9.1).
        stack.length > 1 ? nestedNote(stack) : '',
        consent ? `A cookie or consent banner is shown: its choices are listed first (${['reject', 'accept', 'settings'].filter((c) => consent[c]).map((c) => `${c} ${consent[c]!.ref}`).join(', ')}).` : '',
        canvas ? canvasNote(canvas) : '',
        within && visible.length === 0 && clickableWanted.length === 0 ? `No visible controls are inside "${clip(within, 80)}".` : '',
        clickableTruncated
          ? `Only ${clickableReturned} of ${clickableWanted.length} clickable region(s) are listed; use within to narrow the page.`
          : '',
        crossOriginFrames ? 'Controls inside cross-origin frames are not inspected.' : '',
      ].filter(Boolean).join(' ') || undefined,
    },
  };
}

/** How to type in a canvas editor, whose text is not in the page. */
function canvasNote(canvas: { app: string; surface: { ref: string; name: string; width: number; height: number } | null; spreadsheet?: boolean }): string {
  const s = canvas.surface;
  const where = s ? `click ${s.ref} ("${s.name}") to put the caret there, then ` : '';
  const draw = s ? ` To draw or move things, use element_drag on ${s.ref} with a path of points (CSS px inside its ${s.width}×${s.height} box), and element_click with an offset to click a point.` : '';
  const sheet = canvas.spreadsheet
    ? ' In a spreadsheet, press F2 to edit the active cell, Enter or Tab to commit and move, and Escape to cancel.'
    : '';
  return `${canvas.app === 'a canvas editor' ? 'This is a canvas editor' : `This is ${canvas.app}`}: its content is drawn on a canvas, so it is not in this snapshot. To write, ${where}type with browser_press_key text; format with shortcuts (ctrl+b bold, ctrl+i italic, ctrl+alt+1 heading 1 in Google Docs).${sheet}${draw} Check the result with screenshot_capture.`;
}

/** What the snapshot says about an open modal or popup, and how to close it. */
function modalNote(modal: Element, close: { ref: string; name: string } | null, consent = false): string {
  const what = isDialogElement(modal) ? 'A modal dialog is open' : 'A popup covers the page';
  const how = close
    ? `Close it with ref ${close.ref} ("${close.name}") to reach the page behind.`
    : consent
      ? 'It closes when one of its consent choices is chosen (listed first).'
      : 'It has no close control BrowserZap can recognise: try browser_press_key Escape, or ask the user to close it.';
  return `${what}: only its controls are listed and can be targeted. ${how}`;
}

/**
 * `modal.stack`: the overlays the scoped layer sits in, outermost first, each named the way the modal itself is
 * named. Empty when nothing covers the page.
 */
function stackEntries(layers: { stack: ModalLayer[] } | null): Array<{ name: string; role: ModalLayerRole; depth: number }> {
  return (layers?.stack ?? []).map((layer) => ({
    name: clip(accessibleName(layer.el).name || containerLabel(layer.el), MAX_NAME),
    role: layer.role,
    depth: layer.depth,
  }));
}

/** The nested-layer sentence: which layer this snapshot is scoped to, and the order that opens the page up again. */
function nestedNote(stack: Array<{ name: string; role: ModalLayerRole }>): string {
  const inner = stack[stack.length - 1];
  const outer = stack[0];
  const what = inner.role === 'popup' ? 'A popup is open inside another overlay' : 'A dialog is open inside another overlay';
  const innerName = inner.name ? `"${inner.name}"` : 'the inner layer';
  const outerName = outer.name ? `"${outer.name}"` : 'the outer one';
  return `${what} (${innerName} inside ${outerName}); only its controls are listed. Close it first (or its outer layer) before reaching the page.`;
}

/**
 * Whether a click on `el` can load a new document by itself: a link with an address, a submit control, or anything
 * inside a form (a script may submit it). Cheap and conservative: the click's navigation follow runs only for these, or
 * when the network shows a navigation starting (perf wave 1, A4).
 */
function mayNavigate(el: Element): boolean {
  if (el.closest('a[href], area[href], form')) return true;
  if (el instanceof HTMLButtonElement) return el.type === 'submit' && el.form !== null;
  if (el instanceof HTMLInputElement) return (el.type === 'submit' || el.type === 'image') && el.form !== null;
  return false;
}

export function resolve(args: Record<string, unknown>): ResolvedTarget | EngineFailure {
  const target = (args.target ?? {}) as Target;
  const purpose = String(args.purpose ?? 'click');
  const found = match(target);
  if ('ok' in found) return found;

  const { el, role, name } = found;
  const context = nearestContainer(el);
  const ref = refFor(el, role, name, context);
  const base = { ref, role, name: clip(name, MAX_NAME), context: context ? clip(context, MAX_CONTEXT) : undefined };

  if (purpose !== 'probe') {
    if (isDisabled(el)) return notInteractable(`${role} ${quoted(name)}`, 'is disabled.', { target: base });
    const proxy = clickProxy(el);
    if (!proxy) return notInteractable(`${role} ${quoted(name)}`, 'is not visible.', { target: base });
  }

  const result: ResolvedTarget = {
    ok: true,
    ...base,
    docId: state.docId,
    risk: riskOf(el, role, name),
    sensitive: sensitivity(el, name),
    state: controlState(el),
    challenge: detectChallenge(),
    mutations: state.mutations,
    url: location.href,
    hidden: pageHidden(),
    mayNavigate: mayNavigate(el),
    ...(el instanceof HTMLIFrameElement ? { isIframe: true } : {}),
  };

  if (purpose === 'click' && result.risk === 'reversible' && role === 'button' && !result.mayNavigate) {
    result.disclosureToken = rememberDisclosure(el);
  }

  // A probe (screenshot, file input) may target an element with no visible box,
  // such as a file input styled away behind its label: no geometry then, and
  // callers that need it (a screenshot) say so themselves.
  const visibleProxy = args.scroll ? clickProxy(el) : null;
  if (args.scroll && visibleProxy) {
    visibleProxy.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const hit = hitPoint(el, visibleProxy, `${role} ${quoted(name)}`, { target: base });
    if ('code' in hit) {
      // A file input is filled without a press, and sites hide theirs in a 1 px box under their own "Upload" button
      // (`sr-only`): something covering it does not matter. It just has no point.
      if (purpose !== 'probe' || !isFileInput(el)) return hit;
    } else {
      result.point = hit.point;
      result.pageRect = hit.pageRect;
      const presses = purpose === 'click' ? riskierUnder(el, result.risk, hit.point) : null;
      if (presses) result.presses = presses;
    }
    result.mutations = state.mutations;
  }
  return result;
}

/**
 * Where a click on `el` lands now, and whether it would reach it: the centre of its visible box, inside the viewport,
 * with `el` (or its label) on top there. Our own overlays never count as covering it: the pill and the approval card
 * step out of the way of a click the agent is about to make (stepAside).
 */
function hitPoint(
  el: Element, proxy: Element, what: string, extra: Partial<EngineFailure>,
): { point: { x: number; y: number }; pageRect: { x: number; y: number; width: number; height: number } } | EngineFailure {
  const rect = firstRect(proxy);
  const x = Math.round(rect.left + rect.width / 2);
  const y = Math.round(rect.top + rect.height / 2);
  if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) {
    return notInteractable(what, 'could not be scrolled into view.', extra);
  }
  const root = proxy.getRootNode() as Root;
  const hit = root.elementFromPoint(x, y);
  const ok = hit !== null && (isOverlayNode(hit) || composedContains(proxy, hit) || composedContains(el, hit) ||
    (hit instanceof HTMLLabelElement && labelsOf(el).includes(hit)));
  if (!ok) {
    const blocker = hit ? `${hit.tagName.toLowerCase()} "${clip(accessibleName(hit).name || textOf(hit), 40)}"` : 'nothing';
    return notInteractable(what, `is covered by ${blocker}.`, extra);
  }
  return { point: { x, y }, pageRect: { x: rect.left + scrollX, y: rect.top + scrollY, width: rect.width, height: rect.height } };
}

/**
 * The dispatch-time re-check (perf wave 1, A7; Playwright's "stable" and "receives events"): right before a trusted
 * click, measure the resolved element again. `moved` says the click point is no longer the one resolved (an animated
 * drawer, a late image shifting the layout): the caller samples again until it holds still. A covered, hidden, removed
 * or changed element is a failure, so nothing is clicked. Read-only: it never scrolls. With `guard: true` it also arms
 * the hit guard at the point it measured (hit-guard.ts), so a press that would land on anything else is cancelled.
 */
export function hitCheck(args: Record<string, unknown>): unknown {
  const checked = measureHit(args);
  if (args.guard === true) {
    // The click attempt's own guard id (V3-1): a late check from a refused attempt cannot touch a newer guard.
    const id = typeof args.guardId === 'number' ? args.guardId : undefined;
    if ((checked as { ok?: unknown }).ok === true) {
      const { el, proxy, point } = checked as { el: Element; proxy: Element; point: { x: number; y: number } };
      // The press goes out at this point (a target that moved since the aim gets a new one): Stop, the approval card
      // and Done step aside here too, not only at the aim's point.
      yieldOverlays(point);
      armHitGuard(el, proxy, point, id);
    } else {
      disarmHitGuard(id);
    }
  }
  if ((checked as { ok?: unknown }).ok !== true) return checked;
  const { el: _el, proxy: _proxy, ...answer } = checked as Record<string, unknown>;
  return answer;
}

function measureHit(args: Record<string, unknown>): unknown {
  const entry = resolveRef(String(args.ref), args.expectedRisk);
  if ('ok' in entry) return entry;
  const what = `${entry.role} ${quoted(entry.name)}`;
  if (isDisabled(entry.el)) return notInteractable(what, 'is disabled.');
  const proxy = clickProxy(entry.el);
  if (!proxy) return notInteractable(what, 'is not visible.');
  const hit = hitPoint(entry.el, proxy, what, {});
  if ('code' in hit) return hit;
  const was = args.point as { x?: number; y?: number } | undefined;
  const moved = !was || Math.abs(Number(was.x) - hit.point.x) > 1 || Math.abs(Number(was.y) - hit.point.y) > 1;
  return { ok: true, point: hit.point, pageRect: hit.pageRect, moved, mutations: state.mutations, el: entry.el, proxy };
}
