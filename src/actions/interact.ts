/**
 * Acting on one element with the pointer or the wheel: `element_click`, `element_hover`, `browser_scroll`.
 */

import type { ActionResult } from '../types/protocol';
import { CONFIRMATION_RISKS, type EngineFailure, type Expectation, outranks, type PressedControl, type ResolvedTarget, type Target } from '../types/engine';
import { LIMITS } from '../types/limits';
import { type ActionContext, boundedTimeout, normName, pageState, type Params, timed } from './context';
import { ActionFailure, completed, failed, fromEngine } from './results';
import { poll } from './polling';
import { engine, TARGET_POLL_START_MS } from './engine-client';
import { clickResolved, clickVariantOf, cursorLabel, drawCursor, movedAtClick, NotClicked, sendInput } from './input';
import { ensureDebuggerAttached } from './debugger';
import { type Observation, observeAfter } from './verify';
import { networkState, retryCheckpoint } from './network';
import { settleBeforeAction } from './settle';
import { offsetPoints } from '../pointer/actions';
import { concludeReads, describeSiteError, SITE_ERROR_NEXT } from './site';
import { readNetwork } from './devlog';
import { checkPage, gateChallenge, requireApproval } from './policy';
import { describeResolved, elementOf, mayFailFast, resolveTarget, targetWait, waitEvidence } from './targeting';
import { settleUnlessCanvas } from './canvas';

/**
 * How long a click watches for its effect. `timeoutMs` is the click's whole
 * budget: what finding the target used is not given again to watching the
 * result, which still gets at least its default (audit AU-32).
 */
function watchBudget(params: Params, expect: Expectation | undefined, waitedMs: number): number {
  const floor = expect ? LIMITS.DEFAULT_EXPECT_TIMEOUT_MS : LIMITS.DEFAULT_SETTLE_MS;
  if (params.timeoutMs === undefined) return floor;
  return Math.max(floor, boundedTimeout(params.timeoutMs, floor) - waitedMs);
}

/**
 * A request path with id-looking segments replaced, so a recorded expectation
 * can name the request without keeping a value (0.6.0 step expectations).
 */
function pathTemplate(url: string): string {
  try {
    const path = new URL(url).pathname;
    return path.split('/').map((part) => (
      /^\d+$/.test(part) || /^[0-9a-f]{8,}$/i.test(part) || /^[0-9a-f-]{20,}$/i.test(part) ? '*' : part
    )).join('/').slice(0, 200);
  } catch {
    return '';
  }
}

/**
 * What a click on `resolved` presses: the target itself, or a control inside it that lies where the click goes and
 * commits the person to more (a "Delete" button in the middle of a card, a "Pay" button under an `offset`). With an
 * offset the click point is measured here too, so every look at the target ends with the point that is judged.
 */
async function pressedBy(ctx: ActionContext, resolved: ResolvedTarget, offset: { x: number; y: number } | null): Promise<PressedControl | ResolvedTarget> {
  if (!offset) return resolved.presses ?? resolved;
  resolved.point = (await offsetPoints(ctx, resolved.ref, [offset])).points[0];
  const under = await engine<{ ok: true; start: PressedControl | null }>(ctx.tabId, 'pressTarget', { start: resolved.point });
  return under.start && outranks(under.start.risk, resolved.risk) ? under.start : resolved;
}

const pressPrint = (control: { role: string; name: string }) => `${control.role}|${normName(control.name)}`;

export async function doClick(id: string, ctx: ActionContext, params: Params): Promise<ActionResult> {
  // Button, double click and modifiers (A10): checked before anything touches the page.
  const variant = clickVariantOf(params);
  const page = await checkPage(ctx);
  const target = params.target as Target;
  const expect = params.expect as Expectation | undefined;
  // Give the app the moment a person gives it before acting (D-34). The settle
  // is part of the click's budget, not extra on top of it (audit AU-32). A canvas editor never looks idle (E-11).
  // The settle and the first look for the target run side by side (perf wave 1, A5): a late target and a busy
  // network no longer add up. Nothing is clicked before the settle is over, and a target found while the page was
  // still busy is looked up again afterwards, so the click uses where it is now.
  const startedAt = Date.now();
  const [{ settledMs, canvas, watchMs }, first] = await Promise.all([
    settleUnlessCanvas(ctx),
    resolveTarget(ctx, target, 'click', targetWait(params), mayFailFast(params)),
  ]);
  const settleLimit = settledMs >= LIMITS.SETTLE_MAX_MS
    ? (networkState(ctx.tabId).settle.pending ? 'pending-requests' : 'continuous-activity') : undefined;
  let { resolved, reResolved, waitedMs, busyMs, slowestSeen } = first;
  if (settledMs > 0) {
    const again = await resolveTarget(ctx, target, 'click', Math.max(0, targetWait(params) - (Date.now() - startedAt)));
    ({ resolved, reResolved } = again);
    waitedMs = Math.max(waitedMs, again.waitedMs);
    busyMs += again.busyMs;
    slowestSeen = again.slowestSeen ?? slowestSeen;
  }
  gateChallenge(ctx, resolved);

  // A point inside the element (a canvas, a map, a slider track): offset in CSS px from its top-left (E-15).
  const rawOffset = params.offset as { x: number; y: number } | undefined;
  const offset = rawOffset ? { x: Number(rawOffset.x), y: Number(rawOffset.y) } : null;
  let pressed = await pressedBy(ctx, resolved, offset);
  if (CONFIRMATION_RISKS.has(pressed.risk)) {
    await requireApproval(ctx, {
      fingerprint: pressPrint(pressed),
      origin: page.origin,
      summary: `Click ${describeResolved(pressed)}`,
      risk: pressed.risk,
      docId: resolved.docId,
      url: resolved.url,
    }, params.approvalId as string | undefined, pressed.ref);
    // Approval may have taken a while; re-resolve so the click lands on the
    // element that was approved, at its current position.
    const again = await engine<ResolvedTarget | EngineFailure>(ctx.tabId, 'resolve', {
      target: { ref: resolved.ref }, purpose: 'click', scroll: true,
    });
    if (!again.ok) throw fromEngine(again);
    resolved = again;
    const now = await pressedBy(ctx, resolved, offset);
    if (now.risk !== pressed.risk || pressPrint(now) !== pressPrint(pressed)) {
      throw new ActionFailure('STALE_SNAPSHOT', `The page changed while waiting for approval: ${describeResolved(pressed)} is no longer where the click would land, so nothing was clicked.`, {
        nextAction: 'Run page_inspect and click the control again.',
      });
    }
    pressed = now;
  }

  // Requests that go out are the page reacting: count them from before the click.
  const netBefore = networkState(ctx.tabId);
  const networkStarted = netBefore.started;
  const clickStartedAt = Date.now();
  // The element is measured again right before the click (A7). Refused there (covered, moved away, replaced), nothing
  // was sent, so it is looked up again within the click's own target budget, at most twice. An approved element is
  // looked up by its ref only, so the approval stays with the element the person saw.
  let clickVia: 'trusted' | 'dom';
  let guardPending: boolean | undefined;
  let guardId: number | undefined;
  let pressUnseen: boolean | undefined;
  for (let attempt = 0; ; attempt += 1) {
    try {
      // Cross-origin iframe targets (e.g. Excel Online WacFrame) absorb pointer events inside the child frame, so
      // frame 0's hit guard cannot observe the press. Ordinary buttons on the same page keep hitGuard protection.
      ({ via: clickVia, guardPending, guardId, pressUnseen } = await clickResolved(ctx, resolved, cursorLabel('click', resolved.name, resolved.sensitive), !params.offset && !resolved.isIframe, true, variant));
      break;
    } catch (err) {
      const left = targetWait(params) - (Date.now() - startedAt);
      if (!(err instanceof NotClicked) || attempt >= 2 || left <= 0) throw err;
      const consequential = CONFIRMATION_RISKS.has(pressed.risk);
      const again = await resolveTarget(ctx, consequential ? { ref: resolved.ref } : target, 'click', left);
      if (consequential && again.resolved.ref !== resolved.ref) throw err;
      resolved = again.resolved;
      waitedMs += again.waitedMs;
      // What the click would press now needs the same answer as before: anything else that needs one is not clicked.
      const now = await pressedBy(ctx, resolved, offset);
      if (CONFIRMATION_RISKS.has(now.risk) && !(consequential && now.risk === pressed.risk && pressPrint(now) === pressPrint(pressed))) throw err;
      pressed = now;
    }
  }

  const evidence = await observeAfter(ctx, {
    docId: resolved.docId,
    mutations: resolved.mutations,
    at: clickStartedAt,
    url: resolved.url,
    ref: resolved.ref,
    state: resolved.state,
    networkStarted,
    networkTrackingId: netBefore.trackingId,
    networkOutbound: netBefore.outbound,
    networkNavigations: netBefore.navigations,
    networkWrites: netBefore.writes,
    mayNavigate: resolved.mayNavigate,
    disclosureToken: !expect && !offset && !guardPending && !pressUnseen && clickVia === 'trusted'
      && pressed.ref === resolved.ref && pressed.risk === 'reversible' && !params.approvalId
      && variant.button === 'left' && variant.clickCount === 1 && !variant.modifiers
      ? resolved.disclosureToken : undefined,
    // An SPA draws a click's result when the requests it started (a fetch, then the lazy script it pulls in) are done:
    // the click is not reported settled while they load (F1).
    networkSinceMs: clickStartedAt,
  }, expect, canvas && !expect && params.timeoutMs === undefined ? watchMs : watchBudget(params, expect, waitedMs + settledMs));
  if (settleLimit) evidence.settleLimit = settleLimit;
  if (ctx.timings?.follow && resolved.disclosureToken === undefined && resolved.state?.expanded !== undefined) {
    evidence.disclosureFallback = 'ineligible-trigger';
  }
  if (reResolved) evidence.reResolvedStaleRef = true;
  if (waitedMs >= TARGET_POLL_START_MS) evidence.waitedForTargetMs = waitedMs;
  if (settledMs > 0) evidence.waitedForSettleMs = settledMs;
  Object.assign(evidence, waitEvidence(waitedMs, busyMs, slowestSeen));
  evidence.risk = pressed.risk;
  if (evidence.noObservableChange && evidence.requestsStarted === 0 && pressed.risk === 'reversible') {
    evidence.retryCheckpoint = retryCheckpoint(netBefore.trackingId, netBefore.outbound);
  }
  if (pressed.ref !== resolved.ref) evidence.pressed = { ref: pressed.ref, role: pressed.role, name: pressed.name };
  evidence.clickVia = clickVia;
  if (variant.button !== 'left' || variant.clickCount !== 1 || variant.modifiers) {
    evidence.button = variant.button;
    evidence.clickCount = variant.clickCount;
    if (variant.modifiers) evidence.modifiers = params.modifiers;
  }
  // What the click set off: a request the recorder can name (method + path only).
  if (evidence.requestsStarted) {
    const started = readNetwork(ctx.tabId, { sinceMs: clickStartedAt, limit: 1 }).requests[0];
    const path = started ? pathTemplate(started.url) : '';
    if (started && path) evidence.requestStarted = { method: started.method, pathContains: path };
  }
  if (evidence.noObservableChange && clickVia === 'dom') {
    evidence.clickNote = 'The debugger could not attach, so the click was dispatched inside the page. ' +
      'If this site ignores untrusted clicks, allow BrowserZap to control the tab and retry.';
  }
  const what = describeResolved(resolved);
  // Concluding reads run side by side (A1/A2): the address and the site-error check.
  const [state, { site, report, blocked, guard }] = await timed(ctx, 'conclude', Promise.all([
    pageState(ctx.tabId), concludeReads(ctx.tabId, !evidence.navigated, guardPending === true ? guardId ?? true : false),
  ]));
  if (report) evidence.changes = report;
  // A dialog that opened, or controls the click added or removed, are a change the page made (V4-3): the result must
  // not also say that nothing changed, and a replay must not take the click for one that had no effect.
  if (evidence.noObservableChange && (evidence.appeared || report)) {
    delete evidence.noObservableChange;
    delete evidence.clickNote;
  }
  // The press arrived only after the click returned, and the hit guard cancelled it: nothing was clicked (R1-05).
  if (blocked) {
    const refused = movedAtClick(resolved);
    return failed(id, refused.code, refused.message, {
      ...refused.extra, evidence: { ...evidence, clickDispatched: false, noObservableChange: true },
    }, state);
  }

  // An in-app error page is a change, but not a useful one: the click must not
  // be reported as "the page changed" (D-34).
  if (site) {
    return failed(id, 'SITE_ERROR', `Clicked ${what}, but ${describeSiteError(site)}.`, {
      evidence: { ...evidence, clickDispatched: true, siteError: site },
      nextAction: SITE_ERROR_NEXT,
    }, state);
  }

  // The press was sent, but the armed hit guard never saw it reach the target (V3-1). Without other evidence that the
  // click acted, it is not reported as a click: a press that went nowhere must never read as `ok`.
  const unseen = pressUnseen === true || (guardPending === true && guard !== 'hit' && evidence.navigated !== true);
  if (unseen) {
    if (!clickEffectSeen(ctx, evidence, report, netBefore)) {
      const consequential = CONFIRMATION_RISKS.has(pressed.risk);
      return failed(id, 'POSTCONDITION_NOT_MET',
        `Pressed ${what}, but the press was not seen reaching it and the page showed no effect, so the click is not confirmed.`, {
          evidence: { ...evidence, clickDispatched: true, pressUnseen: true },
          nextAction: consequential
            ? 'Do NOT click again yet — the action may still have happened. Check with page_inspect or wait_for_state first.'
            : 'Check the page with page_inspect before clicking again: the press may have acted, and a retry could act twice.',
        }, state);
    }
    evidence.pressUnseen = true;
  }

  if (expect && evidence.expectationMet === false) {
    const consequential = CONFIRMATION_RISKS.has(pressed.risk);
    return failed(id, 'POSTCONDITION_NOT_MET', `Clicked ${what}, but the expected result did not appear in time.`, {
      evidence: { ...evidence, clickDispatched: true },
      nextAction: consequential
        ? 'Do NOT click again — the action may still be in progress. Check with wait_for_state or page_inspect first.'
        : 'Check the page with page_inspect before trying again.',
    }, state);
  }
  if (evidence.disclosureFallback === 'state-unchanged') {
    return completed(id, `Clicked ${what}, but the disclosure state did not change. Inspect the page before trying again.`, {
      evidence, payload: { ref: resolved.ref, element: elementOf(resolved) },
    }, state);
  }
  const summary = expect
    ? `Clicked ${what} and verified the expected result.`
    : evidence.noObservableChange
      ? `Clicked ${what}, but no page change was observed. The click may have had no effect.`
      : `Clicked ${what}; the page ${evidence.navigated ? 'navigated' : 'changed'}.`;
  return completed(id, summary, { evidence, payload: { ref: resolved.ref, element: elementOf(resolved) } }, state);
}

/**
 * Evidence, other than the hit guard, that a click acted (V3-1): the page navigated or changed its address, the target's
 * own state changed, the expectation was met, a dialog opened, the change report lists added or removed controls, or
 * the main frame started a document load or a writing request (the follow rule, N-6). A plain DOM change or a GET is
 * not enough: it may be the page changing on its own (a drawer sliding in, a poll).
 */
function clickEffectSeen(
  ctx: ActionContext, evidence: Record<string, unknown>, report: Record<string, unknown> | null,
  netBefore: { navigations?: number; writes?: number },
): boolean {
  if (evidence.navigated === true || evidence.urlChanged === true || evidence.targetStateChanged === true) return true;
  if (evidence.expectationMet === true || evidence.appeared || report) return true;
  const now = networkState(ctx.tabId);
  if (netBefore.navigations !== undefined && now.navigations > netBefore.navigations) return true;
  return netBefore.writes !== undefined && (now.writes ?? 0) > netBefore.writes;
}

interface ScrollState {
  ok: true;
  x: number;
  y: number;
  height?: number;
  atEnd: boolean;
  point: { x: number; y: number };
}

/**
 * Hover one element with a trusted mouse move (F-5). Read-only: no approval.
 * Reports what appeared — new controls a menu or hover-revealed row button
 * brought in — plus whether the page changed at all.
 */
export async function doHover(id: string, ctx: ActionContext, params: Params): Promise<ActionResult> {
  await checkPage(ctx);
  await settleBeforeAction(ctx);
  // The same resolution and refusal as element_click: ambiguous, hidden, disabled or covered targets are refused.
  const { resolved } = await resolveTarget(ctx, params.target as Target, 'click', targetWait(params));
  gateChallenge(ctx, resolved);

  const before = await engine<Observation>(ctx.tabId, 'observe', {});
  const beforeList = await engine<{ ok: true; items: Array<{ role: string; name: string }> }>(ctx.tabId, 'interactiveList', {});
  if (resolved.point) {
    drawCursor(ctx, {
      phase: 'move',
      point: resolved.point,
      label: cursorLabel('hover', resolved.name, resolved.sensitive),
      marker: 'arrow',
    });
  }

  let input: 'trusted' | 'dom' = 'trusted';
  try {
    await ensureDebuggerAttached(ctx.tabId);
    if (!resolved.point) throw new ActionFailure('TARGET_NOT_INTERACTABLE', 'The target has no visible position to hover.');
    await sendInput(ctx.tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved', x: resolved.point.x, y: resolved.point.y, buttons: 0,
    });
  } catch (err) {
    if (!(err instanceof ActionFailure && err.code === 'PERMISSION_REQUIRED')) throw err;
    input = 'dom';
    const fallback = await engine<{ ok: boolean; message?: string }>(ctx.tabId, 'hover', { ref: resolved.ref });
    if (!fallback.ok) throw fromEngine(fallback as unknown as EngineFailure);
  }

  const evidence = await observeAfter(
    ctx,
    { docId: before.docId, mutations: before.mutations, at: before.at, url: before.url },
    undefined,
    Math.min(900, LIMITS.DEFAULT_SETTLE_MS),
  );
  const afterList = await engine<{ ok: true; items: Array<{ role: string; name: string }> }>(ctx.tabId, 'interactiveList', {})
    .catch(() => null);
  const appeared = diffInteractive(beforeList.items, afterList?.items ?? []);
  const targetState = await engine<Record<string, unknown>>(ctx.tabId, 'targetInfo', { ref: resolved.ref }).catch(() => null);
  evidence.input = input;
  if (appeared.length) evidence.appeared = appeared;
  if (targetState && 'ok' in targetState) evidence.targetState = targetState;

  const what = describeResolved(resolved);
  const withNames = appeared.slice(0, 4).map((item) => `${item.role} "${item.name}"`).join(', ');
  const summary = appeared.length
    ? `Hovered ${what}; ${appeared.length} new control(s) appeared (${withNames}${appeared.length > 4 ? ', …' : ''}).`
    : evidence.domChanged
      ? `Hovered ${what}; the page changed.`
      : `Hovered ${what}, but no visible change was observed.`;
  return completed(id, summary, {
    evidence,
    payload: { ref: resolved.ref, element: elementOf(resolved) },
  }, await pageState(ctx.tabId));
}

function diffInteractive(
  before: Array<{ role: string; name: string }>,
  after: Array<{ role: string; name: string }>,
): Array<{ role: string; name: string }> {
  const seen = new Set(before.map((item) => `${item.role}|${item.name}`));
  const appeared: Array<{ role: string; name: string }> = [];
  for (const item of after) {
    const key = `${item.role}|${item.name}`;
    if (seen.has(key)) continue;
    appeared.push(item);
    if (appeared.length >= 8) break;
  }
  return appeared;
}

/**
 * Scroll with a trusted wheel event at the target (or the viewport centre), so
 * infinite lists and wheel-driven widgets load more (F-6). The in-page
 * `scrollBy` stays as the fallback when the debugger cannot attach.
 */
/** After a scroll reaches the bottom, how long to watch for the page to load more. */
const SCROLL_GROWTH_MS = 1200;

export async function doScroll(id: string, ctx: ActionContext, params: Params): Promise<ActionResult> {
  await checkPage(ctx);
  await settleBeforeAction(ctx);
  const direction = String(params.direction ?? 'down');
  const amount = Math.min(Math.max(Number(params.amount) || 600, 1), 5000);
  const dx = direction === 'left' ? -amount : direction === 'right' ? amount : 0;
  const dy = direction === 'up' ? -amount : direction === 'down' ? amount : 0;
  const before = await engine<ScrollState | EngineFailure>(ctx.tabId, 'scrollState', { target: params.target });
  if (!before.ok) throw fromEngine(before);

  try {
    await ensureDebuggerAttached(ctx.tabId);
    await sendInput(ctx.tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseWheel', x: before.point.x, y: before.point.y, deltaX: dx, deltaY: dy,
    });
  } catch (err) {
    if (!(err instanceof ActionFailure && err.code === 'PERMISSION_REQUIRED')) throw err;
    const fallback = await engine<{ ok: true; moved: boolean; position: { x: number; y: number }; atEnd: boolean } | EngineFailure>(
      ctx.tabId, 'scroll', { direction: params.direction, amount: params.amount, target: params.target },
    );
    if (!fallback.ok) throw fromEngine(fallback);
    return completed(id, fallback.moved ? `Scrolled ${direction}.` : 'Nothing moved — already at the edge.', {
      evidence: { moved: fallback.moved, position: fallback.position, atEnd: fallback.atEnd, input: 'dom' },
    }, await pageState(ctx.tabId));
  }

  // The wheel is asynchronous: watch for the page to move (bounded, polled).
  let position = { x: before.x, y: before.y };
  let atEnd = before.atEnd;
  await poll<true>({ budgetMs: 800, intervalMs: 50, signal: ctx.signal }, async () => {
    const now = await engine<ScrollState>(ctx.tabId, 'scrollState', { target: params.target });
    if (!now.ok) return { done: true, value: true };
    position = { x: now.x, y: now.y };
    atEnd = now.atEnd;
    return { done: position.x !== before.x || position.y !== before.y, value: true };
  });
  const moved = position.x !== before.x || position.y !== before.y;
  // Reaching the bottom often makes the page load more (lazy sections, infinite lists): `atEnd` is only reported
  // once the height has held for a moment, or the result says the page grew (backlog E-10). Bounded poll (ADR-007).
  let grew = false;
  if (atEnd && dy > 0) {
    const startHeight = (await engine<ScrollState>(ctx.tabId, 'scrollState', { target: params.target }).catch(() => null))?.height;
    if (typeof startHeight === 'number') {
      await poll<true>({ budgetMs: SCROLL_GROWTH_MS, intervalMs: 100, signal: ctx.signal }, async () => {
        const now = await engine<ScrollState>(ctx.tabId, 'scrollState', { target: params.target });
        if (!now.ok) return { done: true, value: true };
        if (typeof now.height === 'number' && now.height > startHeight + 2) {
          grew = true;
          atEnd = now.atEnd;
          return { done: true, value: true };
        }
        return { done: false };
      });
    }
  }
  const summary = !moved ? (grew ? 'Nothing moved, but the page loaded more below: scroll again.' : 'Nothing moved — already at the edge.')
    : grew ? `Scrolled ${direction}; the page loaded more below, so this is not the end yet: scroll again.` : `Scrolled ${direction}.`;
  return completed(id, summary, {
    evidence: { moved, position, atEnd, ...(grew ? { pageGrew: true } : {}), input: 'trusted' },
  }, await pageState(ctx.tabId));
}
