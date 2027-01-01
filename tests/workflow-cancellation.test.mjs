import test from 'node:test';
import assert from 'node:assert/strict';
import runner from '../bridge-server/workflow-runner.js';

const ok = { ok: true, evidence: {} };
const click = { tool: 'element_click', args: { target: { name: 'Next' } } };
const fill = { tool: 'field_fill', args: { target: { label: 'Name' }, value: 'sample' } };
const workflow = step => ({ name: 'cancel', version: 1, origins: ['https://example.org'], params: {}, steps: [step] });

for (const [phase, step, expected] of [
  ['pacing', { ...click, waitBeforeMs: 1000 }, 0],
  ['retry backoff', fill, 1],
]) {
  test(`cancelling during ${phase} never sends another action`, async () => {
    const controller = new AbortController();
    let calls = 0;
    const pending = runner.run(workflow(step), {
      signal: controller.signal,
      retryDelaysMs: [1000],
      execute: async () => {
        calls++;
        return { ok: false, error: { code: 'TIMEOUT' }, summary: 'Timed out' };
      },
    });
    // Let the first resolved executor promise enter backoff before aborting.
    await Promise.resolve();
    controller.abort();
    const result = await pending;
    assert.equal(calls, expected);
    assert.equal(result.error.code, 'CANCELLED');
  });
}

test('abort at the dispatch boundary wins over a progress callback', async () => {
  const controller = new AbortController();
  const result = await runner.run(workflow(click), {
    signal: controller.signal,
    onStep: () => controller.abort(),
    execute: () => assert.fail('sent after cancellation'),
  });
  assert.equal(result.error.code, 'CANCELLED');
});

test('cancellation during verification does not report a missing outcome', async () => {
  const controller = new AbortController();
  const result = await runner.run(workflow({ ...click, expect: { appears: { role: 'dialog', name: 'Review' } } }), {
    signal: controller.signal,
    execute: async tool => {
      if (tool === 'wait_for_state') controller.abort();
      return ok;
    },
  });
  assert.equal(result.error.code, 'CANCELLED');
});
