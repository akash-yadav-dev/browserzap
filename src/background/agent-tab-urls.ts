/**
 * Addresses an agent is opening a tab at right now. Such a tab is not a closed tab coming back, so it never takes
 * that tab's saved conversation (tabs.onCreated, reopenTranscript). Counted per address: two calls (or a call and a
 * profile probe) may open the same address at once, and the first to finish must not release the other's hold
 * (SEC-M11). The hold is pure and unit-tested in tests/agent-tab-urls.test.mjs; `createAgentTab` is the one place that
 * opens a tab with it.
 */

const open = new Map<string, number>();

/** Hold `url` as "being opened by us"; call the returned function once when the tab exists (or the open failed). */
export function holdAgentTabUrl(url: string): () => void {
  open.set(url, (open.get(url) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (open.get(url) ?? 1) - 1;
    if (left > 0) open.set(url, left);
    else open.delete(url);
  };
}

export function isAgentTabUrl(url: string | undefined): boolean {
  return url !== undefined && open.has(url);
}

/** Open a tab at an address we chose: it never counts as a closed tab coming back (agent-tab-urls.ts). */
export function createAgentTab(url: string): Promise<chrome.tabs.Tab> {
  const release = holdAgentTabUrl(url);
  return chrome.tabs.create({ url, active: false }).finally(release);
}
