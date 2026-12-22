/**
 * `style_apply`, `style_list`, `style_remove`: live CSS fixes for a tab or a site (D-0.9-1).
 */

import type { ActionResult } from '../types/protocol';
import { type ActionContext, pageState, type Params } from './context';
import { ActionFailure, completed } from './results';
import {
  addSiteStyle,
  cssBytes,
  findStyle,
  MAX_CSS_BYTES,
  MAX_FIXES_PER_SITE,
  newStyleId,
  normalizeLabel,
  removeStyle,
  siteStyles,
  type StyleFix,
  type StyleScope,
  type TabStyleFix,
  validateCss,
} from '../styles/rules';
import { readStyles, readTabStyles, syncStyles, writeStyles, writeTabStyles } from '../background/styles';
import type { RuleEffect, StyleOutcome } from '../engine/style-sheets';
import { checkPage } from './policy';

// ─── Live style fixes (0.9) ─────────────────────────────────────────────────

/** What style_list reports about one fix: CSS metadata only, never page content. */
function styleInfo(fix: StyleFix, scope: StyleScope, origin: string): Record<string, unknown> {
  return {
    id: fix.id,
    scope,
    origin,
    label: fix.label,
    size: cssBytes(fix.css),
    enabled: fix.enabled,
    createdAt: fix.createdAt,
  };
}

/**
 * `style_apply`: CSS only, never JavaScript (there is no path that evaluates
 * it). The rules — 64 KB per site, the overlay selector guard — live in
 * src/styles/rules.ts; this inserts the sheet and keeps the record.
 */
const HIDES_PAGE = 'This CSS changes how the whole page (the html element) is shown: its display, visibility, opacity, ' +
  "transform, filter, clipping or zoom. That would also hide BrowserZap's Stop button and approval cards, so it was " +
  'not applied. Aim the rules at elements inside the page instead.';

/** What each rule did, in words an agent can act on (selectors are the agent's own CSS, never page text). */
function describeEffects(rules: RuleEffect[] | undefined): { line: string; misses: RuleEffect[] } {
  if (!rules?.length) return { line: '', misses: [] };
  const short = (selector: string) => (selector.length > 60 ? `${selector.slice(0, 57)}…` : selector);
  // A rule changed the page when it matched and at least one of its properties changed.
  const changed = rules.filter((rule) => rule.matched > 0 && rule.unchanged.length < rule.declared).length;
  const misses = rules.filter((rule) => rule.matched === 0 || rule.unchanged.length > 0);
  const parts = misses.slice(0, 5).map((rule) => (rule.matched === 0
    ? `${short(rule.selector)} matched nothing`
    : `${short(rule.selector)}: ${rule.unchanged.join(', ')} did not change`));
  const line = misses.length
    ? ` ${changed} of ${rules.length} rule(s) changed the page; ${parts.join('; ')}${misses.length > 5 ? '; …' : ''}.`
    : ` All ${rules.length} rule(s) changed the page.`;
  return { line, misses };
}

const MISS_HINT = 'A property that did not change either already had that value, or loses to the page: a more specific ' +
  "selector, the page's own !important, or an inline style. Make the selector more specific (as you would in DevTools), " +
  'or use !important for that declaration.';

/**
 * Save the fix, sync the tab, and report. The fix is adopted as a style sheet
 * after the page's own (src/engine/style-sheets.ts): normal cascade, no
 * !important added. One that would hide the page is taken out and unsaved.
 */
export async function doStyleApply(id: string, ctx: ActionContext, params: Params): Promise<ActionResult> {
  const page = await checkPage(ctx);
  const checked = validateCss(params.css);
  if (!checked.ok) throw new ActionFailure('INVALID_ARGUMENT', checked.message);
  const label = normalizeLabel(params.label);
  const scope: StyleScope = params.scope === 'site' ? 'site' : 'tab';

  let fix: StyleFix;
  let undo: () => Promise<void>;
  if (scope === 'tab') {
    const existing = await readTabStyles(ctx.tabId);
    if (existing.length >= MAX_FIXES_PER_SITE) {
      throw new ActionFailure('INVALID_ARGUMENT', `This tab already has ${MAX_FIXES_PER_SITE} style fixes; remove one first.`);
    }
    if (existing.reduce((sum, item) => sum + cssBytes(item.css), 0) + cssBytes(checked.css) > MAX_CSS_BYTES) {
      throw new ActionFailure('INVALID_ARGUMENT', `This tab's style fixes are limited to ${MAX_CSS_BYTES / 1024} KB in total; remove one first.`);
    }
    const tabFix: TabStyleFix = { id: newStyleId(), css: checked.css, label, enabled: true, createdAt: Date.now(), origin: page.origin };
    await writeTabStyles(ctx.tabId, [...existing, tabFix]);
    fix = tabFix;
    undo = () => writeTabStyles(ctx.tabId, existing);
  } else {
    const store = await readStyles();
    const added = addSiteStyle(store, page.origin, { css: checked.css, label });
    if (!added.ok) throw new ActionFailure('INVALID_ARGUMENT', added.message);
    await writeStyles(added.store);
    fix = added.fix;
    undo = () => writeStyles(store);
  }

  const results = await syncStyles(ctx.tabId, { check: true });
  const outcome: StyleOutcome | undefined = results?.find((r) => r.id === fix.id);
  if (outcome?.status === 'hides-page' || outcome?.status === 'invalid') {
    await undo();
    await syncStyles(ctx.tabId);
    throw new ActionFailure('INVALID_ARGUMENT', outcome.status === 'hides-page' ? HIDES_PAGE : 'Chrome could not parse this CSS.');
  }
  if (!outcome && scope === 'tab') {
    await undo();
    throw new ActionFailure('PERMISSION_REQUIRED', 'Chrome would not add CSS to this page.');
  }
  const appliedNow = outcome?.status === 'applied';
  const { line, misses } = describeEffects(outcome?.rules);
  const where = scope === 'tab'
    ? 'added to this tab; it lasts until the tab closes'
    : `saved for ${page.origin}${appliedNow ? ' and applied to this page' : '; it will be applied when the page loads next'}. ` +
      'It is applied again on every page load of this site until removed';
  return completed(id, `Style fix ${fix.id} ${where} (${cssBytes(fix.css)} bytes).${line}`, {
    evidence: { id: fix.id, scope, bytes: cssBytes(fix.css), appliedNow, ...(outcome?.rulesSkipped ? { rulesSkipped: outcome.rulesSkipped } : {}) },
    payload: { style: styleInfo(fix, scope, page.origin), ...(outcome?.rules ? { rules: outcome.rules } : {}) },
    nextAction: misses.length ? MISS_HINT : undefined,
  }, await pageState(ctx.tabId));
}

/** `style_list`: this page's site fixes and this tab's fixes. */
export async function doStyleList(id: string, ctx: ActionContext): Promise<ActionResult> {
  const page = await checkPage(ctx);
  const [store, tabs] = await Promise.all([readStyles(), readTabStyles(ctx.tabId)]);
  const site = siteStyles(store, page.origin).map((fix) => styleInfo(fix, 'site', page.origin));
  const tab = tabs.map((fix) => styleInfo(fix, 'tab', fix.origin));
  return completed(id, `${site.length} style fix(es) saved for ${page.origin}, ${tab.length} on this tab.`, {
    evidence: { site: site.length, tab: tab.length },
    payload: { origin: page.origin, site, tab },
  }, await pageState(ctx.tabId));
}

/** `style_remove`: a tab fix from this tab, or a site fix for this page's origin. */
export async function doStyleRemove(id: string, ctx: ActionContext, params: Params): Promise<ActionResult> {
  const page = await checkPage(ctx);
  const styleId = typeof params.id === 'string' ? params.id.trim() : '';
  if (!styleId) throw new ActionFailure('INVALID_ARGUMENT', 'id is required.');

  const tabs = await readTabStyles(ctx.tabId);
  const inTab = tabs.find((fix) => fix.id === styleId);
  if (inTab) {
    await writeTabStyles(ctx.tabId, tabs.filter((fix) => fix.id !== styleId));
    await syncStyles(ctx.tabId);
    return completed(id, `Removed style fix ${styleId} from this tab.`, {
      evidence: { id: styleId, scope: 'tab' },
    }, await pageState(ctx.tabId));
  }

  const store = await readStyles();
  const found = findStyle(store, styleId);
  if (!found || found.origin !== page.origin) {
    throw new ActionFailure('INVALID_ARGUMENT',
      `No style fix with id "${styleId}" applies to this page. Call style_list to see the ones that do.`);
  }
  await writeStyles(removeStyle(store, styleId));
  await syncStyles(ctx.tabId);
  return completed(id, `Removed style fix ${styleId} from ${found.origin}; it will not be applied on that site again.`, {
    evidence: { id: styleId, scope: 'site', origin: found.origin },
  }, await pageState(ctx.tabId));
}
