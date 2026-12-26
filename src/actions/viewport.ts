/**
 * `page_viewport`: device emulation, zoom, reset, and the multi-device sweep with its responsive read-back.
 */

import type { ActionResult } from '../types/protocol';
import { type ActionContext, pageState, type Params } from './context';
import { ActionFailure, completed } from './results';
import { poll } from './polling';
import { engine } from './engine-client';
import { ensureDebuggerAttached, holdDebugger, releaseDebugger } from './debugger';
import { applyEmulation, applyZoom, markHeld, resetViewport, type ViewportDevice, viewportFor } from './emulation';
import { checkPage } from './policy';
import { captureViewport, prepareForCapture, restoreAfterCapture } from './capture';

// ─── Responsive check (0.9, docs/releases/0.9-backlog.md §V) ─────────────────

interface ViewportReadback {
  width: number;
  height: number;
  devicePixelRatio: number;
  horizontalOverflow: boolean;
  overflowPx: number;
  scrollWidth: number;
  wideElements: { count: number; refs: Array<{ ref: string; tag: string }>; truncated: boolean };
  smallText: { count: number; threshold: number };
  tapTargets: { count: number; checked: number };
  elementsScanned: number;
  scanTruncated: boolean;
}

interface AuditResult extends ViewportReadback {
  ok: boolean;
  url: string;
  viewport: { width: number; height: number; devicePixelRatio: number };
  scanned: { elements: number; truncated: boolean };
}

/** Total base64 a sweep may carry back: the bridge's extension frame is 8 MiB. */
const MAX_SWEEP_BASE64_TOTAL = 6 * 1024 * 1024;

function readbackOf(audit: AuditResult): ViewportReadback {
  return {
    width: audit.viewport.width,
    height: audit.viewport.height,
    devicePixelRatio: audit.viewport.devicePixelRatio,
    horizontalOverflow: audit.horizontalOverflow,
    overflowPx: audit.overflowPx,
    scrollWidth: audit.scrollWidth,
    wideElements: audit.wideElements,
    smallText: audit.smallText,
    tapTargets: audit.tapTargets,
    elementsScanned: audit.scanned.elements,
    scanTruncated: audit.scanned.truncated,
  };
}

/** How a read-back reads in the result, without any page text. */
function describeReadback(read: ViewportReadback): string {
  const parts: string[] = [];
  parts.push(read.horizontalOverflow
    ? `the page is ${read.overflowPx} px wider than the viewport (horizontal scroll)`
    : 'no horizontal overflow');
  if (read.wideElements.count) parts.push(`${read.wideElements.count} element(s) wider than the viewport`);
  if (read.smallText.count) parts.push(`${read.smallText.count} element(s) with text under ${read.smallText.threshold} px`);
  if (read.tapTargets.count) parts.push(`${read.tapTargets.count} tap target(s) under 24 px`);
  return parts.join(', ');
}

/** Wait (bounded) until the page reports the emulated CSS size and pixel ratio. */
async function waitForDeviceSize(ctx: ActionContext, device: ViewportDevice): Promise<boolean> {
  const outcome = await poll<true>({ budgetMs: 3000, intervalMs: 50, maxIntervalMs: 250, signal: ctx.signal }, async () => {
    const info = await engine<{ screenWidth?: number; screenHeight?: number; devicePixelRatio?: number }>(ctx.tabId, 'viewportInfo', {});
    // screen.* is exactly the emulated device; the layout width can differ (a page with no viewport meta lays out at 980).
    const ok = Math.abs(Number(info.screenWidth) - device.width) <= 1
      && Math.abs(Number(info.screenHeight) - device.height) <= 1
      && Math.abs(Number(info.devicePixelRatio) - device.scale) < 0.01;
    return { done: ok };
  });
  return outcome.done;
}

async function doSweep(id: string, ctx: ActionContext, devices: ViewportDevice[]): Promise<ActionResult> {
  const held = viewportFor(ctx.tabId)?.held === true;
  if (!held) holdDebugger(ctx.tabId);
  const results: Array<{
    device: string; width: number; height: number; scale: number;
    readback: ViewportReadback; sizeUnverified?: boolean;
  }> = [];
  const screenshots: Array<{ device: string; data: string; format: 'jpeg' }> = [];
  let bytes = 0;
  let truncated: string | null = null;
  let resetComplete = false;
  try {
    await prepareForCapture(ctx);
    for (const device of devices) {
      try {
        await ensureDebuggerAttached(ctx.tabId);
        await applyEmulation(ctx.tabId, device);
      } catch (err) {
        throw new ActionFailure('PERMISSION_REQUIRED',
          `Chrome refused BrowserZap's debugger, so ${device.name} could not be emulated.`,
          { nextAction: 'Ask the user to allow BrowserZap to control this tab, or to update the extension.' });
      }
      const sized = await waitForDeviceSize(ctx, device);
      const audit = await engine<AuditResult>(ctx.tabId, 'viewportAudit', {});
      const readback = readbackOf(audit);
      const data = await captureViewport(ctx);
      if (bytes + data.length > MAX_SWEEP_BASE64_TOTAL) {
        truncated = `The sweep stopped after ${screenshots.length} screenshot(s): the images would not fit in one transfer. Sweep fewer devices at a time.`;
        break;
      }
      bytes += data.length;
      screenshots.push({ device: device.name, data, format: 'jpeg' });
      results.push({
        device: device.name,
        width: device.width,
        height: device.height,
        scale: device.scale,
        readback,
        ...(sized ? {} : { sizeUnverified: true }),
      });
    }
  } finally {
    // One hold exists either way: the one this call took, or the one an earlier
    // device emulation already had. The reset ends the emulation, so it goes.
    resetComplete = (await resetViewport(ctx.tabId, true)).complete;
    releaseDebugger(ctx.tabId);
    await restoreAfterCapture(ctx);
  }
  if (!resetComplete) throw new ActionFailure('INTERNAL', 'Chrome did not fully reset the tab after the sweep. Retry page_viewport with reset: true.');
  const names = results.map((r) => `${r.device} (${r.width} × ${r.height})`).join(', ');
  return completed(id,
    `Captured ${screenshots.length} screenshot(s), one per device: ${names}.${truncated ? ` ${truncated}` : ''} The tab is back to its real window.`,
    {
      payload: {
        viewport: { active: false, mode: 'sweep', devices: devices.map((d) => d.name) },
        sweep: results,
        screenshots,
      },
      nextAction: truncated ?? undefined,
    },
    await pageState(ctx.tabId));
}

export async function doViewport(id: string, ctx: ActionContext, params: Params): Promise<ActionResult> {
  const device = (params.device ?? null) as ViewportDevice | null;
  const devices = Array.isArray(params.sweep) ? (params.sweep as ViewportDevice[]) : null;
  const zoom = typeof params.zoom === 'number' ? params.zoom : null;
  const isReset = params.reset === true || (!device && !devices && zoom === null);
  // SEC-H5 parity with page_emulate: resetting what BrowserZap set works even if the tab navigated away.
  if (!isReset) await checkPage(ctx);

  if (devices) return doSweep(id, ctx, devices);

  if (isReset) {
    const { wasActive, held, complete } = await resetViewport(ctx.tabId, true);
    if (held) releaseDebugger(ctx.tabId);
    if (!complete) throw new ActionFailure('INTERNAL', 'Chrome did not fully reset the tab. Retry page_viewport with reset: true.');
    return completed(id,
      wasActive ? 'Back to the real window: device emulation and zoom are cleared for this tab.' : 'This tab was already showing its real window; zoom is 100 %.',
      { payload: { viewport: { active: false, mode: 'reset' } } },
      await pageState(ctx.tabId));
  }

  if (device) {
    const before = viewportFor(ctx.tabId);
    try {
      await ensureDebuggerAttached(ctx.tabId);
      await applyEmulation(ctx.tabId, device);
    } catch (err) {
      throw new ActionFailure('PERMISSION_REQUIRED',
        `Chrome refused BrowserZap's debugger, so ${device.name} could not be emulated.`,
        { nextAction: 'Ask the user to allow BrowserZap to control this tab, or to update the extension.' });
    }
    if (!before?.held) holdDebugger(ctx.tabId);
    markHeld(ctx.tabId);
    const sized = await waitForDeviceSize(ctx, device);
    const audit = await engine<AuditResult>(ctx.tabId, 'viewportAudit', {});
    const read = readbackOf(audit);
    return completed(id,
      `Viewing as ${device.name} (${device.width} × ${device.height}, ${device.scale}×): ${describeReadback(read)}.` +
        (sized ? '' : ' The page did not report the emulated size; the page may ignore viewport emulation.'),
      {
        evidence: { sizeUnverified: !sized },
        payload: {
          viewport: {
            active: true, mode: 'device', device: device.name,
            width: device.width, height: device.height, scale: device.scale, mobile: device.mobile,
          },
          readback: read,
        },
        nextAction: 'Use screenshot_capture to see the page at this size, or page_viewport { reset: true } when done. The emulation ends when the session ends or the person takes over.',
      },
      await pageState(ctx.tabId));
  }

  try {
    // The hold a device took is given back (or handed to the conditions that share it) inside applyZoom.
    await applyZoom(ctx.tabId, zoom as number);
  } catch (err) {
    throw new ActionFailure('INTERNAL', `Chrome did not change this tab's zoom: ${err instanceof Error ? err.message : String(err)}`);
  }
  const percent = Math.round((zoom as number) * 100);
  return completed(id, `Zoom ${percent} % for this tab only.`,
    { payload: { viewport: { active: true, mode: 'zoom', zoom } } }, await pageState(ctx.tabId));
}
