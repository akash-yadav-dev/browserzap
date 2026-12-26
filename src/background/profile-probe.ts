/**
 * The two read-only questions a bridge may ask one Chrome profile (B4, B6): what it has open, and whether a page is
 * signed in there. Neither enters a session, a tab group or the action log; nothing here reads a field value or page text.
 * Moved out of service-worker.ts (audit phase 6f); behaviour unchanged.
 */

import { PROBE_ACTIVITY_KEY, PROBE_OPT_OUT_KEY } from '../settings/probe-keys';
import type { ProfileActionMessage } from '../types/protocol';
import { isSafeUrl } from '../utils/url-utils';
import { createAgentTab } from './agent-tab-urls';
import { send } from './calls';

// ─── Profile context and probe (B4, B6; 0.9.1) ───────────────────────────────
//
// Two read-only questions a bridge may ask one specific extension, so an agent
// can tell two Chrome profiles apart without guessing: what this profile has
// open, and whether a page here is signed in. Neither enters a session, a tab
// group or the action log, and neither ever reads a field value or page text.

/** How many open tabs the profile scan looks at; a browser can have hundreds. */
const PROFILE_SCAN_TABS = 500;
/** A probe tab must be usable within this, read every PROBE_POLL_MS (never a fixed sleep). */
const PROBE_READY_MS = 10_000;
const PROBE_POLL_MS = 250;
/** A final URL on one of these paths is a sign-in page (B6). */
const PROBE_SIGN_IN_PATH = /login|signin|sign-in|auth|sso|accounts\./i;

/** A probe that could not be answered: `code` travels to the bridge (the panel shows nothing). */
class ProfileProbeFailure extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ProfileProbeFailure';
    this.code = code;
  }
}

/** The host of a tab, or null for anything that is not a web page. Never a path or a query. */
function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.hostname || null : null;
  } catch {
    return null;
  }
}

/**
 * B4: what this Chrome profile has open — hosts only, never a title and never a
 * full URL. Bounded to PROFILE_SCAN_TABS, so a browser with hundreds of tabs
 * answers in one pass.
 */
async function profileInfo(): Promise<Record<string, unknown>> {
  // Respect the person's "Keep this profile out of agent searches" opt-out here too (SEC H-4).
  const optOut = await chrome.storage.local.get(PROBE_OPT_OUT_KEY).catch(() => ({} as Record<string, unknown>));
  if (optOut[PROBE_OPT_OUT_KEY] === true) {
    throw new ProfileProbeFailure('POLICY_BLOCKED', 'The person keeps this profile out of agent searches (BrowserZap Settings in that profile).');
  }
  const tabs = await chrome.tabs.query({});
  const perHost = new Map<string, number>();
  for (const tab of tabs.slice(0, PROFILE_SCAN_TABS)) {
    const host = hostOf(tab.url);
    if (host) perHost.set(host, (perHost.get(host) ?? 0) + 1);
  }
  const topHosts = [...perHost.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([host, count]) => ({ host, count }));
  // The host in front of the person, in the window they are looking at.
  const [focused] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const windows = await chrome.windows.getAll({ populate: false });
  return {
    openTabCount: tabs.length,
    activeHost: hostOf(focused?.url),
    topHosts,
    incognitoWindows: windows.filter((win) => win.incognito).length,
  };
}

/** What a probe tab reports. Control names only: never a field value, never page text. */
interface ProbeSignals {
  /** The address the page ended on. */
  url: string;
  /** The name of an account/avatar control, or null. */
  account: string | null;
  /** The name of a "Sign in" / "Log in" / "Sign up" control, or null. */
  signIn: string | null;
  /** Names of the visible primary controls, at most 20. */
  controls: string[];
  /** With `find`: how many link, button, heading or list-item names equal it, and how many only contain it. */
  exact?: number;
  partial?: number;
}

/** A probe's `find`: 3–100 characters, compared ignoring case and spacing. */
function probeFind(raw: unknown): string | null {
  const text = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  return text.length >= 3 && text.length <= 100 ? text : null;
}


/** The person's last few probes in this profile, site only, so a search from another profile is never invisible. */
async function recordProbeActivity(site: string, outcome: string): Promise<void> {
  try {
    const stored = await chrome.storage.local.get(PROBE_ACTIVITY_KEY);
    const list = Array.isArray(stored[PROBE_ACTIVITY_KEY]) ? stored[PROBE_ACTIVITY_KEY] as unknown[] : [];
    await chrome.storage.local.set({ [PROBE_ACTIVITY_KEY]: [{ at: Date.now(), site, outcome }, ...list].slice(0, 20) });
  } catch { /* a record that cannot be written never fails the probe */ }
}

/**
 * Runs inside the probe tab's isolated world, so it must stay self-contained
 * (chrome.scripting serialises it). It reads the document's address and the
 * accessible names of its controls, and nothing else: an input's typed value is
 * never read, page text is never read, and nothing is clicked, typed or approved.
 */
function collectProbeSignals(find: string | null = null): ProbeSignals {
  const SELECTOR = 'button, a, [role="button"], [role="link"], [role="menuitem"], [role="tab"], input[type="button"], input[type="submit"]';
  const visible = (el: Element): boolean => {
    const rect = el.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
  };
  // The control's own name: its aria-label, its title, or the words on it. An
  // input contributes only its label attributes, so a value is never read.
  const nameOf = (el: Element): string => {
    const label = el.getAttribute('aria-label') ?? el.getAttribute('title') ?? '';
    const own = el.tagName === 'INPUT' ? '' : (el.textContent ?? '');
    return (label || own).replace(/\s+/g, ' ').trim().slice(0, 40);
  };
  let account: string | null = null;
  let signIn: string | null = null;
  const controls: string[] = [];
  for (const el of Array.from(document.querySelectorAll(SELECTOR)).slice(0, 400)) {
    if (!visible(el)) continue;
    const name = nameOf(el);
    if (!name) continue;
    if (controls.length < 20 && !controls.includes(name)) controls.push(name);
    if (!/account|profile|avatar|sign in|log in|sign up/i.test(`${name} ${el.getAttribute('role') ?? ''}`)) continue;
    if (/sign in|sign-in|signin|log in|log-in|login|sign up|signup|register|create account/i.test(name)) {
      if (!signIn) signIn = name;
    } else if (!account) {
      account = name;
    }
  }
  // find: names of links, buttons, headings and list/tree items only (a project, an account, a document), never body
  // text, and only counts leave the page — never a name.
  if (!find) return { url: location.href, account, signIn, controls };
  const wanted = find.toLowerCase();
  const NAMED = 'a, button, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="treeitem"], ' +
    '[role="option"], [role="listitem"], [role="row"], h1, h2, h3, h4, h5, h6, [role="heading"], li, option';
  let exact = 0;
  let partial = 0;
  for (const el of Array.from(document.querySelectorAll(NAMED)).slice(0, 3000)) {
    const label = el.getAttribute('aria-label') ?? '';
    // An item's own name: its label, or its text when short (a list item holding a whole card is not one name).
    const own = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    const name = (label || (own.length <= 200 ? own : '')).replace(/\s+/g, ' ').trim().toLowerCase();
    if (!name || !visible(el)) continue;
    if (name === wanted) exact++;
    else if (name.includes(wanted)) partial++;
  }
  return { url: location.href, account, signIn, controls, exact, partial };
}

/**
 * Whether a probe tab has ended up somewhere the session may not use. A tab that has not committed its first page yet
 * (no address, or about:blank) has not left anything; a non-http page (a Chrome error page) is not a site it may use.
 */
function probeLeftOrigins(url: string, allowed: string[]): boolean {
  if (!url || url === 'about:blank') return false;
  try {
    const parsed = new URL(url);
    return !((parsed.protocol === 'http:' || parsed.protocol === 'https:') && allowed.includes(parsed.origin));
  } catch {
    return true;
  }
}

/** What a probe knows about a page it must not read: its address, and no control at all. */
function addressOnlySignals(url: string): ProbeSignals {
  return { url, account: null, signIn: null, controls: [] };
}

/** B6's verdict from named signals only, so the agent can say why. */
function classifyProbe(signals: ProbeSignals): { verdict: 'signedIn' | 'signedOut' | 'unknown'; signals: string[] } {
  let signInPath = false;
  try {
    const parsed = new URL(signals.url);
    signInPath = PROBE_SIGN_IN_PATH.test(`${parsed.hostname}${parsed.pathname}`);
  } catch {
    signInPath = false;
  }
  const found: string[] = [];
  if (signInPath) found.push('the page ended on a sign-in path');
  // What kind of control decided it, never its text: an account control's name is often the person's name or email,
  // and this page belongs to another profile.
  if (signals.account) found.push('an account control');
  if (signals.signIn) found.push(`a sign-in control: ${/sign up|signup|register|create account/i.test(signals.signIn) ? 'Sign up' : 'Sign in'}`);
  found.push(`${signals.controls.length} visible control${signals.controls.length === 1 ? '' : 's'}`);
  if (signInPath || (signals.signIn && !signals.account)) return { verdict: 'signedOut', signals: found };
  if (signals.account) return { verdict: 'signedIn', signals: found };
  return { verdict: 'unknown', signals: found };
}

/**
 * B6: read one page in a single background tab and say whether this profile is
 * signed in there. The tab is never activated, never grouped, never clicked in;
 * it waits for the page with a bounded 250 ms poll (never a fixed sleep) and is
 * closed in a finally block whatever happens.
 */
async function profileProbe(rawUrl: unknown, rawAllowed?: unknown, rawFind?: unknown): Promise<Record<string, unknown>> {
  const url = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!isSafeUrl(url)) throw new ProfileProbeFailure('INVALID_ARGUMENT', 'A profile_probe needs an http(s) url.');
  const find = rawFind === undefined ? null : probeFind(rawFind);
  if (rawFind !== undefined && !find) throw new ProfileProbeFailure('INVALID_ARGUMENT', 'find must be 3 to 100 characters.');
  // The person can keep this profile out of every agent search (Settings → Permissions); an agent cannot change it.
  const optOut = await chrome.storage.local.get(PROBE_OPT_OUT_KEY).catch(() => ({} as Record<string, unknown>));
  if (optOut[PROBE_OPT_OUT_KEY] === true) {
    throw new ProfileProbeFailure('POLICY_BLOCKED', 'The person keeps this profile out of agent searches (BrowserZap Settings in that profile).');
  }
  // The session's origin limit holds here too: a probe opens the page in a profile the session is not bound to.
  const allowed = Array.isArray(rawAllowed) ? rawAllowed.filter((origin): origin is string => typeof origin === 'string') : null;
  if (allowed && !allowed.includes(new URL(url).origin)) {
    throw new ProfileProbeFailure('POLICY_BLOCKED', 'That site is outside the origins this session may use.');
  }
  const started = Date.now();
  const deadline = started + PROBE_READY_MS;
  let tabId: number | undefined;
  // A tab opened at an address by us is not a closed tab coming back (tabs.onCreated).
  try {
    const tab = await createAgentTab(url);
    tabId = tab.id;
    if (tabId === undefined) throw new ProfileProbeFailure('INTERNAL', 'Chrome did not open a tab.');
    let signals: ProbeSignals | null = null;
    let lastFailure: unknown = null;
    // A redirect can end on a site the session may not use. Nothing is injected there (SEC-H5): the verdict comes from
    // the address alone, which is the honest answer for the usual case, a redirect to a login host ("signed out").
    let leftOrigins = false;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, PROBE_POLL_MS));
      const current = await chrome.tabs.get(tabId).catch(() => null);
      if (!current) throw new ProfileProbeFailure('TAB_CLOSED', 'The tab closed before the page could be read.');
      const here = current.url || current.pendingUrl || '';
      if (allowed && probeLeftOrigins(here, allowed)) {
        signals = addressOnlySignals(here);
        leftOrigins = true;
        break;
      }
      // A heavy app (a dashboard that keeps loading) may never report "complete": after half the time, read the page
      // as it is. A page without the signals yet is "cannot tell", never a guess.
      if (current.status !== 'complete' && Date.now() < started + PROBE_READY_MS / 2) continue;
      let read: ProbeSignals | null = null;
      try {
        const [frame] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: collectProbeSignals, args: [find] });
        read = (frame?.result as ProbeSignals | undefined) ?? null;
        // The page may have moved between the check above and the script: what it read there is dropped.
        if (read && allowed && probeLeftOrigins(read.url, allowed)) {
          signals = addressOnlySignals(read.url);
          leftOrigins = true;
          break;
        }
      } catch (err) {
        // A document being replaced cannot be scripted yet: read the tab again.
        lastFailure = err;
      }
      if (read) signals = read;
      // Without find, the first reading answers. With find, an app renders its list late: keep reading until the
      // target is there or the time is up, and answer with the last reading.
      // An app that has drawn nothing yet (a dashboard behind its spinner) is read again rather than answered empty.
      const drawn = Boolean(signals && (signals.controls.length > 0 || signals.account || signals.signIn));
      if (signals && drawn && (!find || (signals.exact ?? 0) > 0)) break;
    }
    if (!signals) {
      throw new ProfileProbeFailure('TIMEOUT', lastFailure instanceof Error
        ? `The page could not be read within ${PROBE_READY_MS} ms (${lastFailure.message}).`
        : `The page did not finish loading within ${PROBE_READY_MS} ms.`);
    }
    const classified = classifyProbe(signals);
    if (leftOrigins) classified.signals.push('the page ended outside the origins this session may use, so it was not read');
    // Origin and path only: a redirect's query can carry an OAuth code or a token.
    let finalUrl = '';
    try { const u = new URL(signals.url); finalUrl = `${u.origin}${u.pathname}`; } catch { /* left empty */ }
    const found = !find ? undefined : (signals.exact ?? 0) > 0 ? 'exact' : (signals.partial ?? 0) > 0 ? 'partial' : 'none';
    await recordProbeActivity(new URL(url).host, find ? `searched (${found})` : classified.verdict);
    return {
      verdict: classified.verdict, finalUrl, signals: classified.signals, elapsedMs: Date.now() - started,
      ...(find ? { found, matches: { exact: signals.exact ?? 0, partial: signals.partial ?? 0 } } : {}),
    };
  } finally {
    if (tabId !== undefined) await chrome.tabs.remove(tabId).catch(() => {});
  }
}

/**
 * Answer one profile_action (B4, B6). Every path answers, so the bridge never
 * waits on a timeout: a failure is ok:false with a code and a short message.
 */
export async function handleProfileAction(message: ProfileActionMessage): Promise<void> {
  const fail = (code: string, text: string) => send({
    type: 'profile_reply', id: message.id, ok: false, error: { code, message: text },
  });
  try {
    if (message.action === 'profile_info') {
      send({ type: 'profile_reply', id: message.id, ok: true, data: await profileInfo() });
      return;
    }
    if (message.action === 'profile_probe') {
      const args = message.args ?? {};
      send({ type: 'profile_reply', id: message.id, ok: true, data: await profileProbe(args.url, args.allowedOrigins, args.find) });
      return;
    }
    fail('INVALID_ARGUMENT', `Unknown profile action: ${String(message.action)}`);
  } catch (err) {
    fail(err instanceof ProfileProbeFailure ? err.code : 'INTERNAL', err instanceof Error ? err.message : String(err));
  }
}
