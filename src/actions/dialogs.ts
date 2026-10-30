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

import { cdp, ensureDebuggerAttached } from './input';

const choosers = new Map<number, { multiple: boolean } | null>();

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (method !== 'Page.fileChooserOpened' || source.tabId === undefined || !choosers.has(source.tabId)) return;
  const p = params as { mode?: string } | undefined;
  choosers.set(source.tabId, { multiple: p?.mode === 'selectMultiple' });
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
  return opened;
}
