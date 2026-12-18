/**
 * WebSocket bridge that connects the Chrome extension to an external AI agent.
 *
 * The extension is always running (browser is always on). The agent comes and
 * goes. So we poll at a steady interval — fast enough that the agent never
 * waits, cheap enough that it doesn't matter when nothing is there.
 *
 * No exponential backoff. A failed connection to localhost is ~0 cost.
 * The user should never notice a delay when they start their agent.
 */

import {
  AGENT_ACTIONS, type AgentMessage, type ExtensionMessage, type PanelEventMessage, type PanelResponseMessage, type ProfileSummary,
} from '../types/protocol';
import type { NativeHello } from './native-messaging';

const VALID_AGENT_ACTIONS: ReadonlySet<string> = new Set(AGENT_ACTIONS);

// Read-only questions about this Chrome profile (B4, B6; 0.9.1). An older
// bridge never sends them, and an unknown type here is still ignored safely.
const VALID_PROFILE_ACTIONS: ReadonlySet<string> = new Set(['profile_info', 'profile_probe']);

const VALID_INBOUND_TYPES = new Set([
  'action', 'cancel', 'ping', 'session_start', 'session_end', 'session_update', 'profile_action',
]);

/** A TCP port the bridge can listen on: a whole number from 1 to 65535. */
export function isValidPort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535;
}

/** Messages that belong to one session carry its id (a string): the service worker looks sessions up by it. */
const SESSION_MESSAGE_TYPES = new Set(['action', 'cancel', 'session_start', 'session_end', 'session_update']);

export function isValidAgentMessage(msg: unknown): msg is AgentMessage {
  if (!msg || typeof msg !== 'object') return false;
  const m = msg as Record<string, unknown>;
  if (typeof m.type !== 'string' || !VALID_INBOUND_TYPES.has(m.type)) return false;
  if (SESSION_MESSAGE_TYPES.has(m.type) && (typeof m.session !== 'string' || !m.session)) return false;
  if (m.type === 'action') {
    if (typeof m.id !== 'string' || !m.id) return false;
    if (typeof m.action !== 'string' || !VALID_AGENT_ACTIONS.has(m.action)) return false;
  }
  if (m.type === 'cancel' && (typeof m.id !== 'string' || typeof m.session !== 'string')) return false;
  if (m.type === 'profile_action') {
    if (typeof m.id !== 'string' || !m.id) return false;
    if (typeof m.action !== 'string' || !VALID_PROFILE_ACTIONS.has(m.action)) return false;
  }
  return true;
}

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'conflict' | 'unauthorized' | 'mismatch';

export interface BridgeCallbacks {
  onMessage: (message: AgentMessage) => void | Promise<void>;
  /** Panel replies and run progress (protocol 3). */
  onPanel?: (message: PanelResponseMessage | PanelEventMessage) => void;
  onStatusChange: (status: ConnectionStatus, reason?: string) => void;
  /** The bridge paired this profile and handed over the install token. Persist it. */
  onPaired?: (token: string) => void;
  /** Did the native messaging host answer? false means `npx browserzap setup` is needed. */
  onNativeHost?: (available: boolean) => void;
  /** The native host handed over the install token and port. Persist both. */
  onNativeCredentials?: (token: string, port: number) => void;
  /** The connected profiles/builds changed (B-05). Additive: an older bridge never sends it. */
  onProfiles?: (profiles: ProfileSummary[]) => void;
}

export interface BridgeOptions {
  /**
   * Ask the native messaging host for credentials. Called while no token is
   * stored, and after a failed connect on a paired install so the helper can
   * start the bridge again (B-10). Resolves null when native messaging is
   * unavailable, which keeps the ADR-009 fallback intact.
   */
  nativeHello?: () => Promise<NativeHello | null>;
}

export interface BridgeIdentity {
  browser: 'chrome';
  instanceId: string;
  /** Per-install pairing token. The bridge closes any connection whose first
   *  frame is not an authenticated `hello`, so this must be present and correct. */
  token: string;
  /** What to call this Chrome profile when several are connected ("Work", "Personal"). */
  label?: string;
  /** Other names an agent may match for this profile (B1; additive, 0.9.1). */
  aliases?: string[];
}

/** What the bridge said about this profile when it accepted the connection (protocol 4). */
export interface ProfileInfo {
  id: string;
  label: string;
  /** How many profiles were connected at that moment, this one included. */
  connected: number;
}

// The bridge listens on loopback only. `localhost` would also resolve to ::1 on
// some Windows configurations, so the address is pinned.
const BRIDGE_HOST = '127.0.0.1';
// Must equal PROTOCOL_VERSION in bridge-server/constants.js.
const PROTOCOL_VERSION = 4;

const DEFAULT_PORT = 9334;

// Retry every 2 seconds. A failed WebSocket to localhost is essentially free.
// This means worst case the agent waits <2s after starting its server.
const POLL_INTERVAL = 2000;

// How often to re-ask the native host while still unpaired. An unregistered
// host fails in milliseconds; a registered one starts the bridge, so asking on
// every 2 s poll would spawn a process every 2 s. Bounded and cheap.
const NATIVE_RETRY_MS = 30_000;

// A paired install also asks the helper after a failed connect, so an extension
// reload or a bridge that died comes back without an agent (B-10). A little
// tighter than the unpaired retry: the person is waiting to use the panel.
const HELPER_RESTART_RETRY_MS = 10_000;

// A socket that is still CONNECTING after this long is abandoned. Chrome can
// hold a new WebSocket in CONNECTING while the previous one to the same
// address is still closing; without a bound, every poll saw "mid-handshake"
// and the extension stayed offline for good after a reconnect.
const CONNECT_TIMEOUT_MS = 5000;

// MV3 backgrounds (Chrome SW, Firefox event page) idle-stop after ~30s,
// which kills setInterval. We ride chrome.alarms as a backup.
//
// Firefox MV3 has a hard 1-minute minimum for alarm periods — a single
// 1-min alarm fires too late to prevent the very first idle-stop, which
// means the bg keeps flapping. The documented workaround is three alarms
// staggered 20s apart (see Mozilla Discourse #128327): together they
// produce an alarm event every 20s, well under Firefox's idle threshold,
// which resets the idle timer and keeps the bg alive between reconnects.
const POLL_ALARM_NAMES = ['obc-bridge-poll-0', 'obc-bridge-poll-1', 'obc-bridge-poll-2'];
const POLL_ALARM_PERIOD_MINUTES = 1;
const POLL_ALARM_STAGGER_MS = 20_000;
/**
 * Chrome (120+) accepts a 30 s alarm period, so one alarm does what the three staggered ones do (perf wave 1, A16):
 * one wake every 30 s, under the service worker's idle limit, instead of three timers and their extra wakes.
 * Firefox keeps the staggered three (its 1-minute minimum).
 */
const CHROME_POLL_ALARM_PERIOD_MINUTES = 0.5;
const isFirefox = typeof navigator !== 'undefined' && /\bFirefox\//.test(navigator.userAgent);

/** (Re)create the reconnect/keep-awake alarms; creating an alarm with an existing name replaces it. */
function schedulePollAlarms(): void {
  if (typeof chrome === 'undefined' || !chrome.alarms) return;
  if (!isFirefox) {
    chrome.alarms.create(POLL_ALARM_NAMES[0], { periodInMinutes: CHROME_POLL_ALARM_PERIOD_MINUTES });
    // Left over from a version that used three: one is enough now.
    for (const name of POLL_ALARM_NAMES.slice(1)) chrome.alarms.clear(name).catch(() => {});
    return;
  }
  chrome.alarms.create(POLL_ALARM_NAMES[0], { periodInMinutes: POLL_ALARM_PERIOD_MINUTES });
  setTimeout(() => {
    try { chrome.alarms.create(POLL_ALARM_NAMES[1], { periodInMinutes: POLL_ALARM_PERIOD_MINUTES }); } catch {}
  }, POLL_ALARM_STAGGER_MS);
  setTimeout(() => {
    try { chrome.alarms.create(POLL_ALARM_NAMES[2], { periodInMinutes: POLL_ALARM_PERIOD_MINUTES }); } catch {}
  }, POLL_ALARM_STAGGER_MS * 2);
}

// Bridge rejects us because another extension (different instanceId) owns
// this port. Retrying won't help — the user must change the port or stop
// the other browser.
const CLOSE_CODE_CONFLICT = 4002;

// Bridge rejected our pairing token. Retrying at 2s would just spam the bridge,
// so we stop and surface a pairing prompt instead.
const CLOSE_CODE_UNAUTHORIZED = 4003;

// Bridge and extension speak different protocol versions (one was updated
// without the other). Retrying cannot fix it.
const CLOSE_CODE_VERSION = 4005;

export class WebSocketBridge {
  private ws: WebSocket | null = null;
  private callbacks: BridgeCallbacks;
  private port: number;
  private identity: BridgeIdentity;
  /** Set when the bridge accepts the connection. */
  profileInfo: ProfileInfo | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private intentionalClose = false;
  /** When the current socket was created, to bound a stuck CONNECTING state. */
  private socketCreatedAt = 0;
  private _status: ConnectionStatus = 'disconnected';
  private conflictReason: string | null = null;
  private pendingRejectionReason: string | null = null;
  private messageQueue: Promise<void> = Promise.resolve();
  private nativeHello: (() => Promise<NativeHello | null>) | null;
  private lastNativeAttempt = 0;
  private nativeAttemptInFlight = false;
  /** One native re-fetch of the token after the bridge rejected a stored one. */
  private nativeRecoveryUsed = false;
  /** A paired install whose connect failed: ask the helper to start a bridge (B-10). */
  private helperRestartWanted = false;

  constructor(callbacks: BridgeCallbacks, identity: BridgeIdentity, port?: number, options: BridgeOptions = {}) {
    this.callbacks = callbacks;
    this.identity = identity;
    this.port = port ?? DEFAULT_PORT;
    this.nativeHello = options.nativeHello ?? null;

    // Register the alarm listener synchronously at construction so it survives
    // service-worker suspension. Each wake of the SW re-runs the module and
    // re-registers the listener in time to receive any already-queued alarms.
    if (typeof chrome !== 'undefined' && chrome.alarms?.onAlarm) {
      chrome.alarms.onAlarm.addListener((alarm) => {
        if (POLL_ALARM_NAMES.includes(alarm.name)) this.tryConnect();
      });
    }
  }

  get status(): ConnectionStatus {
    return this._status;
  }

  /** The port this bridge connects to (the side panel and Settings name it in their messages). */
  get bridgePort(): number {
    return this.port;
  }

  /** True once a non-empty pairing token has been applied. */
  get isPaired(): boolean {
    return this.identity.token.length > 0;
  }

  private setStatus(status: ConnectionStatus, reason?: string) {
    if (this._status === status && this.conflictReason === (reason ?? null)) return;
    this._status = status;
    this.conflictReason = reason ?? null;
    this.callbacks.onStatusChange(status, reason);
  }

  /** Start polling for the bridge. Call once on startup. */
  connect(): void {
    this.intentionalClose = false;
    this.tryConnect();
    this.startPolling();
  }

  disconnect(): void {
    this.intentionalClose = true;
    this.stopPolling();
    this.stopKeepalive();
    // Explicit disconnect clears the alarms too — caller is opting out of
    // auto-reconnect entirely (e.g. user pressed a "disconnect" button).
    if (typeof chrome !== 'undefined' && chrome.alarms) {
      for (const name of POLL_ALARM_NAMES) {
        chrome.alarms.clear(name).catch(() => {});
      }
    }
    this.dropSocket();
    this.setStatus('disconnected');
  }

  send(message: ExtensionMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
    }
  }

  /** Force a fresh connection attempt, e.g. after the user pastes a pairing token. */
  reconnect(): void {
    this.dropSocket();
    this.intentionalClose = false;
    this.setStatus('connecting');
    this.tryConnect();
    this.startPolling();
  }

  setPort(port: number): void {
    // A stored or pasted value that is not a port must not take the bridge off the one it has (SEC-M8).
    if (!isValidPort(port)) return;
    const changed = this.port !== port;
    this.port = port;
    if (changed) {
      // Port changed — clear any conflict state (user is telling us to try elsewhere)
      // and force a fresh connection attempt.
      this.intentionalClose = false;
      this.dropSocket();
      this.tryConnect();
      this.startPolling();
    }
  }

  /**
   * Close the current socket without letting its late close event touch the
   * replacement. Before this, reconnect() closed the old socket and its
   * asynchronous onclose then nulled out the *new* socket — pasting a pairing
   * token mid-attempt could leave the panel stuck on "token rejected".
   */
  private dropSocket(): void {
    const old = this.ws;
    this.ws = null;
    this.stopKeepalive();
    if (!old) return;
    old.onopen = null;
    old.onmessage = null;
    old.onerror = null;
    old.onclose = null;
    try {
      old.close();
    } catch {
      // Already closed.
    }
  }

  /** Update the extension's identity (used after async instance-id resolves). */
  setIdentity(identity: BridgeIdentity): void {
    this.identity = identity;
  }

  /**
   * Send the authenticated handshake. Must be the first frame on the socket.
   *
   * The token is deliberately never logged, never echoed into the side panel
   * status text, and never included in any error surfaced to the user.
   */
  private sendHello(): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({
      type: 'hello',
      role: 'extension',
      token: this.identity.token,
      // No token stored yet: ask the bridge to pair this profile. It only
      // agrees on a fresh install, or while a `--pair` window is open.
      pair: this.identity.token ? undefined : true,
      protocolVersion: PROTOCOL_VERSION,
      // Additive and optional: the bridge accepts a hello without it (an older
      // build) and says so in browser_status instead of refusing the
      // connection. The store updates the extension on its own schedule.
      extensionVersion: chrome.runtime.getManifest().version,
      // Which build this is: a store build and a developer build may both run in
      // one profile, and the panel must be able to say so (B-05).
      extensionId: chrome.runtime.id,
      browser: this.identity.browser,
      instanceId: this.identity.instanceId,
      label: this.identity.label || undefined,
      // The other names an agent may match (B1). Additive: an older bridge
      // ignores an unknown hello field, exactly as it ignores the ones above.
      aliases: this.identity.aliases?.length ? this.identity.aliases : undefined,
      // Every action this build accepts (perf wave 1, F7). An older build drops an action it does not know without
      // answering (isValidAgentMessage), so the bridge answers UNSUPPORTED for an action missing from this list
      // instead of letting the agent wait out its whole deadline. Additive: an older bridge ignores it.
      actions: AGENT_ACTIONS,
    }));
  }

  // ─── Internal ────────────────────────────────────────────────────────────

  private tryConnect(): void {
    // Already connected or mid-handshake — nothing to do, unless the handshake
    // has been stuck for longer than CONNECT_TIMEOUT_MS.
    if (this.ws?.readyState === WebSocket.OPEN) return;
    if (this.ws?.readyState === WebSocket.CONNECTING) {
      if (Date.now() - this.socketCreatedAt < CONNECT_TIMEOUT_MS) return;
      this.dropSocket();
    }

    // A fresh install has no token. Ask the native host once (then at most
    // every NATIVE_RETRY_MS) before falling back to polling + auto-pair. This
    // is the path that removes the pasted token and the first-run window.
    //
    // A paired install asks the helper too, but only after a connect failed:
    // the helper runs ensure-bridge, so an extension reload or a bridge that
    // died is brought back without an agent having to start one (B-10).
    const unpaired = !this.identity.token;
    const retryMs = unpaired ? NATIVE_RETRY_MS : HELPER_RESTART_RETRY_MS;
    if (this.nativeHello && (unpaired || this.helperRestartWanted) && !this.nativeAttemptInFlight
      && Date.now() - this.lastNativeAttempt >= retryMs) {
      void this.tryNativeCredentials();
      return;
    }

    this.openSocket();
  }

  /**
   * Ask for credentials over Chrome's native messaging channel, then connect
   * immediately — no 2 s poll wait. Any failure is silent: `openSocket()` still
   * runs and today's fallback (auto-pair on a fresh install) takes over.
   */
  private async tryNativeCredentials(): Promise<void> {
    this.nativeAttemptInFlight = true;
    this.lastNativeAttempt = Date.now();
    let credentials: NativeHello | null = null;
    try {
      credentials = await this.nativeHello?.() ?? null;
    } catch {
      credentials = null;
    } finally {
      this.nativeAttemptInFlight = false;
    }

    const repliesCorrectProtocol = credentials !== null && credentials.protocolVersion === PROTOCOL_VERSION;
    const usable = repliesCorrectProtocol && credentials !== null && credentials.token.length > 0;
    this.callbacks.onNativeHost?.(usable);

    if (usable && credentials && !this.identity.token) {
      this.identity = { ...this.identity, token: credentials.token };
      if (credentials.port > 0) this.port = credentials.port;
      this.callbacks.onNativeCredentials?.(credentials.token, this.port);
    }
    if (this.intentionalClose) return;
    this.openSocket();
  }

  private openSocket(): void {
    // The native attempt resolves asynchronously; the user may have pasted a
    // token or changed the port while it was in flight. Never replace a live
    // or opening socket.
    if (this.ws?.readyState === WebSocket.OPEN || this.ws?.readyState === WebSocket.CONNECTING) {
      return;
    }
    try {
      this.ws = new WebSocket(`ws://${BRIDGE_HOST}:${this.port}`);
      this.socketCreatedAt = Date.now();
    } catch {
      // Constructor can throw on invalid URL — shouldn't happen but be safe
      return;
    }

    this.ws.onopen = () => {
      // Authenticate first. The bridge rejects any connection that does not open
      // with a valid `hello`, so no other frame may be sent before this one.
      this.sendHello();
      this.setStatus('connecting');
      this.startKeepalive();
      // Stop polling while connected — we'll restart on close
      this.stopPolling();
    };

    this.ws.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data as string);
        // The bridge paired this profile and handed over the install token, so
        // the user never generates or pastes one.
        if (parsed?.type === 'event' && parsed?.event === 'paired' && typeof parsed.data?.token === 'string') {
          this.identity = { ...this.identity, token: parsed.data.token };
          this.callbacks.onPaired?.(parsed.data.token);
          return;
        }
        // Bridge accepted our handshake.
        if (parsed?.type === 'event' && parsed?.event === 'connected') {
          const p = parsed.data?.profile;
          this.profileInfo = p && typeof p.id === 'string'
            ? { id: p.id, label: String(p.label ?? ''), connected: Number(parsed.data?.profiles) || 1 }
            : null;
          // The list travels with the handshake as well, so a reconnect does not
          // wait for the next change to know about a second build (B-05).
          if (Array.isArray(parsed.data?.profilesList)) this.callbacks.onProfiles?.(parsed.data.profilesList as ProfileSummary[]);
          this.helperRestartWanted = false;
          this.setStatus('connected');
          return;
        }
        // The set of connected profiles/builds changed (additive, 0.8; B-05).
        if (parsed?.type === 'event' && parsed?.event === 'profiles' && Array.isArray(parsed.data?.profiles)) {
          this.callbacks.onProfiles?.(parsed.data.profiles as ProfileSummary[]);
          return;
        }
        // Bridge-originated event signalling we're being rejected. Stash the
        // reason — onclose will flip us to the 'conflict' state with it.
        if (parsed?.type === 'event' && parsed?.event === 'rejected') {
          this.pendingRejectionReason = typeof parsed.data?.reason === 'string' ? parsed.data.reason : null;
          return;
        }
        if ((parsed?.type === 'panel_response' && typeof parsed.id === 'string') ||
          (parsed?.type === 'panel_event' && parsed.event === 'run_update' && parsed.data && typeof parsed.data === 'object')) {
          this.callbacks.onPanel?.(parsed);
          return;
        }
        if (!isValidAgentMessage(parsed)) {
          console.warn('[OBCBridge] Rejected invalid message:', parsed?.type);
          return;
        }
        // Lifecycle messages are processed in order so createSession finishes
        // before that session's first action. Actions themselves run
        // concurrently — per-tab locks in the service worker serialise what
        // must be serialised, so one session's long wait never blocks another.
        const handle = () => {
          const pending = this.callbacks.onMessage(parsed);
          return parsed.type === 'action' ? undefined : pending;
        };
        this.messageQueue = this.messageQueue.then(handle, handle);
      } catch (err) {
        console.error('[OBCBridge] Failed to parse message:', err);
      }
    };

    this.ws.onclose = (event: CloseEvent) => {
      this.ws = null;
      this.stopKeepalive();
      if (this.intentionalClose) return;
      if (event.code === CLOSE_CODE_VERSION) {
        if (this.pollTimer) {
          clearInterval(this.pollTimer);
          this.pollTimer = null;
        }
        this.setStatus('mismatch', event.reason || 'Extension and bridge versions differ: update BrowserZap.');
        return;
      }
      if (event.code === CLOSE_CODE_UNAUTHORIZED) {
        // A stored token can be stale after the secret was rotated. The native
        // host reads the current secret from disk, so try that exactly once
        // before declaring the install unpaired.
        if (this.nativeHello && this.identity.token && !this.nativeRecoveryUsed) {
          this.nativeRecoveryUsed = true;
          this.pendingRejectionReason = null;
          this.identity = { ...this.identity, token: '' };
          this.lastNativeAttempt = 0;
          this.setStatus('connecting');
          this.tryConnect();
          return;
        }
        // Wrong or missing pairing token. This is not transient — stop the fast
        // reconnect loop and tell the user how to pair.
        if (this.pollTimer) {
          clearInterval(this.pollTimer);
          this.pollTimer = null;
        }
        this.pendingRejectionReason = null;
        // A short reason with no token in it, shown in the side panel: the one
        // action that fixes it is the setup command (A5).
        this.setStatus('unauthorized', this.identity.token
          ? 'Bridge rejected this profile\'s token: run browserzap setup.'
          : 'Pairing is closed on this install: run browserzap setup (or browserzap --bridge --pair to pair another profile), then reload the extension.');
        return;
      }
      if (event.code === CLOSE_CODE_CONFLICT) {
        // Another extension already owns the bridge. Don't spam reconnects at
        // 2s — but keep the 30s chrome.alarm going so we quietly take over
        // when the other browser closes.
        if (this.pollTimer) {
          clearInterval(this.pollTimer);
          this.pollTimer = null;
        }
        // Keep the staggered alarms running — we want to wake and re-check
        // whenever the other browser lets go. The fast 2s setInterval stays
        // off to avoid spamming rejections.
        schedulePollAlarms();
        // The panel shows the port by name: changing it is the one action that
        // fixes a port another install already owns (A5). The bridge's own
        // reason, when it sent one, follows in brackets.
        const detail = (this.pendingRejectionReason || event.reason || '').trim();
        this.pendingRejectionReason = null;
        this.setStatus('conflict', `Another install owns port ${this.port}: change the port in Settings.${detail ? ` (${detail})` : ''}`);
        return;
      }
      this.pendingRejectionReason = null;
      this.setStatus('disconnected');
      // Nothing may be listening (an extension reload, a bridge that stopped):
      // the next poll asks the helper to start it, then reconnects (B-10).
      this.helperRestartWanted = true;
      // Agent went away. Start polling again so we reconnect fast when it's back.
      this.startPolling();
    };

    this.ws.onerror = () => {
      // onclose fires after this — no need to do anything here
    };
  }

  private startPolling(): void {
    // Schedule three alarms staggered 20s apart. Each has the minimum
    // 1-minute period Firefox MV3 allows, but because they're offset they
    // collectively fire every 20s — frequent enough to reset Firefox's
    // idle timer and also serve as a reconnect poke after the bg dies.
    // Overwrites any existing alarms with the same names on re-invocation
    // (e.g. after the bg wakes from suspension).
    schedulePollAlarms();
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      this.tryConnect();
    }, POLL_INTERVAL);
  }

  private stopPolling(): void {
    // Only stop the setInterval here — leave the alarm running so the bg
    // can be woken back up if the process dies while we're "connected".
    // The alarm is torn down explicitly in disconnect().
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private startKeepalive(): void {
    this.stopKeepalive();
    this.keepaliveTimer = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'ping' }));
      }
    }, 20000);
  }

  private stopKeepalive(): void {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }
}
