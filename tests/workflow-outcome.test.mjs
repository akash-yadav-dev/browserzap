import test from 'node:test';
import assert from 'node:assert/strict';
import runner from '../bridge-server/workflow-runner.js';

for (const appears of [false, true]) {
  test(`after recovery the recorded dialog must appear (present = ${appears})`, async () => {
    const steps = [
      { tool: 'element_click', args: { target: { name: 'Next' } }, expect: { appears: { role: 'dialog', name: 'Review' } }, expectChange: true },
      { tool: 'field_fill', args: { target: { label: 'Name' }, value: 'sample' } },
    ];
    const calls = [];
    const fail = code => ({ ok: false, summary: code, error: { code } });
    const result = await runner.run({ name: 'review', version: 1, params: {}, origins: ['https://example.org'], steps }, {
      execute: async (tool, args) => {
        calls.push(tool);
        if (calls.length === 1) return fail('TARGET_NOT_INTERACTABLE');
        if (args.target?.name === 'Review' && !appears) return fail('TIMEOUT');
        return { ok: true, evidence: { domChanged: true } };
      },
    });
    assert.equal(result.ok, appears);
    assert.equal(result.evidence.steps[0].expectationMet, appears);
    assert.equal(calls.filter(t => t === 'element_click').length, 2);
    assert.equal(calls.includes('field_fill'), appears);
    if (!appears) assert.equal(result.error.code, 'POSTCONDITION_NOT_MET');
  });
}

for (const expect of [{ appears: { role: 'dialog', name: 'Review' } }, { request: { pathContains: '/export' } }]) {
  test(`pre-existing ${Object.keys(expect)[0]} cannot confirm a no-effect click`, async () => {
    const step = { tool: 'element_click', args: { target: { name: 'Export' } }, expect, expectChange: true };
    let presses = 0;
    const result = await runner.run({ name: 'export', version: 1, params: {}, origins: ['https://example.org'], steps: [step] }, {
      execute: async tool => {
        if (tool === 'wait_for_state') return { ok: true };
        presses++;
        return { ok: true, evidence: { noObservableChange: true, risk: 'reversible', requestsStarted: 0 } };
      },
    });
    assert.equal(presses, 1);
    assert.equal(result.error.code, 'POSTCONDITION_NOT_MET');
  });
}
