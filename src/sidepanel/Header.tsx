/** Header (who we are, connection in one line, the way to Settings) and the one connection notice. */

import { useState } from 'preact/hooks';
import type { ExtensionState } from '../types/protocol';
import { chooseTheme, useTheme } from '../theme/page';
import { copyText } from './api';
import { IconMoon, IconSettings, IconSun } from './icons';
import { Mark } from './mark';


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
        // The bridge's own reason, stored by the bridge's close handler
        // (websocket-bridge.ts), names the one action that fixes a refusal: a
        // rejected token says to run setup (A5).
        message: state.authorizationError || 'Finish setup to connect your agent',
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

/** One press to the other look. "Automatic" is in Settings, next to Light and Dark. */
function ThemeButton() {
  const { look } = useTheme();
  const other = look === 'dark' ? 'light' : 'dark';
  return (
    <button id="theme-btn" class="icon-btn" type="button" title={`Switch to the ${other} look`} aria-label={`Switch to the ${other} look`}
      onClick={() => chooseTheme(other)}>
      {look === 'dark' ? <IconSun /> : <IconMoon />}
    </button>
  );
}

export function Header({ connection, bypass }: { connection: Connection; bypass: boolean }) {
  return (
    <header id="header" class="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-bg-1 px-3 py-2">
      <div class="flex min-w-0 items-center gap-2">
        <Mark class="size-5 shrink-0" />
        <div class="flex min-w-0 flex-col leading-tight">
          <span class="text-[13px] font-semibold tracking-[-0.01em]">BrowserZap</span>
          <span class="flex min-w-0 items-center gap-1.5 text-[11px] text-fg-2">
            <span class={`status-dot ${connection.ok ? 'connected bg-ok' : 'disconnected bg-fg-2'} inline-block size-1.5 shrink-0 rounded-full`} />
            <span id="status-badge" class={`truncate ${connection.ok ? 'text-ok' : ''}`}>{connection.label}</span>
          </span>
        </div>
      </div>
      <div class="flex shrink-0 items-center gap-1">
        {/* The mode this tab's agent works in; Settings explains and changes it. */}
        <button id="mode-pill" type="button" class={`pill cursor-pointer ${bypass ? 'pill-warn' : 'pill-muted'}`}
          title={bypass ? 'Bypass mode: your agent acts without asking you, except for payments' : 'Default mode: your agent asks you before it submits, deletes or pays'}
          onClick={() => { void chrome.runtime.openOptionsPage(); }}>
          {bypass ? 'Bypass mode' : 'Default mode'}
        </button>
        <ThemeButton />
        {/* Settings live on their own page (settings.html, the options page): room for permissions and every field. */}
        <button id="settings-btn" class="icon-btn" type="button" title="Settings" aria-label="Open settings"
          onClick={() => { void chrome.runtime.openOptionsPage(); }}>
          <IconSettings />
        </button>
      </div>
    </header>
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
          <p id="pairing-fallback" class="hint m-0">If setup cannot run on this machine, run <code>browserzap --print-token</code> and paste it under Settings → Advanced (the gear above).</p>
        )}
        {detail && detail !== n.message && <p id="conflict-banner" class="hint m-0">{detail}</p>}
      </div>
    </section>
  );
}
