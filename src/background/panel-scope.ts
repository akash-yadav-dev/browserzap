/**
 * The side panel belongs to one tab.
 *
 * Chrome shows a side panel for every tab unless told otherwise, so a panel
 * opened on one page would stay up, and act, after the person switched to
 * another. Here the panel is off everywhere by default and turned on per tab:
 * where the person clicks the toolbar icon, and on tabs an agent session works
 * in. The page path carries the tab id (`sidepanel.html?tab=<id>`), so the
 * panel acts on its own tab and never on "whichever tab is active".
 *
 * The toolbar badge follows the same rule: it is drawn on the tabs BrowserZap
 * controls ("ON", or the number of decisions waiting there) and nowhere else.
 */

const PANEL_PATH = 'sidepanel.html';
const BADGE_ON = { text: 'ON', color: '#3f5fe8' };
const BADGE_BYPASS = { text: 'ALL', color: '#d97706' };
const BADGE_WAITING = '#d9480f';

/** Turn the panel on for one tab. Never awaited before open(): that would lose the click's user gesture. */
export function enablePanelFor(tabId: number): void {
  chrome.sidePanel.setOptions({ tabId, path: `${PANEL_PATH}?tab=${tabId}`, enabled: true }).catch(() => {});
}

export function initPanelScope(): void {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
  chrome.sidePanel.setOptions({ enabled: false }).catch(() => {});
  chrome.action.onClicked.addListener((tab) => {
    if (tab.id === undefined) return;
    enablePanelFor(tab.id);
    chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
  });
}

let badged = new Set<number>();

/**
 * Draw the badge on each controlled tab. `tabs` maps a tab id to the number of
 * decisions (approvals, hand-offs) waiting for the person in that tab's session;
 * `bypass` names the tabs whose agent works in bypass mode.
 */
export function drawTabBadges(tabs: Map<number, number>, bypass: ReadonlySet<number>): void {
  for (const tabId of badged) {
    if (!tabs.has(tabId)) chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
  }
  for (const [tabId, waiting] of tabs) {
    const idle = bypass.has(tabId) ? BADGE_BYPASS : BADGE_ON;
    const text = waiting === 0 ? idle.text : waiting > 9 ? '9+' : String(waiting);
    chrome.action.setBadgeText({ tabId, text }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ tabId, color: waiting === 0 ? idle.color : BADGE_WAITING }).catch(() => {});
  }
  badged = new Set(tabs.keys());
}
