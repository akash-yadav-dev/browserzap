/**
 * Shared types for the BrowserZap tool contract (docs/TOOL_CONTRACT.md).
 *
 * The page engine, the service worker and the MCP server all speak these
 * shapes. The MCP server is plain JavaScript, so docs/TOOL_CONTRACT.md is the
 * canonical description; keep the two in step.
 */

/** Error taxonomy. Every failed tool result carries exactly one of these. */
export type ErrorCode =
  | 'INVALID_ARGUMENT'
  | 'NO_ACTIVE_TAB'
  | 'UNSUPPORTED_PAGE'
  | 'PERMISSION_REQUIRED'
  | 'TARGET_NOT_FOUND'
  | 'TARGET_AMBIGUOUS'
  | 'TARGET_NOT_INTERACTABLE'
  | 'STALE_SNAPSHOT'
  | 'UNSUPPORTED_CONTROL'
  | 'POLICY_BLOCKED'
  | 'USER_ACTION_REQUIRED'
  | 'USER_CONFIRMATION_REQUIRED'
  | 'POSTCONDITION_NOT_MET'
  | 'NAVIGATION_FAILED'
  | 'SITE_ERROR'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'TAB_BUSY'
  /** A JavaScript dialog (alert, confirm, prompt) is open and the page is paused until page_dialog answers it. */
  | 'DIALOG_OPEN'
  | 'BRIDGE_DISCONNECTED'
  | 'INTERNAL';

export type OutcomeState = 'completed' | 'needs_user' | 'ambiguous' | 'failed';

/** Ordered from least to most consequential. */
export type Risk = 'read_only' | 'reversible' | 'external_side_effect' | 'destructive' | 'financial';

export const CONFIRMATION_RISKS: ReadonlySet<Risk> = new Set(['external_side_effect', 'destructive', 'financial']);

const RISK_RANK: Record<Risk, number> = { read_only: 0, reversible: 0, external_side_effect: 1, destructive: 2, financial: 3 };

/** True when `a` commits the person to more than `b`: a payment over a delete, a delete over a send, those over the rest. */
export function outranks(a: Risk, b: Risk): boolean {
  return RISK_RANK[a] > RISK_RANK[b];
}

export interface Target {
  ref?: string;
  role?: string;
  name?: string;
  label?: string;
  text?: string;
  href?: string;
  within?: string;
}

/**
 * A request to wait for, by method and a fragment of its path. Query strings are
 * never matched or stored (they carry tokens and personal data).
 */
export interface RequestPattern {
  /** HTTP method, e.g. GET. Any method when omitted. */
  method?: string;
  /** A fragment of the request's path, case-insensitive. */
  pathContains: string;
}

export interface Expectation {
  urlContains?: string;
  text?: string;
  target?: Target;
  targetGone?: Target;
  /** Wait until no tracked request is in flight and the page has been quiet for SETTLE_QUIET_MS. */
  networkQuiet?: boolean;
  /** Wait until a matching request answers 2xx/3xx; a 4xx/5xx stops the wait. */
  requestDone?: RequestPattern;
  /** Wait until no visible spinner, progress bar or "Loading…" indicator remains. */
  indicatorGone?: boolean;
  /** Wait until this target is visible, enabled, uncovered and stable, not merely present. */
  actionable?: Target;
}

export interface Candidate {
  ref: string;
  role: string;
  name: string;
  context?: string;
  visible?: boolean;
  value?: string;
}

export interface ChallengeInfo {
  kind: 'captcha' | 'mfa';
  evidence: string;
}

/**
 * The site's own error page (`snapshot.siteError`): the status it states, when
 * it states one, and the heading or known phrase that matched.
 */
export interface SiteError {
  status: number | null;
  text: string;
}

export interface SnapshotElement {
  ref: string;
  role: string;
  name: string;
  nameSource?: string;
  context?: string;
  href?: string;
  sensitive?: boolean;
  offscreen?: boolean;
  [state: string]: unknown;
}

export interface EngineFailure {
  ok: false;
  code: ErrorCode;
  message: string;
  candidates?: Candidate[];
  target?: Partial<Candidate>;
  /** For a refused sensitive fill: what kind of field it is (never a value). */
  sensitive?: string;
  staleFingerprint?: string;
  staleContext?: string;
  /** The page's change counter when it failed: lets a target wait see that nothing is changing (A8 fail-fast). */
  mutations?: number;
}

/** The control a press at one point of the page acts on (`src/engine/under-point.ts`). */
export interface PressedControl {
  ref: string;
  role: string;
  name: string;
  context?: string;
  risk: Risk;
  /** The page marks it as something to drag, so a press on it that moves away is a drag, not a click. */
  draggable: boolean;
}

export interface ResolvedTarget {
  ok: true;
  ref: string;
  role: string;
  name: string;
  context?: string;
  docId: string;
  risk: Risk;
  /** A press at `point` lands on this control inside the target, and it commits the person to more than the target does. */
  presses?: PressedControl;
  sensitive: string | null;
  state: Record<string, unknown>;
  challenge: ChallengeInfo | null;
  mutations: number;
  url: string;
  /** True when document.visibilityState is "hidden" (background tab or minimised window). */
  hidden: boolean;
  point?: { x: number; y: number };
  pageRect?: { x: number; y: number; width: number; height: number };
  /** A link, a submit control or anything inside a form: a click on it can load a new document (perf wave 1, A4). */
  mayNavigate?: boolean;
  disclosureToken?: number;
  /** True when the resolved element itself is an <iframe> (e.g. Excel Online WacFrame surface). */
  isIframe?: boolean;
}
