/**
 * The resolver registry (bridge-server/resolvers.js, 0.6.0 D-37).
 *
 * Pure table tests: for each recorded envelope, which resolver is chosen and
 * what it waits for. The safety rules are pinned here so a new resolver cannot
 * quietly allow a consequential step to be repeated.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTION_DID_NOT_RUN_CODES,
  FORBIDDEN_CODES,
  REGISTRY_VERSION,
  RESOLVERS,
  TRANSIENT_CODES,
  WAIT_KINDS,
  classify,
  expectBudgetMs,
  mayRetryInPlace,
  promotable,
  resolveBudget,
} from '../bridge-server/resolvers.js';
import { LIMITS } from '../bridge-server/limits.js';

const step = (tool, args = {}, extra = {}) => ({ tool, args, ...extra });
const failure = (code, evidence = {}) => ({ ok: false, state: 'failed', error: { code }, evidence });
const target = { name: 'Save' };

test('the registry is well formed', () => {
  assert.equal(REGISTRY_VERSION, 1);
  const ids = new Set();
  for (const resolver of RESOLVERS) {
    assert.equal(typeof resolver.id, 'string');
    assert.equal(ids.has(resolver.id), false, `duplicate resolver id ${resolver.id}`);
    ids.add(resolver.id);
    assert.equal(typeof resolver.matches, 'function', resolver.id);
    assert.equal(typeof resolver.wait, 'function', resolver.id);
    assert.ok(['read_only', 'retry_reversible', 'group'].includes(resolver.safety), resolver.id);
    assert.ok(['retry_step', 'retry_group', 'stop'].includes(resolver.then), resolver.id);
    const { floor, default: fallback, ceiling } = resolver.budgetMs;
    assert.ok(floor <= fallback && fallback <= ceiling, `${resolver.id} budget ${floor}/${fallback}/${ceiling}`);
    if (resolver.then === 'retry_step') {
      assert.equal(resolver.safety, 'retry_reversible', `${resolver.id} repeats a step, so it must be retry_reversible`);
      const sample = step('element_click', { target }, {
        expect: { appears: { name: 'Dialog' }, request: { method: 'GET', pathContains: '/api/items' } },
      });
      const wait = resolver.wait({ step: sample, evidence: {} });
      assert.ok(wait && Object.keys(wait).length > 0, `${resolver.id} needs a wait`);
      for (const key of Object.keys(wait)) assert.ok(WAIT_KINDS.includes(key), `${resolver.id} waits on unknown kind ${key}`);
    }
  }
});

test('an unmet recorded expectation is waited for and the step retried', () => {
  const hit = classify(
    { ok: true, evidence: { expectationMet: false } },
    step('element_click', { target }, { expect: { appears: { name: 'Select an account' }, request: { method: 'GET', pathContains: '/api/accounts' } } }),
  );
  assert.equal(hit.id, 'expectation_unmet');
  assert.deepEqual(hit.wait, {
    target: { name: 'Select an account' },
    requestDone: { method: 'GET', pathContains: '/api/accounts' },
  });
  assert.ok(hit.budgetMs > 0);
});

test('a reversible click with no effect and no request may be retried in place', () => {
  const hit = classify(
    { ok: true, evidence: { noObservableChange: true, risk: 'reversible', requestsStarted: 0 } },
    step('element_click', { target }),
  );
  assert.equal(hit.id, 'click_no_effect');
  assert.deepEqual(hit.wait, { actionable: target, networkQuiet: true });
});

test('a click that started a request, or that is consequential, is never retried', () => {
  assert.equal(classify(
    { ok: true, evidence: { noObservableChange: true, risk: 'reversible', requestsStarted: 1 } },
    step('element_click', { target }),
  ), null);
  assert.equal(classify(
    { ok: true, evidence: { noObservableChange: true, risk: 'external_side_effect', requestsStarted: 0 } },
    step('element_click', { target }),
  ), null);
});

test('a target that is not usable yet is waited for, by its own condition', () => {
  const hit = classify(failure('TARGET_NOT_INTERACTABLE'), step('element_click', { target }));
  assert.equal(hit.id, 'target_not_ready');
  assert.deepEqual(hit.wait, { actionable: target });
});

test('a missing target is waited for only while the page is still busy', () => {
  const busy = classify(failure('TARGET_NOT_FOUND', { pendingRequests: 2 }), step('element_click', { target }));
  assert.equal(busy.id, 'target_late');
  assert.deepEqual(busy.wait, { target });

  assert.equal(classify(failure('TARGET_NOT_FOUND'), step('element_click', { target })), null);
});

test('a slow request is waited for, the recorded one when there is one', () => {
  const generic = classify(failure('TIMEOUT', { likelyCause: 'server_slow' }), step('wait_for_state', { text: 'Ready' }));
  assert.equal(generic.id, 'api_pending');
  assert.deepEqual(generic.wait, { networkQuiet: true });

  const recorded = classify(
    failure('TIMEOUT', { slowestRequest: { url: 'https://shop.example/api/orders', type: 'Fetch', ageMs: 4000 } }),
    step('element_click', { target }, { expect: { request: { method: 'GET', pathContains: '/api/orders' } } }),
  );
  assert.equal(recorded.id, 'api_pending');
  assert.deepEqual(recorded.wait, { requestDone: { method: 'GET', pathContains: '/api/orders' } });
});

test('a spinner is waited for, after a specific request', () => {
  const ui = classify(failure('TIMEOUT', { busyIndicator: 'Loading…' }), step('element_click', { target }));
  assert.equal(ui.id, 'still_rendering');
  assert.deepEqual(ui.wait, { indicatorGone: true });

  const both = classify(
    failure('TIMEOUT', { busyIndicator: 'Loading…', pendingRequests: 1 }),
    step('element_click', { target }),
  );
  assert.equal(both.id, 'api_pending', 'a specific request is stronger evidence than a spinner');
});

test('still_rendering is pinned to classification only: a click that timed out is never repeated (A6-19)', () => {
  // The only reachable failure for a click here is TIMEOUT, and a click that
  // timed out may already have submitted something (AU-08), so it is classified
  // but not retried in place. That is why this resolver has no E2E fixture.
  const clicked = failure('TIMEOUT', { busyIndicator: 'Loading…' });
  const hit = classify(clicked, step('element_click', { target }));
  assert.equal(hit.id, 'still_rendering');
  assert.equal(mayRetryInPlace(hit, clicked, step('element_click', { target })), false,
    'a click that may have run is never repeated, spinner or not');

  // A wait step carries no action to repeat, so there the same blocker is
  // retried in place: the resolver is not dead code.
  const waited = step('wait_for_state', { text: 'Records per page' });
  assert.equal(mayRetryInPlace(hit, clicked, waited), true);
  // A fill into a plain field is safe to send again as well.
  const filled = step('field_fill', { target, value: 'x' });
  assert.equal(mayRetryInPlace(hit, clicked, filled), true);
});

test('the expectation budget is the recorded settle unless the person capped it, inside the shared limits (A6-10)', () => {
  assert.equal(expectBudgetMs({ request: { pathContains: '/api/x' } }), LIMITS.DEFAULT_EXPECT_TIMEOUT_MS);
  assert.equal(expectBudgetMs({ settleMs: 900 }), 900, 'the learned pace is the default budget');
  assert.equal(expectBudgetMs({ settleMs: 900 }, 2000), 2000, 'maxWaitMs wins');
  assert.equal(expectBudgetMs({ settleMs: 10 }), LIMITS.SETTLE_QUIET_MS, 'too short to be a check: floored');
  assert.equal(expectBudgetMs({ settleMs: LIMITS.MAX_WAIT_MS * 2 }), LIMITS.MAX_WAIT_MS, 'never past the longest wait');
  assert.equal(expectBudgetMs(null, 1), LIMITS.SETTLE_QUIET_MS);
});

test('the condition hierarchy: expectation, then actionability, then request, then UI', () => {
  const hit = classify(
    failure('TARGET_NOT_FOUND', { pendingRequests: 1, busyIndicator: 'Loading…' }),
    step('element_click', { target }),
  );
  assert.equal(hit.id, 'target_late', 'the target it needs is stronger than the page in general');
});

test('site errors and lost context go back to the existing group recovery', () => {
  const site = classify(failure('SITE_ERROR'), step('element_click', { target }));
  assert.equal(site.id, 'site_error');
  assert.equal(site.then, 'retry_group');
  assert.equal(site.wait, null);

  const lost = classify({ ok: false, evidence: { contextLost: true } }, step('element_click', { target }));
  assert.equal(lost.id, 'context_lost');
  assert.equal(lost.then, 'retry_group');
});

test('a person, a policy or an ambiguous target is never auto-resolved', () => {
  for (const code of FORBIDDEN_CODES) {
    assert.equal(classify(failure(code, { pendingRequests: 3, busyIndicator: 'Loading' }), step('element_click', { target })), null, code);
  }
});

test('only workflow step tools are classified', () => {
  assert.equal(classify(failure('TIMEOUT', { pendingRequests: 1 }), step('page_inspect', {})), null);
  assert.equal(classify(failure('TIMEOUT', { pendingRequests: 1 }), null), null);
});

test('a deterministic failure is never waited for, however busy the page is', () => {
  // Evidence is not enough: the code has to be one that can clear up (ADR-007).
  for (const code of ['INVALID_ARGUMENT', 'FEATURE_REQUIRES_PRO', 'WORKFLOW_NOT_FOUND', 'PROFILE_REQUIRED', 'CANCELLED', 'INTERNAL']) {
    assert.equal(classify(failure(code, { pendingRequests: 3, busyIndicator: 'Loading…', slowestRequest: { url: 'x', type: 'Fetch', ageMs: 2000 } }),
      step('element_click', { target })), null, code);
  }
  for (const code of TRANSIENT_CODES) {
    assert.equal(FORBIDDEN_CODES.includes(code), false, `${code} is transient, so no resolver may be forbidden it`);
  }
  assert.ok(classify(failure('TIMEOUT', { pendingRequests: 1 }), step('field_fill', { target, value: 'x' })));
  assert.ok(classify(failure('SITE_ERROR'), step('element_click', { target })));
  // A successful call that changed nothing has no code and is classified by its evidence.
  assert.equal(classify({ ok: true, evidence: { noObservableChange: true, risk: 'reversible', requestsStarted: 0 } }, step('element_click', { target })).id, 'click_no_effect');
});

test('a blocker about what a step produced is never promoted to a pre-wait', () => {
  assert.equal(promotable('expectation_unmet'), false);
  assert.equal(promotable('api_pending'), true);
  assert.equal(promotable('click_no_effect'), true);
  assert.equal(promotable('site_error'), false, 'a group resolver has no pre-wait');
});

test('AU-08: a click is repeated in place only when it provably did not run, or had no effect', () => {
  const click = step('element_click', { target });
  const retry = { id: 'target_not_ready', then: 'retry_step' };
  for (const code of ACTION_DID_NOT_RUN_CODES) {
    assert.equal(mayRetryInPlace(retry, failure(code), click), true, code);
  }
  const timedOut = classify(failure('TIMEOUT', { pendingRequests: 1 }), click);
  assert.equal(mayRetryInPlace(timedOut, failure('TIMEOUT', { pendingRequests: 1 }), click), false);

  const noEffect = classify(
    { ok: true, evidence: { noObservableChange: true, risk: 'reversible', requestsStarted: 0 } },
    click,
  );
  assert.equal(mayRetryInPlace(noEffect, { evidence: { risk: 'reversible' } }, click), true);

  const fill = classify(failure('TIMEOUT', { pendingRequests: 1 }), step('field_fill', { target, value: 'x' }));
  assert.equal(mayRetryInPlace(fill, failure('TIMEOUT'), step('field_fill', {})), true);
});

test('a consequential step is never retried, whatever the resolver', () => {
  const hit = classify(failure('TARGET_NOT_INTERACTABLE', { risk: 'financial' }), step('element_click', { target }));
  assert.ok(hit, 'the blocker is still classified');
  assert.equal(mayRetryInPlace(hit, failure('TARGET_NOT_INTERACTABLE', { risk: 'financial' }), step('element_click', { target })), false);
});

test('a group resolver never retries the step', () => {
  const site = classify(failure('SITE_ERROR'), step('element_click', { target }));
  assert.equal(mayRetryInPlace(site, failure('SITE_ERROR'), step('element_click', { target })), false);
});

test('budgets: default, learned p95 × 1.5, patience, an explicit cap, and the ceilings', () => {
  const api = RESOLVERS.find((r) => r.id === 'api_pending');
  assert.equal(resolveBudget(api), 15000);
  assert.equal(resolveBudget(api, { learnedMs: 2000 }), 3000);
  assert.equal(resolveBudget(api, { patience: 'fast' }), 7500);
  assert.equal(resolveBudget(api, { patience: 'patient' }), 45000);
  assert.equal(resolveBudget(api, { maxWaitMs: 4000 }), 4000);
  assert.equal(resolveBudget(api, { patience: 'patient', maxWaitMs: 999999 }), 45000, 'the ceiling wins');
  assert.equal(resolveBudget(api, { learnedMs: 10 }), 1000, 'the floor wins');
});
