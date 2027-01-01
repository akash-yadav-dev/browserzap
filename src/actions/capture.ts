/**
 * Looking at the page as the person sees it: `screenshot_capture` (viewport, one element, or the whole document) and
 * the preparation every capture shares (a hidden tab kept drawing, our own overlays taken down and put back).
 */

import type { ActionResult } from '../types/protocol';
import type { Target } from '../types/engine';
import { type ActionContext, pageState, type Params } from './context';
import { ActionFailure, completed } from './results';
import { withTimeout } from './polling';
import { engine } from './engine-client';
import { keepRendering } from './input';
import { cdp, ensureDebuggerAttached } from './debugger';
import { checkPage } from './policy';
import { resolveTarget } from './targeting';
import { fitsFullPage } from './capture-budget';

const MAX_SCREENSHOT_BASE64 = 6 * 1024 * 1024;
const SCREENSHOT_TIMEOUT_MS = 10_000;

/** How long a hidden tab gets to draw a frame (kept drawing by the tiny screencast) before it is brought forward. */
const CAPTURE_FRAME_MS = 500;

/** A hidden tab kept drawing captures quickly; past this it is brought to the front and captured again. */
const HIDDEN_CAPTURE_MS = 2000;

/** A screenshot's image format: jpeg (the default, small enough to transfer) or png (lossless). */
function screenshotFormat(value: unknown): 'png' | 'jpeg' {
  if (value === undefined || value === null || value === '') return 'jpeg';
  if (value === 'png' || value === 'jpeg') return value;
  throw new ActionFailure('INVALID_ARGUMENT', 'format must be "png" or "jpeg".');
}

/** The document's own CSS size, for a capture of the whole page (never the viewport's). */
async function documentSize(ctx: ActionContext): Promise<{ width: number; height: number }> {
  const metrics = await cdp<{ cssContentSize?: { width: number; height: number }; contentSize?: { width: number; height: number } }>(
    ctx.tabId, 'Page.getLayoutMetrics', {},
  );
  const size = metrics.cssContentSize ?? metrics.contentSize;
  if (!size || !(size.width > 0) || !(size.height > 0)) {
    throw new ActionFailure('INTERNAL', 'Chrome did not report the page size, so the whole page cannot be captured.');
  }
  return { width: Math.ceil(size.width), height: Math.ceil(size.height) };
}

/**
 * screenshot_capture: the viewport, one element (`target`), or the whole
 * document (`fullPage`), as jpeg or png. A full-page image that would not fit
 * in one transfer falls back to the viewport and says so (0.9.1).
 */
export async function doScreenshot(id: string, ctx: ActionContext, params: Params): Promise<ActionResult> {
  await checkPage(ctx);
  const format = screenshotFormat(params.format);
  const fullPage = params.fullPage === true;
  if (fullPage && params.target) {
    throw new ActionFailure('INVALID_ARGUMENT', 'Pass either target (one element) or fullPage (the whole document), not both.');
  }
  await ensureDebuggerAttached(ctx.tabId);
  const shot: Record<string, unknown> = { format, ...(format === 'jpeg' ? { quality: 70 } : {}) };
  if (params.target) {
    const { resolved } = await resolveTarget(ctx, params.target as Target, 'probe');
    if (!resolved.pageRect) throw new ActionFailure('TARGET_NOT_INTERACTABLE', 'The target has no visible area.');
    shot.clip = { ...resolved.pageRect, scale: 1 };
    shot.captureBeyondViewport = true;
  }
  // Read here only for the summary ("the session tab was brought to the front");
  // the move itself is one flow for every capture (prepareForCapture).
  let broughtForward = false;
  try {
    // Chrome renders no frames for a background tab, so a capture there waits
    // ~25 s for one. A screenshot is an explicit request to look at the page:
    // prepareForCapture keeps a hidden tab drawing (or, failing that, brings the
    // session tab to the front, A14), takes the cursor and
    // the "agent in control" indicator down, and suppresses the person's own
    // overlays (a hand-off prompt, the approval card) for the capture only. The
    // whole-page capture and the viewport capture it falls back to both run
    // inside it, so neither can skip a step (0.9.1).
    broughtForward = await prepareForCapture(ctx);
    const once = (options: Record<string, unknown>, ms: number) => withTimeout(
      cdp<{ data: string }>(ctx.tabId, 'Page.captureScreenshot', options),
      ms,
      () => new ActionFailure('TIMEOUT', 'Chrome did not produce a screenshot in time. Is the browser window minimised?'),
    );
    // A hidden tab that drew a frame should capture at once; if it still does not, it is brought to the front and
    // the capture is tried once more with the full budget (A14). A visible tab gets the full budget straight away.
    const capture = async (options: Record<string, unknown>) => {
      if (broughtForward) return once(options, SCREENSHOT_TIMEOUT_MS);
      const active = (await chrome.tabs.get(ctx.tabId)).active;
      if (active) return once(options, SCREENSHOT_TIMEOUT_MS);
      try {
        return await once(options, HIDDEN_CAPTURE_MS);
      } catch (err) {
        if (!(err instanceof ActionFailure && err.code === 'TIMEOUT')) throw err;
        await chrome.tabs.update(ctx.tabId, { active: true });
        broughtForward = true;
        await engine(ctx.tabId, 'captureMode', { frame: true, frameMs: 1000 }, 2000).catch(() => {});
        return once(options, SCREENSHOT_TIMEOUT_MS);
      }
    };
    let data: string;
    let fullPageTaken = false;
    let note = '';
    if (fullPage) {
      // The whole document: a clip of its own CSS size, rendered past the
      // viewport. Chrome's own capture limits, and this call's transfer budget,
      // are why a page too big for one image gets the viewport instead.
      try {
        const size = await documentSize(ctx);
        // Scale is optional metadata. Its timeout must not consume the capture
        // timeout or bypass the viewport fallback.
        const info = await engine<{ devicePixelRatio: number }>(ctx.tabId, 'viewportInfo', {}, CAPTURE_FRAME_MS)
          .catch(() => ({ devicePixelRatio: NaN }));
        if (!fitsFullPage(size.width, size.height, info.devicePixelRatio)) {
          throw new Error('the estimated bitmap exceeds the full-page pixel budget or the scale is unknown');
        }
        data = (await capture({
          ...shot,
          clip: { x: 0, y: 0, width: size.width, height: size.height, scale: 1 },
          captureBeyondViewport: true,
        })).data;
        fullPageTaken = true;
        if (data.length > MAX_SCREENSHOT_BASE64) {
          // Too large to transfer: the viewport capture of the same flow.
          data = (await capture(shot)).data;
          fullPageTaken = false;
          note = ` The whole page (${size.width} × ${size.height}) does not fit in one ${format} image, so only the visible part was captured.`;
        }
      } catch (err) {
        if (err instanceof ActionFailure && err.code === 'TIMEOUT') throw err;
        data = (await capture(shot)).data;
        note = ` The whole page could not be captured (${err instanceof Error ? err.message : String(err)}), ` +
          'so only the visible part was captured.';
      }
    } else {
      data = (await capture(shot)).data;
    }
    if (data.length > MAX_SCREENSHOT_BASE64) {
      throw new ActionFailure('INTERNAL', 'The screenshot was too large to transfer. Capture a smaller target.');
    }
    return completed(id,
      `Captured a screenshot${fullPageTaken ? ' of the whole page' : ''} in ${format === 'png' ? 'PNG' : 'JPEG'}` +
        `${broughtForward ? ' (the session tab was brought to the front)' : ''}.${note}`, {
        evidence: {
          format,
          fullPage: fullPageTaken,
          ...(fullPage && !fullPageTaken ? { fullPageFallback: true } : {}),
        },
        payload: { screenshot: data, format, fullPage: fullPageTaken },
      }, await pageState(ctx.tabId));
  } finally {
    // Whatever the capture did — the whole page, the viewport because the whole
    // page did not fit, an image too large to send, or an error — the person's
    // own overlays come back: nothing is ever left suppressed (0.9.1). This
    // covers prepareForCapture itself, so a failure there restores too.
    await restoreAfterCapture(ctx);
  }
}

/**
 * The page the person would see, without our own overlays in it, in one engine round trip (A14). A hidden tab is
 * first kept drawing with the tiny screencast (keepRendering) so the capture does not take the person's focus; only
 * when no frame is drawn in CAPTURE_FRAME_MS is the session tab brought to the front, and then the wait is for a
 * drawn frame, not a fixed pause. Returns whether the tab was brought forward (for the summary).
 */
export async function prepareForCapture(ctx: ActionContext): Promise<boolean> {
  const tab = await chrome.tabs.get(ctx.tabId);
  const args = { phase: 'on', frame: true, frameMs: CAPTURE_FRAME_MS };
  if (tab.active) {
    await engine(ctx.tabId, 'captureMode', args, CAPTURE_FRAME_MS + 1000).catch(() => {});
    return false;
  }
  await ensureDebuggerAttached(ctx.tabId).then(() => keepRendering(ctx.tabId)).catch(() => {});
  const hidden = await engine<{ framed?: boolean }>(ctx.tabId, 'captureMode', args, CAPTURE_FRAME_MS + 1000).catch(() => null);
  if (hidden?.framed === true) return false;
  await chrome.tabs.update(ctx.tabId, { active: true });
  await engine(ctx.tabId, 'captureMode', { frame: true, frameMs: 1000 }, 2000).catch(() => {});
  return true;
}

export async function restoreAfterCapture(ctx: ActionContext): Promise<void> {
  await engine(ctx.tabId, 'captureMode', { phase: 'off' }, 1000).catch(() => {});
}

export async function captureViewport(ctx: ActionContext): Promise<string> {
  const capture = await withTimeout(
    cdp<{ data: string }>(ctx.tabId, 'Page.captureScreenshot', { format: 'jpeg', quality: 60 }),
    SCREENSHOT_TIMEOUT_MS,
    () => new ActionFailure('TIMEOUT', 'Chrome did not produce a screenshot in time. Is the browser window minimised?'),
  );
  return capture.data;
}
