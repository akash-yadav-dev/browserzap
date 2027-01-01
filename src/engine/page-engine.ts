/**
 * BrowserZap page engine.
 *
 * Injected on demand into the top frame's *isolated world* with
 * chrome.scripting.executeScript. Page scripts cannot see it, call it or
 * tamper with its state, and it never evaluates strings: every operation is a
 * fixed function over JSON arguments. This replaces upstream's string-built
 * Runtime.evaluate selectors and its always-on content script.
 *
 * What lives here (docs/ADR/ADR-003-element-references-and-target-matching.md):
 *   - the bounded semantic snapshot (role, accessible name, state, context)
 *   - element references that survive attribute churn but go stale when the
 *     element is replaced or its role/name changes
 *   - deterministic target matching that refuses to guess: zero matches is
 *     TARGET_NOT_FOUND, more than one is TARGET_AMBIGUOUS, never "the first"
 *   - risk classification, sensitive-field detection and verification-page
 *     detection, which the service worker turns into policy
 *
 * Nothing in the engine returns the value of a text field. Fill verification
 * compares locally and reports a boolean.
 *
 * This file is the entry webpack injects: it registers the operations. The
 * engine itself is split by concern (docs/AUDIT.md AU-30): state, vocabulary,
 * dom, names, visibility, context, entries, match, snapshot, interact, keys,
 * changes, recorder.
 */

import { busyState, loadInfo, observe, unwatchChanges, watchChanges } from './changes';
import { pageCheck, viewportAudit, viewportInfo } from './checks';
import { measure } from './measure';
import { commentCaptureEnd, commentCaptureStart, commentPin, commentStart, commentStop, commentUnpin } from './comment';
import { approval } from './approval';
import { cursor } from './cursor';
import { handoff } from './handoff';
import { indicator, stopDelay } from './indicator';
import { note } from './note';
import { click, fillApply, fillPrepare, fillSelect, fillVerify, selectOption } from './interact';
import { changeReport, hover, interactiveList, rememberControls, scrollState, tabState, targetInfo } from './fidelity';
import { canvasInfo } from './canvas';
import { pointerPair, pointerPoints } from '../pointer/engine';
import { pressTarget } from './under-point';
import { formatAtCaret, selectTextCheck, selectTextPrepare } from '../selection/engine';
import { keyContext, pressKey, scroll } from './keys';
import { fail } from './match';
import { recordStart, recordStop } from './recorder';
import { siteError } from './site-error';
import { fileInput } from './upload';
import { removeStaleOverlays } from './overlay';
import { hitCheck, resolve, snapshot } from './snapshot';
import { disarmHitGuard, hitGuardOutcome } from './hit-guard';
import { resetMemos, state } from './state';
import { styleSync } from './style-sheets';

declare global {
  // eslint-disable-next-line no-var
  var __browserzapEngine: { version: number; run: (op: string, args: Record<string, unknown>) => unknown } | undefined;
}

const ENGINE_VERSION = 31;

/**
 * Right before a trusted click, in one round trip (perf wave 1, A6 + A7): the cursor's `aim` first (Stop and the
 * approval card step aside, the glide starts, answer within ~80 ms), then the dispatch-time re-check of the element
 * under the click point, which also arms the hit guard (`guard: true`); the change report's baseline (capped) is taken
 * between the two, after the aim and before the guard is armed.
 */
async function aimAndCheck(args: Record<string, unknown>): Promise<unknown> {
  // Wait before announcing a press or arming its guard. A navigation
  // destroys this context. A moved or changed target is checked below.
  if (args.guard === true && args.point) {
    const delay = stopDelay(args.point as { x: number; y: number });
    if (delay > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, delay + 1));
      resetMemos();
    }
  }
  const aimed = await cursor({ ...args, phase: 'aim' }) as { mutations?: number };
  // The controls before the click, for the change report (A9): taken here, so it costs no extra round trip. Taken
  // before the check arms the hit guard, so its time never eats into the guard's window (R2-06).
  if (args.remember === true) rememberControls();
  const check = typeof args.ref === 'string' ? hitCheck(args) : null;
  return { ok: true, mutations: aimed.mutations, check };
}

/** Resolve after two animation frames (a frame with our overlays gone has been drawn), or false after `ms`. */
function nextFrame(ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      clearTimeout(timer);
      resolve(true);
    }));
  });
}

/**
 * Screenshots in one round trip (perf wave 1, A14). `on`: the cursor, the indicator and the note hide, the hand-off
 * prompt and the approval card are suppressed. `off`: the person's own overlays come back. `frame: true` also waits
 * (bounded) for a drawn frame, so a just-shown tab is captured with content instead of after a fixed pause.
 */
async function captureMode(args: Record<string, unknown>): Promise<unknown> {
  const steps: Array<() => unknown> = args.phase === 'on'
    ? [
        () => cursor({ phase: 'hide', immediate: true }),
        () => indicator({ phase: 'hide', immediate: true }),
        () => handoff({ phase: 'suppress' }),
        () => approval({ phase: 'suppress' }),
        () => note({ phase: 'hide' }),
      ]
    : args.phase === 'off'
      ? [() => handoff({ phase: 'restore' }), () => approval({ phase: 'restore' })]
      : [];
  for (const step of steps) {
    try {
      await step();
    } catch {
      // One overlay failing must not keep the others from hiding or coming back.
    }
  }
  const framed = args.frame === true ? await nextFrame(Number(args.frameMs) || 500) : undefined;
  return { ok: true, framed };
}

/**
 * The concluding reads of a click or key press in one round trip (perf wave 1, A3): the site-error check and, when
 * asked, the change report. Was two engine calls.
 */
function conclude(args: Record<string, unknown>): unknown {
  const site = siteError(args);
  // A press that had not arrived when the click was sent may have been cancelled by the hit guard since (R1-05).
  const guard = args.guard === true ? hitGuardOutcome(guardIdOf(args)) : undefined;
  const report = args.report === true ? (changeReport() as { report?: unknown }).report ?? null : null;
  return { ok: true, siteError: site.siteError, report, ...(guard ? { guard } : {}) };
}

/** The click attempt's hit-guard id, when the worker sent one (V3-1). */
function guardIdOf(args: Record<string, unknown>): number | undefined {
  return typeof args.guardId === 'number' ? args.guardId : undefined;
}

const OPERATIONS: Record<string, (args: Record<string, unknown>) => unknown> = {
  loadInfo,
  busyState,
  measure,
  pageCheck,
  viewportAudit,
  viewportInfo,
  styleSync,
  recordStart,
  recordStop,
  commentStart,
  commentStop,
  commentPin,
  commentUnpin,
  commentCaptureStart,
  commentCaptureEnd,
  snapshot,
  siteError,
  fileInput,
  resolve,
  hitCheck,
  aimAndCheck,
  hitGuard: (args) => {
    // `disarm`: the click was refused before its press, so no guard may stay armed (R2-01).
    // `guardId` (V3-1): only that attempt's guard is disarmed or read, so a late disarm cannot end a retry's guard.
    if (args.disarm === true) {
      disarmHitGuard(guardIdOf(args));
      return { ok: true, outcome: 'none' };
    }
    return { ok: true, outcome: hitGuardOutcome(guardIdOf(args)) };
  },
  click,
  cursor,
  indicator,
  handoff,
  approval,
  note,
  captureMode,
  fillPrepare,
  fillApply,
  fillSelect,
  fillVerify,
  selectOption,
  tabState,
  interactiveList,
  targetInfo,
  hover,
  scrollState,
  observe,
  keyContext: (args) => {
    if (args.remember === true) rememberControls();
    return keyContext(args);
  },
  changeReport,
  conclude,
  unwatch: () => {
    unwatchChanges();
    return { ok: true };
  },
  canvasInfo,
  pointerPoints,
  pointerPair,
  pressTarget,
  selectTextPrepare,
  selectTextCheck,
  formatAtCaret,
  pressKey,
  scroll,
};

if (globalThis.__browserzapEngine?.version !== ENGINE_VERSION) {
  removeStaleOverlays();
  globalThis.__browserzapEngine = {
    version: ENGINE_VERSION,
    run(op: string, args: Record<string, unknown>) {
      const fn = Object.prototype.hasOwnProperty.call(OPERATIONS, op) ? OPERATIONS[op] : undefined;
      if (!fn) return fail('INVALID_ARGUMENT', `Unknown engine operation: ${op}`);
      resetMemos();
      // Any operation but `unwatch` means an agent is working here again: the change watcher must be on.
      if (op !== 'unwatch') watchChanges();
      try {
        const result = fn(args ?? {});
        // A failure carries the change counter, so a target wait can tell a page that is still changing from one
        // that has stopped (A8). Numbers only.
        if (result && typeof result === 'object' && (result as { ok?: unknown }).ok === false && !('mutations' in result)) {
          (result as { mutations?: number }).mutations = state.mutations;
        }
        return result;
      } catch (err) {
        return fail('INTERNAL', err instanceof Error ? err.message : String(err));
      } finally {
        resetMemos();
      }
    },
  };
}
