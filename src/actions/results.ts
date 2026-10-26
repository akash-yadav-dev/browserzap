/**
 * The result shapes every action returns (docs/TOOL_CONTRACT.md §2), and the
 * failure an action throws to produce one.
 */

import type { ActionResult, PageState } from '../types/protocol';
import type { EngineFailure, ErrorCode, OutcomeState } from '../types/engine';

export interface Extra {
  state?: OutcomeState;
  evidence?: Record<string, unknown>;
  nextAction?: string | null;
  payload?: Record<string, unknown>;
}

export class ActionFailure extends Error {
  constructor(public code: ErrorCode, message: string, public extra: Extra = {}) {
    super(message);
  }
}

const STATE_FOR_CODE: Partial<Record<ErrorCode, OutcomeState>> = {
  TARGET_AMBIGUOUS: 'ambiguous',
  USER_ACTION_REQUIRED: 'needs_user',
  USER_CONFIRMATION_REQUIRED: 'needs_user',
};

export function completed(id: string, summary: string, extra: Extra = {}, pageState?: PageState): ActionResult {
  return {
    type: 'result',
    id,
    success: true,
    data: {
      state: extra.state ?? 'completed',
      summary,
      evidence: extra.evidence ?? {},
      nextAction: extra.nextAction ?? null,
      ...extra.payload,
    },
    pageState,
  };
}

export function failed(id: string, code: ErrorCode, message: string, extra: Extra = {}, pageState?: PageState): ActionResult {
  return {
    type: 'result',
    id,
    success: false,
    code,
    error: message,
    data: {
      state: extra.state ?? STATE_FOR_CODE[code] ?? 'failed',
      summary: message,
      evidence: extra.evidence ?? {},
      nextAction: extra.nextAction ?? null,
      ...extra.payload,
    },
    pageState,
  };
}

export function fromEngine(failure: EngineFailure): ActionFailure {
  const payload: Record<string, unknown> = {};
  if (failure.candidates?.length) payload.candidates = failure.candidates;
  if (failure.target) payload.target = failure.target;
  // The kind of sensitive field — so the person can be asked in the right
  // words — never a value.
  if (failure.sensitive) payload.sensitive = failure.sensitive;
  const next: Partial<Record<ErrorCode, string>> = {
    TARGET_AMBIGUOUS: 'Call again with one of the candidate refs, or add role/within.',
    TARGET_NOT_FOUND: 'Run page_inspect to see what is on the page, or wait_for_state if it may still appear.',
    STALE_SNAPSHOT: 'Run page_inspect and use a fresh ref.',
    USER_ACTION_REQUIRED: 'Ask the user to do this step, or call task_pause.',
  };
  return new ActionFailure(failure.code, failure.message, { payload, nextAction: next[failure.code] ?? null });
}
