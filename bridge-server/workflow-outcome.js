'use strict';

const { waitForRecordedExpectation, expectBudgetMs } = require('./resolvers');

// A matching target or request may predate the action. Preserve its own change evidence.
async function verifyOutcome(step, env, wait, signal) {
  if (!env.ok || !step.expect) return env;
  const expected = waitForRecordedExpectation(step.expect);
  if (!expected) return env;
  const timeoutMs = expectBudgetMs(step.expect, step.maxWaitMs);
  const met = await wait({ ...expected, timeoutMs });
  if (signal?.aborted || met.error?.code === 'CANCELLED') {
    const summary = 'Cancelled during verification. Check the action before resuming.';
    return { ...env, ok: false, state: 'failed', summary, error: { code: 'CANCELLED', message: summary } };
  }
  const evidence = {
    ...env.evidence,
    expectationMet: met.ok,
    ...(met.evidence?.elapsedMs ? { expectationWaitedMs: met.evidence.elapsedMs } : {}),
  };
  if (met.ok) return { ...env, evidence };
  const summary = `The step ran, but what it produced did not appear: ${met.summary}`;
  return {
    ...env, ok: false, state: 'failed', summary,
    error: { code: 'POSTCONDITION_NOT_MET', message: summary },
    evidence: { ...evidence, ...(met.evidence?.notReady ? { notReady: met.evidence.notReady } : {}) },
  };
}

module.exports = { verifyOutcome };
