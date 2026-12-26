/**
 * Canvas editors (Google Docs, Sheets, Slides, Figma): the settle that does not wait for an app that never looks
 * idle, and the sentence a result adds because the page cannot be read back.
 */

import { LIMITS } from '../types/limits';
import type { ActionContext } from './context';
import { BOOKKEEPING_TIMEOUT_MS, engine } from './engine-client';
import { keepRendering } from './input';
import { ensureDebuggerAttached } from './debugger';
import { settleBeforeAction } from './settle';
import { adaptiveWatchMs } from '../pointer/rules';

/**
 * Before a key or typed text: the usual settle, except in a canvas editor (Google Docs, Sheets, Slides, Figma). Such
 * an app keeps a connection open and saves while you type, so it never looks idle and every key would wait the full
 * SETTLE_MAX_MS (backlog E-11); typing there does not depend on the network.
 */
export async function settleUnlessCanvas(ctx: ActionContext): Promise<{
  settledMs: number;
  canvas: string | null;
  spreadsheet: boolean;
  iframe: boolean;
  watchMs: number;
}> {
  const asked = Date.now();
  const info = await engine<{ ok: true; canvas: { app: string; spreadsheet?: boolean; iframe?: boolean } | null }>(
    ctx.tabId, 'canvasInfo', {}, BOOKKEEPING_TIMEOUT_MS,
  ).catch(() => null);
  const canvas = info?.canvas?.app ?? null;
  const spreadsheet = info?.canvas?.spreadsheet === true;
  const iframe = info?.canvas?.iframe === true;
  // A canvas editor in a tab the person is not looking at: keep it drawing while the agent works there, so it keeps
  // up without bringing the tab to the front (E-20).
  if (canvas) {
    const tab = await chrome.tabs.get(ctx.tabId).catch(() => null);
    if (tab && !tab.active) {
      try {
        await ensureDebuggerAttached(ctx.tabId);
        await keepRendering(ctx.tabId);
      } catch { /* the action itself reports a debugger problem */ }
    }
  }
  // How long to watch afterwards: short on a fast page, longer when the page was slow to answer (never past the
  // normal watch). Only used in a canvas editor; elsewhere the DOM tells when the page has reacted.
  const watchMs = canvas ? adaptiveWatchMs(Date.now() - asked, LIMITS.CANVAS_WATCH_MS, LIMITS.DEFAULT_SETTLE_MS) : LIMITS.DEFAULT_SETTLE_MS;
  return { settledMs: canvas ? 0 : await settleBeforeAction(ctx), canvas, spreadsheet, iframe, watchMs };
}

/** The sentence a result adds when the page is a canvas editor: the DOM is not where its text lives. */
export function canvasCaveat(app: string): string {
  return ` ${app === 'a canvas editor' ? 'This editor' : app} draws its content on a canvas, so BrowserZap cannot read it back: check with screenshot_capture.`;
}
