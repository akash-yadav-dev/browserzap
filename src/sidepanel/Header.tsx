/** Header (who we are, connection in one line), the settings sheet and the one connection notice. */

import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ExtensionState } from '../types/protocol';
import { copyText, panelRequest, sendToBackground } from './api';
import { IconSettings } from './icons';

export interface PlanInfo { plan: 'free' | 'pro'; status: string; licenseId: string | null; expiresAt: string | null; notice: string | null; reason: string | null }
export interface DeviceInfo { short: string; createdAt: string | null }

/** The built-in workflow runner (bridge-server/panel.js) is not an agent. */
export const PANEL_SESSION = 'panel';

/** The Chrome Web Store build's id, so the warning can name the build to turn off. */
const STORE_EXTENSION_ID = 'bbnmhaonicbmljhbahimpgfafbjoijpe';

/**
 * Two different extension ids connected at once are two copies of BrowserZap —
 * typically the store build and a developer build in the same profile (B-05).
 * Several profiles of the same build share one id and are not a duplicate.
 */
function duplicateBuilds(state: ExtensionState): { message: string; hint: string } | null {
  const builds = (state.connectedProfiles ?? []).filter((p) => p.extensionId);
  if (new Set(builds.map((p) => p.extensionId)).size < 2) return null;
  const which = (id: string) => id === chrome.runtime.id
    ? 'this build'
    : id === STORE_EXTENSION_ID ? 'the Chrome Web Store build' : 'another build';
  const list = builds.map((p) => `${which(p.extensionId!)}${p.extensionVersion ? ` ${p.extensionVersion}` : ''} (${p.label})`);
  return {
    message: `Two copies of BrowserZap are connected: ${list.join(', ')}.`,
    hint: 'They can both answer, so clicks and approvals may go to the wrong one. Turn one off in chrome://extensions and keep the other.',
  };
}

export interface Connection {
  /** Short word under the name; "offline" is also a test hook (harness.mjs). */
  label: string;
  ok: boolean;
  /** Something for the person to read or do; null when all is well. */
  notice: { message: string; hint: string; command: string; tone: 'muted' | 'warn' | 'bad'; pairing: boolean; fallback: boolean } | null;
}

export function connectionOf(state: ExtensionState | null, port: number, agents: number, here = agents): Connection {
  // No state yet: the service worker is waking up (Chrome stops it when idle). Not "offline".
  if (!state) return { label: 'Connecting…', ok: false, notice: null };
  const needsPairing = !state.paired || Boolean(state.authorizationError);
  if (needsPairing) {
    // The native host is the normal path: one setup command, no token.
    const hostMissing = state.nativeHost === false;
    return {
      label: state.paired ? 'token rejected' : 'not paired',
      ok: false,
      notice: {
        message: state.authorizationError ? 'The bridge rejected the saved pairing token' : 'Finish setup to connect your agent',
        hint: hostMissing ? '' : state.nativeHost === null ? 'Starting the BrowserZap helper…' : 'The bridge only accepts authenticated connections from this machine.',
        command: hostMissing ? 'npm install -g browserzap && browserzap setup' : '',
        tone: 'warn',
        pairing: true,
        fallback: hostMissing || Boolean(state.authorizationError),
      },
    };
  }
  if (state.versionError) {
    // "this bridge speaks protocol 2, the client sent 3": an older bridge still runs from before an update.
    const spoken = /bridge speaks protocol (\d+), the client sent (\d+)/.exec(state.versionError);
    const oldBridge = spoken && Number(spoken[1]) < Number(spoken[2]);
    return {
      label: 'update needed',
      ok: false,
      notice: {
        message: state.versionError,
        hint: oldBridge ? 'An older BrowserZap bridge is still running.' : 'Update both parts, reload the extension, then restart the bridge.',
        command: oldBridge ? 'browserzap restart-bridge' : 'npm install -g browserzap@latest && browserzap setup',
        tone: 'bad', pairing: false, fallback: false,
      },
    };
  }
  if (state.connected) {
    const profile = state.profile;
    const named = profile?.label && (profile.connected > 1 || !/^Profile \d+$/.test(profile.label)) ? ` · ${profile.label}` : '';
    const who = `${agents} agent${agents > 1 ? 's' : ''}`;
    const label = (agents > 0 ? (here > 0 ? `${who} working` : `${who} in another tab`) : 'Connected') + named;
    const duplicates = duplicateBuilds(state);
    if (duplicates) {
      return {
        label, ok: true,
        notice: { message: duplicates.message, hint: duplicates.hint, command: '', tone: 'warn', pairing: false, fallback: false },
      };
    }
    return { label, ok: true, notice: null };
  }
  if (state.conflictReason) {
    return {
      label: 'conflict', ok: false,
      notice: { message: state.conflictReason, hint: 'Close the other browser, or turn off its BrowserZap extension, to use this one.', command: '', tone: 'bad', pairing: false, fallback: false },
    };
  }
  if (state.nativeError === 'bridge_foreign') {
    // D-39: a bridge from another install (or a leftover) holds the port and rejects this one.
    return {
      label: 'offline', ok: false,
      notice: { message: 'Another BrowserZap bridge is using the port and will not pair with this install', hint: 'Restart it, then press Reconnect in Settings.', command: 'browserzap restart-bridge', tone: 'bad', pairing: false, fallback: false },
    };
  }
  return {
    label: 'offline', ok: false,
    notice: { message: port === 9334 ? 'Waiting for your agent' : `Waiting for your agent (bridge port ${port})`, hint: 'The bridge starts with your agent. Open Claude Code, Codex or Cursor; this panel connects by itself.', command: '', tone: 'muted', pairing: false, fallback: false },
  };
}

export function Header({ connection, plan, device, profileLabel, onPlanChanged }: {
  connection: Connection; plan: PlanInfo | null; device: DeviceInfo | null; profileLabel: string | null; onPlanChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const isPro = plan?.plan === 'pro';
  return (
    <>
      <header id="header" class="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-bg-1 px-3 py-2">
        <div class="flex min-w-0 items-center gap-2">
          <img src="logo.svg" width={20} height={20} alt="" class="size-5 shrink-0" />
          <div class="flex min-w-0 flex-col leading-tight">
            <span class="text-[13px] font-semibold tracking-[-0.01em]">BrowserZap</span>
            <span class="flex min-w-0 items-center gap-1.5 text-[11px] text-fg-2">
              <span class={`status-dot ${connection.ok ? 'connected bg-ok' : 'disconnected bg-fg-2'} inline-block size-1.5 shrink-0 rounded-full`} />
              <span id="status-badge" class={`truncate ${connection.ok ? 'text-ok' : ''}`}>{connection.label}</span>
            </span>
          </div>
        </div>
        <div class="flex shrink-0 items-center gap-1">
          {isPro && <span id="plan-badge" class="pill pill-ok">pro</span>}
          <button id="settings-btn" class="icon-btn" type="button" title="Settings" aria-label="Settings"
            aria-expanded={open ? 'true' : 'false'} aria-controls="settings-sheet" onClick={() => setOpen(!open)}>
            <IconSettings />
          </button>
        </div>
      </header>
      <Settings open={open} onClose={() => setOpen(false)} connection={connection} profileLabel={profileLabel}
        plan={plan} device={device} onPlanChanged={onPlanChanged} />
    </>
  );
}

const SITE = 'https://browserzap.com';

function Section({ title, children }: { title: string; children: ComponentChildren }) {
  return (
    <section class="flex flex-col gap-2 rounded-xl border border-line bg-bg-0 p-3">
      <h3 class="panel-title">{title}</h3>
      {children}
    </section>
  );
}

function Settings({ open, onClose, connection, profileLabel, plan, device, onPlanChanged }: {
  open: boolean; onClose: () => void; connection: Connection; profileLabel: string | null;
  plan: PlanInfo | null; device: DeviceInfo | null; onPlanChanged: () => void;
}) {
  const token = useRef<HTMLInputElement>(null);
  const licence = useRef<HTMLInputElement>(null);
  // Uncontrolled fields, read when a button is pressed: what is in the box is what is saved.
  const port = useRef<HTMLInputElement>(null);
  const profile = useRef<HTMLInputElement>(null);
  const [paired, setPaired] = useState(false);
  const [licenceError, setLicenceError] = useState('');
  const [nameNote, setNameNote] = useState('');
  const [historyDays, setHistoryDays] = useState(7);

  useEffect(() => {
    chrome.storage.local.get(['bridgePort', 'bridgeToken', 'bz_profile_label', 'bz_history_days']).then((s) => {
      if (typeof s.bridgePort === 'number' && port.current) port.current.value = String(s.bridgePort);
      // Indicate a token is configured without ever rendering its value.
      if (typeof s.bridgeToken === 'string' && s.bridgeToken) setPaired(true);
      if (typeof s.bz_profile_label === 'string' && profile.current) profile.current.value = s.bz_profile_label;
      const days = Number(s.bz_history_days);
      if (Number.isFinite(days) && days >= 0) setHistoryDays(days);
    }).catch(() => {});
  }, []);

  const isPro = plan?.plan === 'pro';
  const version = chrome.runtime.getManifest().version;

  const reconnect = async (p: number) => {
    await sendToBackground('disconnect');
    await sendToBackground('connect', { port: p });
  };

  const saveName = async () => {
    const value = profile.current?.value.trim() ?? '';
    await sendToBackground('set_profile_label', { label: value });
    setNameNote(value ? `Saved. Agents now see “${value}”.` : 'Name cleared. Agents see this profile by its number again.');
  };

  // Always in the DOM (hidden when closed): the E2E harness pairs through these fields.
  return (
    <section id="settings-sheet" class="flex max-h-[80vh] shrink-0 flex-col gap-2 overflow-y-auto border-b border-line bg-bg-1 px-3 py-3" hidden={!open} aria-label="Settings">
      <div class="flex items-center justify-between">
        <h2 class="m-0 text-[13px] font-semibold">Settings</h2>
        <button type="button" class="icon-btn" aria-label="Close settings" onClick={onClose}>✕</button>
      </div>

      <Section title="This browser">
        <p class="m-0 flex items-center gap-1.5 text-[12px]">
          <span class={`inline-block size-1.5 rounded-full ${connection.ok ? 'bg-ok' : 'bg-fg-2'}`} aria-hidden="true" />
          <span>{connection.ok ? 'Connected to your agent bridge' : connection.label}</span>
          <span class="text-fg-2">· BrowserZap {version}</span>
        </p>
        <div class="flex flex-col gap-1">
          <label for="profile-input" class="meta">Profile name</label>
          <div class="flex gap-1.5">
            <input ref={profile} type="text" id="profile-input" placeholder={profileLabel ?? 'e.g. Work'} maxLength={40} autocomplete="off"
              onKeyDown={(e) => { if (e.key === 'Enter') void saveName(); }} />
            <button id="save-profile-btn" class="btn" onClick={saveName}>Save</button>
          </div>
          <p class="hint" role="status">
            {nameNote || (profileLabel
              ? `Agents see this profile as “${profileLabel}”. A name tells them which account is which when BrowserZap runs in several Chrome profiles.`
              : 'A name tells your agent which account is which when BrowserZap runs in several Chrome profiles.')}
          </p>
        </div>
        <div class="flex flex-col gap-1">
          <label for="history-days" class="meta">Chat history</label>
          <select id="history-days" value={String(historyDays)} onChange={(e) => {
            const days = Number((e.target as HTMLSelectElement).value);
            setHistoryDays(days);
            void sendToBackground('set_history_days', { days });
          }}>
            <option value="7">Keep 7 days</option>
            <option value="30">Keep 30 days</option>
            <option value="0">Don't keep</option>
          </select>
          <p class="hint">Your conversation with the agent is kept on this computer, compressed, one file per tab. Never uploaded, and never a form value.</p>
        </div>
      </Section>

      <Section title="Plan">
        <p class="m-0 flex items-center gap-2 text-[12px]">
          <span class="pill pill-ok">{isPro ? 'Pro' : 'Early access'}</span>
          <span>{isPro ? `Licence active${plan?.expiresAt ? ` until ${new Date(plan.expiresAt).toLocaleDateString()}` : ''}.` : 'Every feature is free.'}</span>
        </p>
        {!isPro && <p class="hint">Safety controls stay free forever. A paid plan may add advanced workflow features later, announced first on browserzap.com.</p>}
        <a class="text-[12px] font-medium text-accent" href={`${SITE}/ideas`} target="_blank" rel="noopener noreferrer">Vote on what comes next →</a>
        <details>
          <summary class="cursor-pointer text-[11px] text-fg-2">Have a licence key?</summary>
          <div class="mt-2 flex flex-col gap-1.5">
            <p id="licence-status" class="hint">{[isPro ? (plan?.licenseId ?? '') : '', plan?.notice, plan?.reason, licenceError].filter(Boolean).join(' ') || 'Paste a licence to activate it on this computer.'}</p>
            <div class="flex gap-1.5">
              <input ref={licence} type="password" id="licence-input" placeholder="browserzap-lic-1…" autocomplete="off" spellcheck={false} />
              <button id="licence-save-btn" class="btn" onClick={async () => {
                const value = licence.current?.value.trim() ?? '';
                if (!value) return;
                const reply = await panelRequest('licence_activate', { token: value });
                // Never mirror the token back into the DOM once it has been handed over.
                if (licence.current) licence.current.value = '';
                setLicenceError(reply.ok ? '' : reply.error?.message ?? 'That licence was not accepted.');
                onPlanChanged();
              }}>Activate</button>
            </div>
            {isPro && <button id="licence-remove-btn" class="btn btn-ghost w-full" onClick={async () => { await panelRequest('licence_remove'); onPlanChanged(); }}>Remove licence</button>}
            <p class="hint">Device <code id="device-id">{device?.short ?? '…'}</code></p>
          </div>
        </details>
      </Section>

      <Section title="Help">
        <ul class="m-0 flex list-none flex-col gap-1 p-0 text-[12px]">
          <li><a class="text-accent" href={`${SITE}/docs`} target="_blank" rel="noopener noreferrer">Setup guide</a></li>
          <li><a class="text-accent" href={`${SITE}/docs/troubleshooting`} target="_blank" rel="noopener noreferrer">Troubleshooting</a></li>
          <li><a class="text-accent" href="mailto:hello@browserzap.com?subject=BrowserZap%20feedback">Send feedback</a></li>
        </ul>
        <p class="hint">Not connecting? Run <code>browserzap doctor</code> in a terminal.</p>
      </Section>

      <details class="rounded-xl border border-line bg-bg-0 p-3">
        <summary class="cursor-pointer text-[12px] font-medium text-fg-1">Advanced</summary>
        <div class="mt-2 flex flex-col gap-3">
          <div class="flex flex-col gap-1">
            <label for="token-input" class="meta">Pairing token</label>
            <div class="flex gap-1.5">
              <input ref={token} type="password" id="token-input" placeholder={paired ? 'paired — paste a new token to replace' : 'paste token'} autocomplete="off" spellcheck={false} />
              <button id="save-token-btn" class="btn" onClick={async () => {
                const value = token.current?.value.trim() ?? '';
                await sendToBackground('set_token', { token: value });
                if (token.current) token.current.value = '';
                setPaired(Boolean(value));
              }}>Save</button>
            </div>
            <p class="hint">Only needed when setup cannot run. Stored in this browser profile; never logged.</p>
          </div>
          <div class="flex flex-col gap-1">
            <label for="port-input" class="meta">Bridge port</label>
            <div class="flex gap-1.5">
              <input ref={port} type="number" id="port-input" min={1024} max={65535} defaultValue="9334" />
              <button id="save-port-btn" class="btn" onClick={async () => {
                const p = parseInt(port.current?.value ?? '', 10);
                if (p >= 1024 && p <= 65535) {
                  await chrome.storage.local.set({ bridgePort: p });
                  await reconnect(p);
                }
              }}>Save</button>
            </div>
          </div>
          <button id="reconnect-btn" class="btn w-full" onClick={() => reconnect(parseInt(port.current?.value ?? '9334', 10))}>Reconnect</button>
        </div>
      </details>
    </section>
  );
}

export function ConnectionNotice({ connection, detail }: { connection: Connection; detail: string }) {
  const [copied, setCopied] = useState(false);
  const n = connection.notice;
  if (!n) return null;
  const tone = n.tone === 'muted' ? 'notice-muted' : n.tone === 'bad' ? 'notice-bad' : '';
  return (
    <section id="connection-panel" class={`notice ${tone} shrink-0`}>
      <div id="connection-status" class="flex flex-col gap-1">
        <span id="status-message" class="font-medium">{n.message}</span>
        {n.hint && <span id="status-hint" class="hint">{n.hint}</span>}
        {n.command && (
          <div id="status-command" class="mt-1 flex items-center gap-1.5">
            <code class="min-w-0 flex-1 truncate py-1">{n.command}</code>
            <button class="btn" type="button" onClick={async () => { await copyText(n.command); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        )}
        {n.pairing && n.fallback && (
          <p id="pairing-fallback" class="hint m-0">If setup cannot run on this machine, run <code>browserzap --print-token</code> and paste it under Settings → Advanced.</p>
        )}
        {detail && detail !== n.message && <p id="conflict-banner" class="hint m-0">{detail}</p>}
      </div>
    </section>
  );
}
