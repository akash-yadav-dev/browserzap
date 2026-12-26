/**
 * Approvals for consequential actions (submit, delete, pay…): one-time,
 * bound to the element's role + name and the origin the user saw, valid
 * 5 minutes, single use, superseded by the session's next request.
 * Moved out of service-worker.ts (docs/AUDIT.md AU-30); behaviour unchanged.
 */

import type { ApprovalDecision, ApprovalRequest } from '../actions/browser-actions';
import type { ActionLogEntry, AgentSession, PendingApproval } from '../types/protocol';
import { LIMITS } from '../types/limits';
import { DESTRUCTIVE_RE } from '../engine/vocabulary';
import { blockedAsDelete, canAllowOnSite, categoryOf, describeCategory, type PermissionCategory } from '../permissions/rules';
import { bypassFor, resolvePermissionDecision } from '../permissions/bypass';
import { currentBypass } from './bypass';
import { allowOnSite, currentPermissions } from './permissions';

const APPROVAL_TTL_MS = 5 * 60_000;

/**
 * The first-call hold (perf wave 1, B7). When the person has this tab's side panel open, a NEW approval holds the
 * agent's call this long for their answer, so the common "person is watching" case needs one call instead of a
 * refusal and a repeat. Nothing else changes: only `decideApproval` (a trusted click on the card or the panel's
 * button, re-checked by the service worker) can approve, the agent's call is blocked for the whole hold, and a hold
 * that ends unanswered returns USER_CONFIRMATION_REQUIRED exactly as before. Well inside the production repeat hold
 * (LIMITS.APPROVAL_HOLD_MS, 20 s) that every acting call's bridge deadline already allows for (bridge-server/limits.js).
 */
export const FIRST_APPROVAL_HOLD_MS = 8_000;

export interface ApproverOptions {
  /**
   * Whether the person is looking at this tab's side panel right now (service worker: `panelTabs.has(tabId)`).
   * Asked once, when a new approval is created. Absent: no hold, the behaviour before perf wave 1.
   */
  watched?: () => boolean;
}

interface ApprovalRecord extends PendingApproval {
  sessionId: string;
  fingerprint: string;
  element?: string;
  category: PermissionCategory;
  waiters: Array<() => void>;
}

export function waitFor(list: Array<() => void>, ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
    list.push(done);
  });
}

/** The control with this name on this site, whichever one of its kind. */
const sameName = (record: ApprovalRecord, request: ApprovalRequest) =>
  record.fingerprint === request.fingerprint && record.origin === request.origin;

/**
 * The very question the person saw: the same sentence (it names the row or section), or the same element when words
 * around it changed meanwhile. An OK for "Delete" in one row is never an OK for "Delete" in another.
 */
const sameQuestion = (record: ApprovalRecord, request: ApprovalRequest) =>
  sameName(record, request) && (record.summary === request.summary || (record.element !== undefined && record.element === request.element));

/** An approval nobody has used this long after the person gave it: the agent has stopped waiting. */
const UNUSED_AFTER_MS = 4_000;

/** How often the first-approval hold checks that the side panel is still open. */
const PANEL_RECHECK_MS = 250;

/**
 * The first-approval hold: until the person decides (a waiter wakes), FIRST_APPROVAL_HOLD_MS passes, the call is
 * cancelled, or the side panel is no longer watched (re-checked every PANEL_RECHECK_MS). A bounded wait (ADR-007).
 */
function holdWhileWatched(list: Array<() => void>, watched: () => boolean, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      clearInterval(recheck);
      signal.removeEventListener('abort', done);
      const at = list.indexOf(done);
      if (at >= 0) list.splice(at, 1);
      resolve();
    };
    const timer = setTimeout(done, FIRST_APPROVAL_HOLD_MS);
    const recheck = setInterval(() => { if (!watched()) done(); }, PANEL_RECHECK_MS);
    signal.addEventListener('abort', done, { once: true });
    list.push(done);
  });
}

export function notify(id: string, title: string, message: string): void {
  try {
    chrome.notifications.create(id, { type: 'basic', iconUrl: 'icons/icon128.png', title, message });
  } catch {
    // Notifications are a convenience; the side panel is the source of truth.
  }
}

export function createApprovals({ addLog, broadcastState }: {
  addLog: (entry: Omit<ActionLogEntry, 'timestamp'>) => ActionLogEntry;
  /** `urgent`: send at once, without the panel broadcast gap (R2-02). */
  broadcastState: (urgent?: boolean) => void;
}) {
  const approvals = new Map<string, ApprovalRecord>();

  function approvalsFor(sessionId: string): PendingApproval[] {
    const now = Date.now();
    const out: PendingApproval[] = [];
    for (const [id, a] of approvals) {
      if (a.expiresAt < now) {
        approvals.delete(id);
        a.waiters.splice(0).forEach((wake) => wake());
        chrome.notifications.clear(`approval-${id}`).catch(() => {});
        continue;
      }
      if (a.sessionId === sessionId && a.status === 'pending') {
        out.push({
          id: a.id, summary: a.summary, risk: a.risk, origin: a.origin, status: a.status, expiresAt: a.expiresAt,
          category: a.category, canRemember: canAllowOnSite(a.category),
        });
      }
    }
    return out;
  }

  function makeApprover(session: AgentSession, signal: AbortSignal, options: ApproverOptions = {}) {
    return async (request: ApprovalRequest, approvalId?: string): Promise<ApprovalDecision> => {
      const live = (record: ApprovalRecord | undefined) => Boolean(record && record.sessionId === session.id && record.expiresAt > Date.now());
      const named = approvalId ? approvals.get(approvalId) : undefined;
      // An approval is bound to the exact element and site the user saw.
      if (named && live(named) && !sameName(named, request)) {
        approvals.delete(named.id);
        return { status: 'denied', approvalId: named.id };
      }
      // Without the id, or with one that ran out, the same question is still the same question: an agent that forgot the
      // id must neither lose an OK the person already gave nor make them give it twice. A no belongs to the call that
      // asked: when the person tells their agent to go on after all, they are asked again.
      const existing = named && live(named) && sameQuestion(named, request)
        ? named
        : [...approvals.values()].find((record) => live(record) && record.status !== 'denied' && sameQuestion(record, request));
      if (existing) {
        if (existing.status === 'pending') {
          await waitFor(existing.waiters, LIMITS.APPROVAL_HOLD_MS, signal);
        }
        if (existing.status === 'approved') {
          approvals.delete(existing.id); // single use
          addLog({ source: 'user', session: session.id, action: 'Approved', details: existing.summary, status: 'success' });
          return { status: 'approved', by: 'person' };
        }
        if (existing.status === 'denied') {
          approvals.delete(existing.id);
          return { status: 'denied', approvalId: existing.id };
        }
        return { status: 'pending', approvalId: existing.id };
      }

      // Block always wins (even over Bypass Mode and site allowances). Payments always ask (or stay blocked).
      // Active Bypass Mode skips non-payment prompts while preserving `risk` in evidence so workflow replay still
      // never auto-retries consequential steps.
      const category = categoryOf(request.risk, request.category);
      const [permissions, bypass] = await Promise.all([currentPermissions(), currentBypass()]);
      const verdict = resolvePermissionDecision(permissions, bypassFor(session.mode, bypass), category, request.origin);
      const alsoDelete = blockedAsDelete(permissions, category, request.fingerprint, DESTRUCTIVE_RE);
      if (verdict.choice === 'block' || alsoDelete) {
        addLog({ source: 'system', session: session.id, action: 'Blocked by your settings', details: `${request.summary} (${describeCategory(alsoDelete ? 'delete' : category)})`, status: 'error' });
        return { status: 'blocked' };
      }
      if (verdict.choice === 'allow') {
        addLog({
          source: 'system',
          session: session.id,
          action: verdict.by === 'bypass' ? 'Allowed by bypass mode' : 'Allowed by your settings',
          details: `${request.summary} (${describeCategory(category)})`,
          status: 'success',
        });
        return { status: 'approved', by: verdict.by };
      }

      // Cancelled while the permissions were read: the run's approvals are already dropped, so a record made now would
      // leave a card nobody can use. Before the supersede below, so a dead call never takes a live request's card away.
      // The caller throws CANCELLED (requireApproval, page_dialog).
      if (signal.aborted) return { status: 'pending', approvalId: crypto.randomUUID() };

      // A new request supersedes this session's older pending ones: the agent has
      // moved on, and a stale prompt left in the panel could be approved by
      // mistake in place of the one the user is reading about.
      for (const [oldId, old] of approvals) {
        if (old.sessionId === session.id && old.status === 'pending') {
          approvals.delete(oldId);
          old.waiters.splice(0).forEach((wake) => wake());
          chrome.notifications.clear(`approval-${oldId}`).catch(() => {});
        }
      }

      const id = crypto.randomUUID();
      approvals.set(id, {
        id,
        sessionId: session.id,
        fingerprint: request.fingerprint,
        origin: request.origin,
        summary: request.summary,
        risk: request.risk,
        element: request.element,
        category,
        status: 'pending',
        expiresAt: Date.now() + APPROVAL_TTL_MS,
        waiters: [],
      });
      notify(`approval-${id}`, `${session.name} wants to act`, `${request.summary} — approve on the page card or in the BrowserZap side panel.`);
      addLog({ source: 'ai', session: session.id, action: 'Needs approval', details: request.summary, status: 'pending' });
      // At once: the panel must not keep showing a card this request just superseded (R2-02).
      broadcastState(true);
      const created = approvals.get(id);
      if (created && options.watched?.()) {
        // The panel already shows the request (broadcastState above); wait for the person's answer there. A newer
        // request from this session supersedes this one and wakes the wait, which then returns `pending` as before.
        // Closing the panel ends the hold too (R1-16): the request is no longer in front of the person, and the page
        // card is drawn only once this call answers `pending`.
        await holdWhileWatched(created.waiters, () => options.watched?.() === true, signal);
        const decided = approvals.get(id);
        if (decided?.status === 'approved') {
          approvals.delete(id); // single use
          addLog({ source: 'user', session: session.id, action: 'Approved', details: decided.summary, status: 'success' });
          return { status: 'approved', by: 'person' };
        }
        if (decided?.status === 'denied') {
          approvals.delete(id);
          return { status: 'denied', approvalId: id };
        }
      }
      return { status: 'pending', approvalId: id };
    };
  }

  /**
   * `remember`: the person chose "Always allow on this site" — this kind of
   * action on this origin no longer asks (never for payments).
   */
  function decideApproval(sessionId: string, approvalId: string, approve: boolean, remember = false): void {
    const record = approvals.get(approvalId);
    if (!record || record.sessionId !== sessionId || record.status !== 'pending') return;
    // An approval lives five minutes. A card or panel row that stayed on screen longer is stale: pressing it decides
    // nothing, and "Always allow on this site" is never written from it.
    if (record.expiresAt <= Date.now()) {
      approvals.delete(approvalId);
      record.waiters.splice(0).forEach((wake) => wake());
      chrome.notifications.clear(`approval-${approvalId}`).catch(() => {});
      broadcastState(true);
      return;
    }
    record.status = approve ? 'approved' : 'denied';
    if (!approve) {
      addLog({ source: 'user', session: sessionId, action: 'Denied', details: record.summary, status: 'error' });
    } else if (remember && canAllowOnSite(record.category)) {
      void allowOnSite(record.origin, record.category);
      addLog({ source: 'user', session: sessionId, action: 'Always allowed on this site', details: `${describeCategory(record.category)} on ${record.origin}`, status: 'success' });
    }
    record.waiters.splice(0).forEach((wake) => wake());
    chrome.notifications.clear(`approval-${approvalId}`).catch(() => {});
    broadcastState(true);
    // Nobody picked the answer up: the agent ended its turn. Say so, or the person waits for a step that never comes.
    if (approve) {
      setTimeout(() => {
        if (approvals.get(approvalId)?.status !== 'approved') return;
        addLog({ source: 'system', session: sessionId, action: 'Approved, but your agent had stopped waiting', details: 'Tell it to continue. Your OK counts for five minutes.', status: 'pending' });
        notify(`approval-${approvalId}`, 'Approved. Tell your agent to continue', 'It had stopped waiting for your answer. Your OK counts for five minutes.');
      }, UNUSED_AFTER_MS);
    }
  }

  /**
   * Remove a session's pending approvals: the run that asked for them ended (a cancelled panel run), so no call can
   * use them, and a card left in the panel could only be pressed to no effect (R2-02). Waiters wake and see no record.
   */
  function dropPendingApprovals(sessionId: string): void {
    let dropped = false;
    for (const [id, a] of approvals) {
      if (a.sessionId !== sessionId || a.status !== 'pending') continue;
      approvals.delete(id);
      a.waiters.splice(0).forEach((wake) => wake());
      chrome.notifications.clear(`approval-${id}`).catch(() => {});
      dropped = true;
    }
    if (dropped) broadcastState(true);
  }

  return { approvals, approvalsFor, makeApprover, decideApproval, dropPendingApprovals };
}
