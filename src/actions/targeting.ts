/**
 * Finding the element a call is about: resolution with the safe refresh of a stale ref, how a target is described in
 * a result, how long a call waits for it, and the evidence a step that had to wait carries.
 */

import { CONFIRMATION_RISKS, type EngineFailure, type ResolvedTarget, type Target } from '../types/engine';
import { LIMITS } from '../types/limits';
import { type ActionContext, boundedTimeout, type Params } from './context';
import { fromEngine } from './results';
import { engine, untilTargetReady } from './engine-client';
import { waitCause } from './diagnosis';
import type { NetworkState } from './network';

/**
 * How long click / fill / select wait for their target to appear and become
 * usable (rendered, enabled, not under an overlay) when the call gives no
 * `timeoutMs`. Polled with backoff, so a ready target costs no wait at all.
 */
/** A wait of at least this long gets an explanation in the result (likelyCause, slowestRequest). */
const EXPLAIN_WAIT_MS = 1000;

/** Evidence for a step that had to wait for its target: how long, how long the page was unresponsive, and why. */
export function waitEvidence(waitedMs: number, busyMs: number, slowestSeen: NetworkState['slowest']): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (busyMs) out.pageBusyMs = busyMs;
  if (waitedMs < EXPLAIN_WAIT_MS) return out;
  out.likelyCause = waitCause(waitedMs, busyMs, slowestSeen);
  if (slowestSeen && out.likelyCause === 'server_slow') out.slowestRequest = slowestSeen;
  return out;
}

/** A missing named target may stop waiting early (A8) only when the caller set no bound of its own. */
export function mayFailFast(params: Params): boolean {
  return params.timeoutMs === undefined && !(params.target as Target | undefined)?.ref;
}

export function targetWait(params: Params): number {
  return params.timeoutMs === undefined ? LIMITS.DEFAULT_TARGET_WAIT_MS : boundedTimeout(params.timeoutMs, LIMITS.DEFAULT_TARGET_WAIT_MS);
}

// ─── Target resolution with safe stale refresh ──────────────────────────────

export async function resolveTarget(
  ctx: ActionContext,
  target: Target,
  purpose: string,
  waitMs = 0,
  failFast = false,
): Promise<{ resolved: ResolvedTarget; reResolved: boolean; waitedMs: number; busyMs: number; slowestSeen?: NetworkState['slowest'] }> {
  const { result: first, waitedMs, busyMs, slowestSeen } =
    await untilTargetReady<ResolvedTarget>(ctx, 'resolve', { target, purpose, scroll: true }, waitMs, { failFast });
  if (first.ok) return { resolved: first, reResolved: false, waitedMs, busyMs, slowestSeen };

  // A stale ref may be refreshed automatically only when the same role+name is
  // still unique in the same context AND the action is not consequential.
  if (first.code === 'STALE_SNAPSHOT' && first.staleFingerprint) {
    const [role, ...rest] = first.staleFingerprint.split('|');
    const retry = await engine<ResolvedTarget | EngineFailure>(ctx.tabId, 'resolve', {
      target: { role, name: rest.join('|'), within: first.staleContext || undefined },
      purpose,
      scroll: true,
    });
    if (retry.ok && !CONFIRMATION_RISKS.has(retry.risk)) return { resolved: retry, reResolved: true, waitedMs, busyMs, slowestSeen };
  }
  throw fromEngine(first);
}

export function describeResolved(r: { role: string; name: string; context?: string }): string {
  return `${r.role} "${r.name}"${r.context ? ` in "${r.context}"` : ''}`;
}

/** The target a wait was asked for, spelled the way the caller wrote it. */
export function describeWaitTarget(target: Target): string {
  const parts: string[] = [];
  if (target.role) parts.push(`role=${target.role}`);
  if (target.name) parts.push(`name="${target.name}"`);
  if (target.label) parts.push(`label="${target.label}"`);
  if (target.text) parts.push(`text="${target.text}"`);
  if (target.href) parts.push(`href="${target.href}"`);
  if (target.within) parts.push(`within="${target.within}"`);
  return parts.join(' ') || 'the target';
}

/**
 * What a call acted on, as role + accessible name + nearest container. Lets a
 * workflow recording replace a short-lived ref with a stable target. Names are
 * already part of every snapshot; field values never are.
 */
export function elementOf(r: { role: string; name: string; context?: string }): { role: string; name: string; context?: string } {
  return r.context ? { role: r.role, name: r.name, context: r.context } : { role: r.role, name: r.name };
}
