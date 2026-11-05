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
  /** Permission category (Settings → Permissions); derived from `risk` when absent. */
  category?: PermissionCategory;
}

export type ApprovalDecision =
  /** `setting`: allowed by the person's permissions, nobody was asked. */
  | { status: 'approved'; by?: 'person' | 'setting' }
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
