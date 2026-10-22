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

// ─── Agent → Extension Actions ───────────────────────────────────────────────
// All actions carry a `session` field added by the bridge. Parameters are
// validated against the tool schemas by the MCP server before they get here and
// re-checked by the action layer; docs/TOOL_CONTRACT.md is the reference.

/** Every action the extension accepts. Must match the bridge allowlist. */
export const AGENT_ACTIONS = [
  'status', 'inspect', 'navigate', 'click', 'fill', 'select_option', 'wait_for',
  'screenshot', 'press_key', 'scroll', 'pause', 'resume',
  'new_tab', 'list_tabs', 'switch_tab',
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
  name: string;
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
  session?: string;
  name?: string;
}

// ─── Union Types ─────────────────────────────────────────────────────────────

export type AgentMessage = AgentAction | CancelMessage | PingMessage | SessionStartMessage | SessionEndMessage | SessionUpdateMessage;
export type ExtensionMessage = ActionResult | ExtensionEvent | PongMessage | SessionStartMessage | SessionEndMessage | HelloMessage;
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
}

/** A human handoff started by task_pause. */
export interface PauseState {
  id: string;
  message: string;
  docId: string | null;
  url: string;
  done: boolean;
  userMessage: string | null;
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
   * Set when the tab the agent was acting on closed, or another tab of the
   * group became the session tab without the agent asking. The next page
   * action fails once with NO_ACTIVE_TAB carrying this text, so the agent
   * never acts on a page it has not chosen (defect D-21).
   */
  tabNotice?: string | null;
}

/** Overall extension state broadcast to the side panel */
export interface ExtensionState {
  connected: boolean;
  sessions: AgentSession[];
  actionLog: ActionLogEntry[];
  /** Populated when the bridge rejected us because another browser is
   *  already connected. The side panel shows this with guidance to close
   *  the other browser. */
  conflictReason?: string | null;
  /** Populated when the bridge rejected our pairing token. */
  authorizationError?: string | null;
  /** Whether a pairing token has been configured at all. */
  paired: boolean;
  /** Populated when the bridge speaks a different protocol version. */
  versionError?: string | null;
}

export interface ActionLogEntry {
  timestamp: number;
  source: 'ai' | 'user' | 'system';
  session?: string;
  action: string;
  details?: string;
  status: 'pending' | 'success' | 'error';
}
