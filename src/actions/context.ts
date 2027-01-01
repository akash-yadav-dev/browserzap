/**
 * What the service worker gives the action layer for one call, and the small
 * page helpers every action uses.
 */

import type { PageState } from '../types/protocol';
import type { Risk } from '../types/engine';
import { LIMITS } from '../types/limits';
import type { PermissionCategory } from '../permissions/rules';

export interface ApprovalRequest {
  fingerprint: string;
  origin: string;
  summary: string;
  risk: Risk;
  /** The page and the control the person is asked about: two "Delete" buttons share a name, and an answer is for one. */
  docId?: string;
  url?: string;
  ref?: string;
  /** Permission category (Settings → Permissions); derived from `risk` when absent. */
  category?: PermissionCategory;
}

export type ApprovalDecision =
  /** `setting`: allowed by the person's permissions; `bypass`: allowed by bypass mode. */
  | { status: 'approved'; by?: 'person' | 'setting' | 'bypass' }
  | { status: 'pending'; approvalId: string }
  | { status: 'denied'; approvalId: string }
  /** The person's permissions block this kind of action. */
  | { status: 'blocked' };

export interface ActionContext {
  tabId: number;
  signal: AbortSignal;
  allowedOrigins: string[] | null;
  approve(request: ApprovalRequest, approvalId?: string): Promise<ApprovalDecision>;
  challengeCleared(docId: string): boolean;
  /** Whether this agent works in bypass mode right now, read live (it never passes Block, payments or card fields). */
  bypass?: { active: boolean };
  /** Per-phase times of this call in ms (perf wave 1, A1), filled by the handler; reported as `evidence.timings`. */
  timings?: Partial<Record<TimingPhase, number>>;
}

/** The phases an acting call reports (shared contract with the bridge's session log). Numbers only. */
/** `requests` is part of `observe`: how long a settled page was held for the action's own requests (F1). */
export type TimingPhase = 'settle' | 'resolve' | 'attach' | 'glide' | 'act' | 'observe' | 'requests' | 'follow' | 'navigationGuard' | 'panelWait' | 'conclude';

/** Add `ms` to one phase of this call. Never throws; a call without a collector ignores it. */
export function mark(ctx: Pick<ActionContext, 'timings'>, phase: TimingPhase, ms: number): void {
  if (!ctx.timings || !Number.isFinite(ms) || ms < 0) return;
  ctx.timings[phase] = Math.round((ctx.timings[phase] ?? 0) + ms);
}

/** Run `work` and add its duration to `phase`. */
export async function timed<T>(ctx: Pick<ActionContext, 'timings'>, phase: TimingPhase, work: Promise<T>): Promise<T> {
  const started = Date.now();
  try {
    return await work;
  } finally {
    mark(ctx, phase, Date.now() - started);
  }
}

export type Params = Record<string, unknown>;

/** A caller's timeoutMs, or the fallback when it is missing or invalid; never above LIMITS.MAX_WAIT_MS. */
export function boundedTimeout(value: unknown, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(n, LIMITS.MAX_WAIT_MS);
}

export function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

export function originAllowed(ctx: ActionContext, origin: string): boolean {
  return !ctx.allowedOrigins || ctx.allowedOrigins.includes(origin);
}

export function normName(name: string): string {
  return name.replace(/\s+/g, ' ').trim().toLowerCase();
}

export async function pageState(tabId: number): Promise<PageState | undefined> {
  try {
    const tab = await chrome.tabs.get(tabId);
    return { url: tab.url ?? '', title: tab.title ?? '', tabId };
  } catch {
    return undefined;
  }
}
