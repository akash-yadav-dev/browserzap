/**
 * Close or ungroup several tabs, each with its own call.
 *
 * `chrome.tabs.remove([ids])` (and `ungroup`) stops at the first id that is no longer a tab and leaves the rest as they
 * were. A tab the person closed a moment earlier was enough to keep the agent's other tabs open after its task ended.
 */

export async function closeTabs(ids: readonly number[]): Promise<void> {
  await Promise.all(ids.map((id) => chrome.tabs.remove(id).catch(() => {})));
}

export async function ungroupTabs(ids: readonly number[]): Promise<void> {
  await Promise.all(ids.map((id) => chrome.tabs.ungroup(id).catch(() => {})));
}
