/**
 * Page and policy checks every acting call starts from: the tab is an http(s) page inside the allowed origins
 * (`checkPage`), a verification page is not automated (`gateChallenge`), and a consequential action waits for the
 * person's decision (`requireApproval`).
 */

import type { ResolvedTarget } from '../types/engine';
import { type ActionContext, type ApprovalRequest, originAllowed, originOf } from './context';
import { ActionFailure } from './results';
import { engine } from './engine-client';
import { canAllowOnSite, categoryOf } from '../permissions/rules';

// ─── Page and policy checks ──────────────────────────────────────────────────

export async function checkPage(ctx: ActionContext): Promise<{ url: string; origin: string; title: string }> {
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(ctx.tabId);
  } catch {
    throw new ActionFailure('NO_ACTIVE_TAB', 'The session tab no longer exists.');
  }
  const url = tab.url ?? '';
  if (!/^https?:/i.test(url)) {
    throw new ActionFailure(
      'UNSUPPORTED_PAGE',
      url === 'about:blank' || !url
        ? 'This tab has no web page yet.'
        : `BrowserZap only acts on http(s) pages; this tab shows ${url.split(':')[0]}:.`,
      { nextAction: 'Call browser_navigate with an http(s) URL.' },
    );
  }
  const origin = originOf(url);
  if (!originAllowed(ctx, origin)) {
    throw new ActionFailure('POLICY_BLOCKED', `${origin} is outside the allowed origins for this session.`);
  }
  return { url, origin, title: tab.title ?? '' };
}

/**
 * Whether a verification page stops the agent here. A CAPTCHA always does, until the person has cleared it. A page that
 * asks for a one-time code does not in bypass mode, where the agent types the code it was given (D-0.10-5).
 */
export function challengeStops(ctx: ActionContext, challenge: { kind: string } | null | undefined, docId: string): boolean {
  if (!challenge || ctx.challengeCleared(docId)) return false;
  return !(challenge.kind === 'mfa' && ctx.bypass?.active);
}

export function gateChallenge(ctx: ActionContext, resolved: { challenge: ResolvedTarget['challenge']; docId: string }): void {
  if (resolved.challenge && challengeStops(ctx, resolved.challenge, resolved.docId)) {
    throw new ActionFailure(
      'USER_ACTION_REQUIRED',
      `This looks like a verification page (${resolved.challenge.evidence}). ${resolved.challenge.kind === 'mfa' ? 'The code is for the user to enter; an agent types it only in bypass mode.' : 'BrowserZap does not solve CAPTCHAs.'}`,
      {
        evidence: { challenge: resolved.challenge },
        nextAction: 'Call task_pause with a message asking the user to complete verification, then task_resume.',
      },
    );
  }
}

export async function requireApproval(
  ctx: ActionContext,
  request: ApprovalRequest,
  approvalId: string | undefined,
  ringRef: string | undefined,
): Promise<void> {
  // Mark the element the person is being asked about. Fire and forget: the
  // wait itself must not be delayed. While the request stays pending the ring
  // stays up — the service worker clears it when the person decides, and the
  // engine clears it after two minutes on its own.
  if (ringRef) engine(ctx.tabId, 'indicator', { phase: 'ring', ref: ringRef }, 1500).catch(() => {});
  const decision = await ctx.approve({ ...request, ref: ringRef }, approvalId);
  // Cancelled while it waited: nothing is pressed, even when the answer was yes, and no card or ring is left behind.
  if (ctx.signal?.aborted) {
    if (ringRef) engine(ctx.tabId, 'indicator', { phase: 'ringHide' }, 1500).catch(() => {});
    // Only this call's own card: a newer request may already have drawn its own.
    if ('approvalId' in decision) engine(ctx.tabId, 'approval', { phase: 'hide', approvalId: decision.approvalId }, 1500).catch(() => {});
    throw new ActionFailure('CANCELLED', 'The call was cancelled while it waited for approval; nothing was done.');
  }
  if (decision.status === 'blocked') {
    if (ringRef) engine(ctx.tabId, 'indicator', { phase: 'ringHide' }, 1500).catch(() => {});
    throw new ActionFailure('POLICY_BLOCKED', `${request.summary} is blocked by the user's settings (BrowserZap Settings → Permissions).`, {
      nextAction: 'Do not retry. Tell the user this kind of action is blocked in their BrowserZap permissions; they can change it there.',
    });
  }
  if (decision.status !== 'pending' && ringRef) {
    engine(ctx.tabId, 'indicator', { phase: 'ringHide' }, 1500).catch(() => {});
  }
  if (decision.status === 'pending') {
    // The ask the person can answer where they are looking. Fire and forget:
    // the side panel remains the other place to answer it (K-8).
    const category = categoryOf(request.risk, request.category);
    engine(ctx.tabId, 'approval', {
      phase: 'show',
      approvalId: decision.approvalId,
      summary: request.summary,
      risk: request.risk,
      category,
      ref: ringRef,
      canRemember: canAllowOnSite(category),
    }, 1500).catch(() => {});
  } else {
    engine(ctx.tabId, 'approval', { phase: 'hide' }, 1500).catch(() => {});
  }
  if (decision.status === 'approved') return;
  if (decision.status === 'denied') {
    throw new ActionFailure('POLICY_BLOCKED', `The user declined: ${request.summary}.`, {
      payload: { approvalId: decision.approvalId },
    });
  }
  throw new ActionFailure(
    'USER_CONFIRMATION_REQUIRED',
    `${request.summary} is ${request.risk === 'external_side_effect' ? 'an external side effect' : `a ${request.risk}`} action and needs the user's approval — ` +
      'on the card next to the element or in the BrowserZap side panel. ' +
      'By default only final actions (submit, send, delete, pay) ask; the user can change that in Settings → Permissions.',
    {
      payload: { approvalId: decision.approvalId, risk: request.risk, category: categoryOf(request.risk, request.category) },
      nextAction: 'Repeat this exact call now with approvalId: it waits for the user, who sees the question on the page and in the side panel, and goes ahead when they press Approve once. Do not end your turn to ask.',
    },
  );
}
