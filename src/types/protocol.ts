/**
 * Protocol types for communication between AI agents and Chrome extension.
 *
 * Message flow:
 *   Agent A ──┐
 *   Agent B ──┼──► Bridge Server ◄──► Chrome Extension
 *   Agent C ──┘
 *
 * Every message carries a `session` field so the extension can route
 * actions to the correct tab group and return results to the correct agent.
 */

import type { BypassState, SessionMode } from '../permissions/bypass';
import type { PermissionCategory } from '../permissions/rules';

// ─── Agent → Extension Actions ───────────────────────────────────────────────
// All actions carry a `session` field added by the bridge. Parameters are
// validated against the tool schemas by the MCP server before they get here and
// re-checked by the action layer; docs/TOOL_CONTRACT.md is the reference.

/** Every action the extension accepts. Must match the bridge allowlist. */
export const AGENT_ACTIONS = [
  'status', 'inspect', 'navigate', 'click', 'hover', 'fill', 'select_option', 'wait_for',
  'screenshot', 'press_key', 'scroll', 'pause', 'resume',
  'new_tab', 'list_tabs', 'switch_tab', 'close_tab', 'notify', 'upload',
  'console', 'network', 'say', 'viewport', 'measure', 'check',
  'style_apply', 'style_list', 'style_remove', 'drag', 'select_text',
  // 0.9.1: what a page does that the tool schemas could only describe before —
  // one request in detail, streams, a HAR export, the dialogs BrowserZap
  // answers, device/CSS emulation, the stylesheets in force, and web storage.
  // Additive: the protocol version stays 4.
  'request_detail', 'streams', 'har', 'dialogs', 'emulate', 'styles', 'storage',
  // perf wave 1 (A18): finish the task — release the session's tabs, keep the session. Additive: an older bridge or
  // MCP server never sends it.
  'finish_task',
  // Session mode (D-0.10-3): choose default or bypass mode before the task begins. Additive.
  'set_mode',
] as const;

export type AgentActionName = typeof AGENT_ACTIONS[number];

export interface AgentAction {
  type: 'action';
  action: AgentActionName;
  id: string;
  session: string;
  params?: Record<string, unknown>;
}

/** Abort an in-flight action (MCP notifications/cancelled). */
export interface CancelMessage {
  type: 'cancel';
  id: string;
  session: string;
}

// ─── Extension → Agent Responses ─────────────────────────────────────────────

/**
 * `data` carries the outcome: { state, summary, evidence, nextAction, ...payload }.
 * On failure `code` is one of the ErrorCode values in types/engine.ts.
 */
export interface ActionResult {
  type: 'result';
  id: string;
  session?: string;
  success: boolean;
  data?: Record<string, unknown>;
  error?: string;
  code?: string;
  pageState?: PageState;
}

// ─── Session Lifecycle ───────────────────────────────────────────────────────

export interface SessionStartMessage {
  type: 'session_start';
  session: string;
  name: string;
}

export interface SessionEndMessage {
  type: 'session_end';
  session: string;
}

export interface SessionUpdateMessage {
  type: 'session_update';
  session: string;
  /** A new name for the session; absent when only `listening` changes. */
  name?: string;
  /** The agent is waiting in feedback_wait for the person's next message (shown in the side panel). */
  listening?: boolean;
  /**
   * The tab the agent last read a message from: its replies show there, even when the person wrote from a tab no
   * session owned (bridge-server/mcp-server.js `updateChatTab`).
   */
  chatTabId?: number;
}

// ─── Extension → Agent Events ────────────────────────────────────────────────

export interface PageState {
  url: string;
  title: string;
  tabId: number;
}

export interface UserHandoffEvent {
  type: 'event';
  event: 'user_handoff';
  session: string;
  data: { message: string };
}

export interface UserDoneEvent {
  type: 'event';
  event: 'user_done';
  session: string;
  data: { message?: string };
}

export interface PageNavigatedEvent {
  type: 'event';
  event: 'page_navigated';
  session: string;
  data: PageState;
}

/**
 * Bridge → extension, sent immediately after a successful `hello`.
 * The extension only considers itself connected once this arrives.
 */
export interface ConnectionEvent {
  type: 'event';
  event: 'connected' | 'disconnected';
  data: {
    protocolVersion: number;
  };
}

export type ExtensionEvent =
  | UserHandoffEvent
  | UserDoneEvent
  | PageNavigatedEvent
  | ConnectionEvent;

// ─── Control Messages ────────────────────────────────────────────────────────

export interface PingMessage {
  type: 'ping';
}

export interface PongMessage {
  type: 'pong';
}

/**
 * First frame on every connection, in both directions.
 *
 * The bridge accepts nothing else until this has been verified against the
 * per-install pairing secret, so no other message may precede it.
 */
export interface HelloMessage {
  type: 'hello';
  role: 'extension' | 'agent';
  token: string;
  protocolVersion: number;
  browser?: 'chrome';
  instanceId?: string;
  /** Extension only: the name the person gave this Chrome profile (protocol 4). */
  label?: string;
  /** Extension only: other names an agent may match (B1; additive, 0.9.1). */
  aliases?: string[];
  /** Extension only: this build's Chrome extension id (B-05; additive, 0.8). */
  extensionId?: string;
  /**
   * Extension only: every action this build accepts (AGENT_ACTIONS; perf wave 1, additive). A build that sends no
   * list accepts exactly the 0.9.1 set; the bridge answers UNSUPPORTED for anything else instead of forwarding it.
   */
  actions?: readonly string[];
  session?: string;
  name?: string;
}

/**
 * Extension → bridge: the person renamed this Chrome profile, or gave it other
 * names an agent may match (protocol 4; `aliases` is additive, 0.9.1).
 */
export interface ProfileUpdateMessage {
  type: 'profile_update';
  label?: string;
  /** Up to 5 other names, 32 characters each (B1). An older bridge ignores them. */
  aliases?: string[];
}

/** The read-only questions a bridge may ask one specific extension (B4, B6; 0.9.1). */
export type ProfileActionName = 'profile_info' | 'profile_probe';

/**
 * Bridge → extension: describe this Chrome profile (open tabs, hosts), or look
 * at one page in a background tab and say whether it is signed in. Never an
 * action in the person's session: no tab group, no clicks, no values.
 */
export interface ProfileActionMessage {
  type: 'profile_action';
  id: string;
  action: ProfileActionName;
  args: Record<string, unknown>;
}

/** Extension → bridge: the answer to one profile_action. */
export interface ProfileReplyMessage {
  type: 'profile_reply';
  id: string;
  ok: boolean;
  data?: Record<string, unknown>;
  error?: { code: string; message: string };
}

// ─── Agent → bridge (protocol 4; profiles, answered by the bridge itself) ────
// These never reach an extension as an action: the bridge answers them on the
// `bridge_reply` channel, and only browser_profile_info / browser_profile_probe
// turn into a `profile_action` for one profile (0.9.1, B4/B6).

/** The questions an agent asks the bridge about the connected Chrome profiles. */
export type BridgeRequestName = 'profiles_list' | 'profile_select' | 'profile_info' | 'profile_probe';

export interface BridgeRequestMessage {
  type: BridgeRequestName;
  id: string;
  /** profile_select / profile_info: an id, a label, an alias, or a unique part of one. */
  profile?: string;
  /** profile_probe: the http(s) page to read, and optionally which profiles to read it in. */
  url?: string;
  profiles?: string[];
  /** profile_select: move a session that has already acted (ends it in the old profile). */
  rebind?: boolean;
}

/** Bridge → agent: the answer to one BridgeRequestMessage. */
export interface BridgeReplyMessage {
  type: 'bridge_reply';
  id: string;
  ok: boolean;
  data?: {
    profiles?: ProfileSummary[];
    selected?: string | null;
    known?: KnownProfileSummary[];
    profile?: { id: string; label: string };
    /** profile_info: open tabs, hosts and counts — never a title or a full URL. */
    info?: Record<string, unknown>;
    /** profile_probe: one entry per profile read, and the profiles that were not reached. */
    url?: string;
    host?: string;
    recommendation?: string;
    results?: Array<Record<string, unknown>>;
    notProbed?: Array<Record<string, unknown>>;
    current?: string;
    requested?: string;
    rebindRequired?: boolean;
  };
  error?: { code: string; message: string };
}

/**
 * One connected Chrome profile, as the bridge describes it to every extension
 * (B-05) and to an agent through `browser_list_profiles` (A2, A6, B1).
 */
export interface ProfileSummary {
  id: string;
  label: string;
  browser: string;
  connectedAt: string;
  selected?: boolean;
  /** What the build said in its hello; null for an older build. */
  extensionVersion: string | null;
  /** The Chrome extension id; null for an older build. */
  extensionId: string | null;
  /** Whether the profile is connected now (a profile the bridge remembers is listed as `known`, separately). */
  connected?: boolean;
  /** When this profile was last seen on the bridge: a reconnect refreshes it, a disconnect keeps the last value. */
  lastSeenAt?: string;
  /** Which build runs there: the store one or a developer build, from `extensionId`. */
  buildId?: 'store' | 'dev';
  /** Other names this profile answers to (B1, 0.9.1; additive, up to 5 of 32 characters). */
  aliases?: string[];
  /** `label` plus `aliases`: every name an agent may pass to `browser_select_profile`. */
  acceptedNames?: string[];
  /**
   * Whether this build answers the 0.9.1 per-profile reads (`browser_profile_info`,
   * `browser_profile_probe`): `extensionVersion >= 0.9.1`. A build that reported no version counts as
   * unsupported, because asking it would only time out.
   */
  supported?: boolean;
}

/** A profile the bridge remembers that is not connected now (A2): name only, never page data. */
export interface KnownProfileSummary {
  id: string;
  label: string;
  aliases: string[];
  lastSeenAt: string;
}

/** Bridge → extensions: the connected profiles changed (connect, disconnect, rename). */
export interface ProfilesEvent {
  type: 'event';
  event: 'profiles';
  data: { profiles: ProfileSummary[] };
}

// ─── Union Types ─────────────────────────────────────────────────────────────

export type AgentMessage = AgentAction | CancelMessage | PingMessage | SessionStartMessage | SessionEndMessage | SessionUpdateMessage | ProfileActionMessage;
export type ExtensionMessage = ActionResult | ExtensionEvent | PongMessage | SessionStartMessage | SessionEndMessage | HelloMessage | PanelRequestMessage | ProfileUpdateMessage | ProfileReplyMessage;

// ─── Side panel workflows (protocol 3, Phase 9) ──────────────────────────────

/** Side panel → bridge, relayed by the service worker. */
export interface PanelRequestMessage {
  type: 'panel_request';
  id: string;
  op: 'list' | 'get' | 'run' | 'continue' | 'cancel' | 'save' | 'delete';
  args?: Record<string, unknown>;
}

/** Bridge → extension: the answer to one panel_request. */
export interface PanelResponseMessage {
  type: 'panel_response';
  id: string;
  ok: boolean;
  data?: Record<string, unknown>;
  error?: { code: string; message: string };
}

/** A workflow run started from the side panel. Carries no parameter values. */
export interface PanelRun {
  runId: string;
  workflow: string;
  version: number;
  status: 'running' | 'awaiting_approval' | 'needs_user' | 'completed' | 'failed' | 'cancelled';
  startAt: number;
  totalSteps: number;
  stepIndex: number;
  steps: Array<{ index: number; tool: string; ok: boolean; code: string | null; summary: string }>;
  summary: string;
  code: string | null;
  nextAction: string | null;
  canContinueFrom: number | null;
  startedAt: string;
  finishedAt?: string;
  /** "Run for many": progress, and per set that did not complete where and why (never values). */
  batch?: {
    total: number;
    index: number;
    done: number;
    failed: number;
    attention: Array<{ label: string; code: string | null; step: number | null; tool: string | null; target: string | null; cause: string | null; screenshot: string | null }>;
    report: string | null;
    canRerun?: boolean;
  };
}

/** Bridge → extension: progress of the panel's workflow run. */
export interface PanelEventMessage {
  type: 'panel_event';
  event: 'run_update';
  data: PanelRun;
}

/** One step captured while the person demonstrates a task (teach by demonstration). */
export interface RecordedStep {
  tool: 'browser_navigate' | 'element_click' | 'field_fill' | 'select_option' | 'browser_press_key';
  args: Record<string, unknown>;
  /** Human-readable description for the review list. */
  label: string;
  /** Field the person typed into (text fields only): becomes a {{parameter}}. */
  param?: string;
  /** A sensitive field: never stored; the person types it on every run. */
  sensitive?: boolean;
  /** The target could not be made unique when recorded; replay may stop here. */
  ambiguous?: boolean;
  expectChange?: boolean;
  /** Engine-assigned id, so a later patch can find the step. */
  id?: string;
}

export interface RecordingState {
  draftId: string;
  tabId: number;
  startedAt: number;
  steps: RecordedStep[];
  /** Stopped and waiting for review / save. */
  stopped?: boolean;
}
export type AnyMessage = AgentMessage | ExtensionMessage;

// ─── Internal Extension Messages (between background/sidepanel/content) ──────

export interface InternalMessage {
  source: 'background' | 'sidepanel' | 'content';
  type: string;
  data?: unknown;
}

// ─── Session State ───────────────────────────────────────────────────────────

export type ControlMode = 'ai' | 'user' | 'collaborative';

/** A consequential action waiting for the user's decision in the side panel. */
export interface PendingApproval {
  id: string;
  summary: string;
  risk: string;
  origin: string;
  status: 'pending' | 'approved' | 'denied';
  expiresAt: number;
  /** Permission category (src/permissions/rules.ts). */
  category?: PermissionCategory;
  /** Whether "Always allow on this site" may be offered (never for payments). */
  canRemember?: boolean;
}

/** A human handoff: started by task_pause, or by a refused sensitive fill. */
export interface PauseState {
  id: string;
  /** `pause` is the agent's own request; `sensitive` is a field only the person may type into. */
  kind: 'pause' | 'sensitive';
  /** Shown in the side panel and in the notification. */
  message: string;
  /** Shown on the page ("Your turn" card). */
  prompt: string;
  docId: string | null;
  url: string;
  /** The page moved (a submit, a link) while the hand-off was open (K-9). */
  moved?: boolean;
  done: boolean;
  userMessage: string | null;
  /** The field the person is asked to fill: a kind and a name, never a value. */
  field: { ref?: string; role?: string; name?: string } | null;
}

/** Per-session state tracked by the extension */
export interface AgentSession {
  id: string;
  name: string;
  tabGroupId: number | null;
  activeTabId: number | null;
  controlMode: ControlMode;
  /** Shown in the side panel while a pause is open. */
  pendingUserAction: string | null;
  pause: PauseState | null;
  approvals: PendingApproval[];
  /** Tab IDs owned by this session — fallback isolation when tab groups are unavailable */
  ownedTabIds: Set<number>;
  /**
   * The session's main tab: the first one it got. Every later tab is a helper,
   * closed by the agent (close_tab), by a trim, or when the session ends (D-38).
   */
  mainTabId: number | null;
  /** When the agent last acted in each of its tabs: trims close the least recently used helpers first. */
  tabLastUsed: Record<number, number>;
  /**
   * Set when the tab the agent was acting on closed, or another tab of the
   * group became the session tab without the agent asking. The next page
   * action fails once with NO_ACTIVE_TAB carrying this text, so the agent
   * never acts on a page it has not chosen (defect D-21).
   */
  tabNotice?: string | null;
  /** The session's tabs, as sent to the side panel (ownedTabIds does not survive messaging). */
  tabIds?: number[];
  /**
   * Extra tab groups ("workspaces") this session works in besides its own: one per
   * tab the person joined to it by opening the side panel there. Each is labelled
   * "<session> · <site>", and its tabs are the person's (kept when the session ends).
   */
  workspaceGroups?: number[];
  /** True while the agent waits in feedback_wait for the person's next message. */
  listening?: boolean;
  /** The tab the person last wrote to this agent from: its replies (chat_reply) are shown there. */
  chatTabId?: number | null;
  /** The mode this task started in (browser_set_mode); absent: it follows the person's switch. */
  mode?: SessionMode;
  /** The task has begun: its agent can no longer change the mode. */
  modeLocked?: boolean;
  /** The person kept default mode when this agent asked: it is not asked again. */
  modeRefused?: boolean;
}

/** Overall extension state broadcast to the side panel */
export interface ExtensionState {
  connected: boolean;
  sessions: AgentSession[];
  actionLog: ActionLogEntry[];
  /**
   * What an agent is doing right now, for the one-line status under the chat. Set
   * when an action arrives and cleared when it answers; null when nothing runs.
   */
  activity?: { sessionId: string; text: string; since: number } | null;
  /** Populated when the bridge rejected us because another browser is
   *  already connected. The side panel shows this with guidance to close
   *  the other browser. */
  conflictReason?: string | null;
  /** Populated when the bridge rejected our pairing token. */
  authorizationError?: string | null;
  /** Whether a pairing token has been configured at all. */
  paired: boolean;
  /** The port the bridge connection uses (9334 unless the person changed it), so the panel names the real one. */
  bridgePort?: number;
  /** Whether Chrome could start the native messaging host. null until first tried; false means setup is needed. */
  nativeHost?: boolean | null;
  /** The helper's last error: "bridge_foreign" when another install's bridge holds the port. */
  nativeError?: string | null;
  /** Populated when the bridge speaks a different protocol version. */
  versionError?: string | null;
  /** The side panel's current or last workflow run. */
  workflowRun?: PanelRun | null;
  /** Teach-by-demonstration recording in progress, if any. */
  recording?: RecordingState | null;
  /** This Chrome profile's name, and how many profiles the bridge had when it accepted us (protocol 4). */
  profile?: { label: string; connected: number } | null;
  /** Every connected profile/build as the bridge last reported them; the panel warns on two builds (B-05). */
  connectedProfiles?: ProfileSummary[];
  /** Tabs the person shared with their agent from the side panel (src/background/tab-ownership.ts, sharedTabs). */
  sharedTabs?: number[];
  /** Comment mode: the tab it is on, and the batch waiting to be sent (docs/COMMENT_MODE.md). */
  comments?: CommentState;
  /** Tabs showing an emulated device or a zoom (0.9): the panel shows "Viewing as … · Reset". */
  viewports?: Array<{ tabId: number; label: string }>;
  /** The person's own bypass switch (chrome.storage.session, off again when Chrome closes). A session may have its own `mode`. */
  bypass?: BypassState;
}

/** One comment the person made on an element in Comment mode. Never contains a form value. */
export interface CommentItem {
  cid: string;
  /** The number pinned on the page. */
  n: number;
  tabId: number;
  text: string;
  info: {
    role?: string; name?: string | null; target?: Record<string, unknown>; targetUnique?: boolean; tag?: string;
    id?: string | null; testId?: string | null; classes?: string[]; domPath?: string; text?: string; sensitive?: boolean;
    rect?: { x: number; y: number; width: number; height: number };
  };
  page: { url: string; title?: string; viewport?: { width: number; height: number }; devicePixelRatio?: number };
  /** Read in the page's main world on development builds; null when the page exposes none. */
  component: Record<string, unknown> | null;
  /** PNG of the element (base64), sensitive fields covered; null when it could not be taken. */
  screenshot: string | null;
  /** Images the person added in the side panel. */
  attachments: Array<{ mimeType: string; data: string }>;
  createdAt: number;
}

export interface CommentState {
  activeTabId: number | null;
  comments: CommentItem[];
}

export interface ActionLogEntry {
  timestamp: number;
  source: 'ai' | 'user' | 'system';
  session?: string;
  /** The tab it happened in; a panel shows only entries from its own tab group (workspace). */
  tabId?: number;
  action: string;
  details?: string;
  status: 'pending' | 'success' | 'error';
}
