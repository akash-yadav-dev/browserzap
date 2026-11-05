/**
 * No file-picker dialog during an agent action (2026-10-29, owner's real-Chrome test).
 *
 * A click on a page's "Choose file" control opens the operating system's file
 * picker, which nothing can answer, and the session stalls. While an agent's
 * click or key press runs, file-chooser requests are intercepted
 * (Page.setInterceptFileChooserDialog): no dialog opens, and the result says
 * to use file_upload. Interception is switched off right after, so the
 * person's own clicks open the picker as usual.
 *
 * Downloads cannot be routed the same way: Page/Browser.setDownloadBehavior is
 * a browser-level command an extension may not send. When Chrome is set to ask
 * where to save each file, the MCP server says so instead (downloads.js).
 *
 * Best effort: if Chrome refuses interception, the action runs as before.
 */

import { cdp, ensureDebuggerAttached, trustedClickPoint } from './input';
import { poll } from './polling';

interface Chooser {
  multiple: boolean;
  /** The <input type="file"> the page asked to open, possibly created on the click and never in the DOM. */
  backendNodeId?: number;
}

const choosers = new Map<number, Chooser | null>();

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (method !== 'Page.fileChooserOpened' || source.tabId === undefined || !choosers.has(source.tabId)) return;
  const p = params as { mode?: string; backendNodeId?: number } | undefined;
  choosers.set(source.tabId, { multiple: p?.mode === 'selectMultiple', backendNodeId: p?.backendNodeId });
});

/** Before an agent click or key press: intercept the file picker. */
export async function guardDialogs(tabId: number): Promise<void> {
  try {
    await ensureDebuggerAttached(tabId);
    await cdp(tabId, 'Page.enable');
    choosers.set(tabId, null);
    await cdp(tabId, 'Page.setInterceptFileChooserDialog', { enabled: true });
  } catch {
    choosers.delete(tabId);
  }
}

/** After the action: stop intercepting, and say whether a file chooser was asked for. */
export async function releaseDialogs(tabId: number): Promise<{ multiple: boolean } | null> {
  if (!choosers.has(tabId)) return null;
  const opened = choosers.get(tabId) ?? null;
  choosers.delete(tabId);
  await cdp(tabId, 'Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
  return opened ? { multiple: opened.multiple } : null;
}

/**
 * file_upload through a button ("Add an image" on Medium): many sites keep no
 * file input in the page and create one when the button is clicked. With the
 * picker intercepted, click the button and give the file the person approved
 * to the input Chrome reports, so no dialog ever opens. Interception ends right
 * after. Returns false when no chooser was asked for within `waitMs`.
 */
export async function attachThroughChooser(
  tabId: number,
  point: { x: number; y: number },
  files: string[],
  waitMs = 5000,
): Promise<boolean> {
  await guardDialogs(tabId);
  if (!choosers.has(tabId)) return false;
  try {
    await trustedClickPoint(tabId, point);
    const outcome = await poll<Chooser>({ budgetMs: waitMs, intervalMs: 50 }, async () => {
      const chooser = choosers.get(tabId);
      return chooser?.backendNodeId ? { done: true, value: chooser } : { done: false };
    });
    if (!outcome.done || !outcome.value?.backendNodeId) return false;
    await cdp(tabId, 'DOM.setFileInputFiles', { files, backendNodeId: outcome.value.backendNodeId });
    return true;
  } finally {
    await releaseDialogs(tabId);
  }
}
