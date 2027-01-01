/**
 * Page engine: change tracking and page state — what changed since an action (ignoring nodes that change on
 * their own), how the document loaded, whether it shows that it is still working, and postcondition probes.
 */

import { canvasEditor } from './canvas';
import { invalidateClickable } from './clickable';
import { detectChallenge, invalidateIndex } from './entries';
import type { Target } from '../types/engine';
import { changedDisclosure } from './disclosure';
import { isOverlayNode } from './overlay';
import { clean, clip, norm } from './dom';
import { visibleOf } from './entries';
import { match, openModal } from './match';
import { accessibleName } from './names';
import { state } from './state';
import { controlState, isVisible } from './visibility';

// Counts DOM changes so the service worker can tell "the click did something"
// from "nothing happened" without screenshots. `state.mutations` counts every
// change. `changesSince(n)` counts only nodes that are not changing on their
// own: a ticker, a carousel, a clock or an animated spinner changes in burst
// after burst, and once a node has had three bursts within three seconds its
// changes are not "the page reacted" (docs/AUDIT.md AU-10). Nor are changes to
// a node that was already changing in the moments before the action. Both are
// checked when asked, so a node that has only just started ticking counts too.
// Limit: this needs the page watched for about ALREADY_ACTIVE_MS before the
// action; right after the engine is injected, a ticker's first change cannot
// be told from an effect.
export const BURST_GAP_MS = 50;
export const CHURN_BURSTS = 3;
export const CHURN_WINDOW_MS = 3000;
export const CHANGE_LOG_MAX = 2000;
/** A node that changed this soon before the action was already busy on its own. */
export const ALREADY_ACTIVE_MS = 1500;
export interface NodeActivity { last: number; bursts: number[] }
export const activity = new WeakMap<Node, NodeActivity>();

interface ChangeEntry { seq: number; at: number; node: WeakRef<Node> }

/**
 * The last CHANGE_LOG_MAX changes, oldest first, in a fixed ring (perf wave 1, A12 / audit F7): a full log used to
 * `shift()` a 2 000-entry array on every record, an O(n) copy per change on pages that animate through attributes.
 */
class ChangeRing {
  private readonly items: Array<ChangeEntry | undefined> = new Array(CHANGE_LOG_MAX);
  private start = 0;
  length = 0;

  push(entry: ChangeEntry): void {
    if (this.length < CHANGE_LOG_MAX) {
      this.items[(this.start + this.length) % CHANGE_LOG_MAX] = entry;
      this.length += 1;
    } else {
      this.items[this.start] = entry;
      this.start = (this.start + 1) % CHANGE_LOG_MAX;
    }
  }

  /** Entry `i` counted from the oldest. */
  at(i: number): ChangeEntry {
    return this.items[(this.start + i) % CHANGE_LOG_MAX] as ChangeEntry;
  }
}

export const changeLog = new ChangeRing();

/**
 * When the agent acted, latest last (`raw`: the service worker's clock, `at`: this page's). What changed right after an
 * earlier action is that action's doing, not the page ticking on its own: a counter pressed three times is not a clock.
 */
const actions: Array<{ raw: number; at: number }> = [];
const ACTIONS_MAX = 8;
/** How long after an action a change still counts as its effect: the pointer's glide plus the page's answer. */
const OWN_EFFECT_MS = 1000;

/** Note an action (once) and answer when it happened on this page's clock. */
function actionTime(raw: number, now: number): number {
  const known = actions.find((action) => action.raw === raw);
  if (known) return known.at;
  const at = Math.min(now, now - (Date.now() - raw));
  actions.push({ raw, at });
  if (actions.length > ACTIONS_MAX) actions.shift();
  return at;
}

/** Whether a change at `time` was the effect of an action before the one at `current`. */
const byEarlierAction = (time: number, current: number) =>
  actions.some(({ at }) => at < current && time >= at && time < current && time - at < OWN_EFFECT_MS);

export function churning(node: Node, now: number, actionAt = -Infinity): boolean {
  const a = activity.get(node);
  if (!a || now - a.last >= CHURN_WINDOW_MS) return false;
  const own = a.bursts.filter((time) => !byEarlierAction(time, actionAt));
  return own.length >= CHURN_BURSTS && now - own[0] < CHURN_WINDOW_MS;
}

/**
 * A record that only concerns our own overlays (the cursor and the "agent in
 * control" indicator) is not a page change. Both hosts are attribute-only divs
 * with an empty light DOM, so this is all the page ever sees of them.
 */
function onlyOverlayNodes(record: MutationRecord): boolean {
  if (record.type !== 'childList' || (record.addedNodes.length === 0 && record.removedNodes.length === 0)) return false;
  for (const node of record.addedNodes) if (!isOverlayNode(node)) return false;
  for (const node of record.removedNodes) if (!isOverlayNode(node)) return false;
  return true;
}

const watcher = new MutationObserver((records) => {
  const now = performance.now();
  // One entry per node per batch (A12): a node changed by many records in one callback (a style animation, a
  // re-render) is one change at one time; the counter still counts every record, so "something changed" is exact.
  let batch: Set<Node> | null = null;
  for (const record of records) {
    if (onlyOverlayNodes(record)) continue;
    // These caches cannot be reused after a watched change. Drop old DOM
    // references once per batch, even if no further action follows.
    if (!batch) clearPageCaches();
    state.mutations += 1;
    const node = record.target;
    if (batch?.has(node)) continue;
    (batch ??= new Set()).add(node);
    let a = activity.get(node);
    if (!a) {
      a = { last: -Infinity, bursts: [] };
      activity.set(node, a);
    }
    if (now - a.last > BURST_GAP_MS) {
      a.bursts.push(now);
      if (a.bursts.length > CHURN_BURSTS) a.bursts.shift();
    }
    a.last = now;
    changeLog.push({ seq: state.mutations, at: now, node: new WeakRef(node) });
  }
});
let watching = false;
const MODAL_CACHE_TTL_MS = 100;
let lastModalCheck: { docId: string; mutations: number; vw: number; vh: number; sx: number; sy: number; at: number; modal: { role: string; name: string | null } | null } | null = null;

/** Watch the page for changes (again). Every engine operation calls it, so an agent action always has it on. */
export function watchChanges(): void {
  if (watching) return;
  clearPageCaches();
  watcher.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  watching = true;
}

/**
 * Stop watching (A12 / audit F7): no session acts on this tab any more (it was handed to the person, or kept when the
 * agent finished). The page pays nothing for BrowserZap until the next agent action turns it back on; that action's
 * change history then starts fresh (the documented limit right after injection).
 */
export function unwatchChanges(): void {
  if (!watching) return;
  watcher.disconnect();
  watching = false;
  clearPageCaches();
}

function clearPageCaches(): void {
  invalidateIndex();
  invalidateClickable();
  lastModalCheck = null;
}

watchChanges();

/**
 * Changes after change number `since`, not counting nodes that keep changing
 * on their own: how many distinct nodes changed, and how long ago the latest
 * of those changes was (ms; null when there was none). `sinceAt` is when the action began (Date.now()); without it
 * the time of change number `since` stands in, which is only right on a page that is never quiet for long.
 */
export function changesSince(since: number, sinceAt?: number): { count: number; quietMs: number | null } {
  if (since >= state.mutations) return { count: 0, quietMs: null };
  const now = performance.now();
  // The log no longer reaches back that far: far too much happened to call it "no change".
  if (changeLog.length && changeLog.at(0).seq > since + 1) return { count: CHANGE_LOG_MAX, quietMs: 0 };
  // When the action happened: as told, else the time of change number `since`
  // (or now, if nothing had changed since the engine started watching).
  const told = sinceAt === undefined ? null : actionTime(sinceAt, now);
  let actionAt = told ?? now;
  const before = new Set<Node>();
  for (let i = changeLog.length - 1; i >= 0; i--) {
    const entry = changeLog.at(i);
    if (entry.seq > since) continue;
    if (told === null && actionAt === now) actionAt = entry.at;
    if (entry.at < actionAt - ALREADY_ACTIVE_MS) break;
    if (told !== null && byEarlierAction(entry.at, told)) continue;
    const node = entry.node.deref();
    if (node) before.add(node);
  }
  const seen = new Set<Node>();
  let latest: number | null = null;
  let count = 0;
  for (let i = changeLog.length - 1; i >= 0 && changeLog.at(i).seq > since; i--) {
    const node = changeLog.at(i).node.deref();
    if (!node || seen.has(node)) continue;
    seen.add(node);
    if (before.has(node) || churning(node, now, told ?? undefined)) continue;
    count++;
    const last = activity.get(node)?.last ?? now;
    if (latest === null || last > latest) latest = last;
  }
  return { count, quietMs: latest === null ? null : Math.round(now - latest) };
}

export function observe(args: Record<string, unknown>) {
  let disclosureExpanded: boolean | string | undefined;
  let target: Record<string, unknown> | undefined;
  if (typeof args.ref === 'string') {
    const record = state.refs.get(args.ref);
    const el = record?.el.deref();
    if (el?.isConnected && typeof args.disclosureToken === 'number') {
      disclosureExpanded = changedDisclosure(el, args.disclosureToken);
    }
    target = el && el.isConnected ? { connected: true, ...controlState(el) } : { connected: false };
  }
  // Polled every 40 ms while verifying an action, so it reports only what the
  // service worker reads: no challenge scan, no accessible-name work.
  const out: Record<string, unknown> = {
    ok: true,
    docId: state.docId,
    url: location.href,
    title: document.title,
    readyState: document.readyState,
    mutations: state.mutations,
    at: Date.now(),
    target,
    disclosureExpanded: typeof disclosureExpanded === 'boolean' ? disclosureExpanded : undefined,
    disclosureFallback: typeof disclosureExpanded === 'string' ? disclosureExpanded : undefined,
  };
  if (typeof args.since === 'number') {
    const changes = changesSince(args.since, typeof args.sinceAt === 'number' ? args.sinceAt : undefined);
    out.changes = changes.count;
    out.changeQuietMs = changes.quietMs;
  }
  // Asked while an action is observed, so the recorder can say what that action
  // opened (a dialog) — until one is seen, because a dialog may appear only
  // after the request the action started. Skip full modal layer sampling when
  // neither the DOM nor the viewport changed since the last poll (perf audit P-1).
  if (args.modal === true) {
    const now = Date.now();
    if (lastModalCheck && lastModalCheck.docId === state.docId && lastModalCheck.mutations === state.mutations
      && lastModalCheck.vw === innerWidth && lastModalCheck.vh === innerHeight
      && lastModalCheck.sx === scrollX && lastModalCheck.sy === scrollY
      && now - lastModalCheck.at < MODAL_CACHE_TTL_MS) {
      out.modal = lastModalCheck.modal;
    } else {
      const modal = openModal();
      const summary = modal
        ? { role: modal.getAttribute('role') || 'dialog', name: clip(accessibleName(modal).name || '', 80) || null }
        : null;
      lastModalCheck = { docId: state.docId, mutations: state.mutations, vw: innerWidth, vh: innerHeight, sx: scrollX, sy: scrollY, at: now, modal: summary };
      out.modal = summary;
    }
  }
  // One call, not two: postcondition checks used to cost an observe plus a
  // probe round-trip on every poll (the dominant cost of wait_for_state).
  if (args.expect && typeof args.expect === 'object') {
    const result = probeResult(args.expect as Record<string, unknown>);
    out.expect = {
      text: result.text,
      target: result.target,
      targetGone: result.targetGone,
      ambiguous: result.targetAmbiguous,
      candidates: result.targetCandidates,
    };
  }
  return out;
}

/** Condition check for wait_for_state and postcondition probes. */
export function probeResult(args: Record<string, unknown>) {
  const out: Record<string, unknown> = { ok: true, docId: state.docId, url: location.href };
  if (typeof args.text === 'string') {
    out.text = norm(document.body?.innerText).includes(norm(args.text));
  }
  if (args.target) {
    const found = match(args.target as Target);
    out.target = !('ok' in found) && visibleOf(found);
    // Ambiguity is not something waiting can clear up: report it with the
    // candidates so the caller can fail closed at once (ADR-007).
    out.targetAmbiguous = 'ok' in found && found.code === 'TARGET_AMBIGUOUS';
    if (out.targetAmbiguous) out.targetCandidates = ('candidates' in found ? found.candidates : undefined) ?? [];
  }
  if (args.targetGone) {
    const found = match(args.targetGone as Target);
    out.targetGone = 'ok' in found ? found.code === 'TARGET_NOT_FOUND' || found.code === 'STALE_SNAPSHOT' : !visibleOf(found);
  }
  return out;
}

/**
 * How this document loaded, from the Navigation Timing API: the HTTP status
 * of the main document, and when the first byte, DOMContentLoaded and load
 * arrived (ms from the start of the navigation). Numbers only; no URLs.
 */
export function loadInfo() {
  const nav = performance.getEntriesByType('navigation')[0] as (PerformanceNavigationTiming & { responseStatus?: number }) | undefined;
  const ms = (v: number | undefined) => (typeof v === 'number' && v > 0 ? Math.round(v) : null);
  return {
    ok: true,
    docId: state.docId,
    readyState: document.readyState,
    httpStatus: nav?.responseStatus || null,
    ttfbMs: ms(nav?.responseStart),
    domContentLoadedMs: ms(nav?.domContentLoadedEventStart),
    loadMs: ms(nav?.loadEventEnd),
    // A verification page (Cloudflare's "Just a moment...") often answers 403: say what it is, not "missing".
    challenge: detectChallenge(),
    // Google Docs streams its page: the document stays "loading" long after the editor works (E-17).
    editorReady: Boolean(canvasEditor()?.surface),
  };
}

export const BUSY_SELECTOR = [
  '[aria-busy="true"]', '[role="progressbar"]', 'progress', '[role="status"]', '[role="alert"]',
  '[class*="spinner" i]', '[class*="loading" i]', '[class*="loader" i]', '[id*="spinner" i]', '[id*="loading" i]',
].join(', ');
export const BUSY_WORDS = /load|wait|fetch|progress|processing|please|searching|saving/i;

/**
 * Whether the page shows that it is still working: a visible spinner,
 * progress bar, aria-busy region or a "Loading…" status. Returns a short label
 * for it (page text, like any snapshot), or null.
 */
export function busyState() {
  let indicator: string | null = null;
  for (const el of Array.from(document.querySelectorAll(BUSY_SELECTOR))) {
    // Our own status note is not the page working (BUG-H3).
    if (isOverlayNode(el) || !isVisible(el)) continue;
    const role = el.getAttribute('role');
    const text = clean((el as HTMLElement).innerText ?? el.textContent);
    if ((role === 'status' || role === 'alert') && !BUSY_WORDS.test(text)) continue;
    // A bar with a fixed value is a chart or a meter (a repository's language
    // split, a password-strength bar), not work in progress, unless its label
    // says so. An indeterminate bar (no value) always counts.
    if (role === 'progressbar' || el.tagName === 'PROGRESS') {
      const determinate = el.tagName === 'PROGRESS' ? el.hasAttribute('value') : el.hasAttribute('aria-valuenow');
      if (determinate && !BUSY_WORDS.test(`${text} ${el.getAttribute('aria-label') ?? ''}`)) continue;
    }
    indicator = clip(text || el.getAttribute('aria-label') || role || el.tagName.toLowerCase(), 60);
    break;
  }
  return { ok: true, docId: state.docId, readyState: document.readyState, mutations: state.mutations, indicator };
}
