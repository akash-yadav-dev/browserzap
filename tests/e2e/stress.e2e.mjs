/**
 * Stress and abuse scenarios — the "brutal" pass over the existing tools.
 *
 *   npm run build && npm run test:e2e
 *
 * scenarios.e2e.mjs proves each behaviour once. This file proves it holds up
 * under hostile input, bursts, races, cancellation, lost tabs, approval spam,
 * several clients at once and a bridge that dies mid-action. As in the other
 * suites, outcomes are checked against the page itself over CDP, not only
 * against what BrowserZap reports.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startStack, startMcp, sleep, until } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

let stack;
let mcp;
let base;
let skipReason = null;

test.before(async () => {
  stack = await startStack();
  if (stack.skip) {
    skipReason = stack.skip;
    return;
  }
  base = stack.fixtures.base;
  mcp = startMcp({ home: stack.home, port: stack.bridgePort });
  await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });
  await mcp.request('initialize', { protocolVersion: '2024-11-05', clientInfo: { name: 'browserzap-stress', version: '1' } });
});

test.after(async () => {
  if (mcp) await mcp.stop();
  if (stack && !stack.skip) await stack.stop();
});

function e2e(name, fn) {
  test(name, async (t) => {
    if (skipReason) {
      t.skip(skipReason);
      return;
    }
    attachFailureBundle(t, () => stack, { mcp: () => mcp });
    await fn(t);
  });
}

const call = (tool, args) => mcp.call(tool, args);
const page = (fragment, expression) => stack.pageEval(fragment, expression);
const go = async (file) => {
  const result = await call('browser_navigate', { url: `${base}/${file}` });
  assert.equal(result.ok, true, `navigate ${file}: ${result.summary}`);
  return result;
};

// Ask Chrome from the surviving panel. Attaching to a closing target can leave
// Runtime.evaluate pending after the renderer disappears.
const pageGone = (fragment) => until(
  async () => (await stack.tabActive(fragment)) === null,
  { what: `the ${fragment} page to close` },
);

async function panelDecide(approvalId, decision) {
  const selector = `.approval-btn[data-decision="${decision}"][data-approval="${approvalId}"]`;
  await until(() => stack.panelEval(`!!document.querySelector('${selector}')`), { what: `${decision} button in side panel` });
  await stack.panelEval(`document.querySelector('${selector}').click()`);
}

// ─── Hostile arguments ───────────────────────────────────────────────────────

/** Every way to get one property wrong, derived from its schema. */
function badValues(schema) {
  const out = [];
  const wrongType = { string: 123, integer: 'x', number: 'x', boolean: 'yes', object: 'not-an-object', array: { not: 'array' } };
  if (schema.type) out.push(wrongType[schema.type]);
  if (schema.type === 'integer') out.push(1.5);
  if (schema.maxLength !== undefined) out.push('x'.repeat(schema.maxLength + 1)); // one over the limit, even for style_apply's 64 KB css
  if (schema.minimum !== undefined) out.push(schema.minimum - 1);
  if (schema.maximum !== undefined) out.push(schema.maximum + 1);
  if (schema.enum) out.push(`${schema.enum[0]}-not-allowed`);
  if (schema.type === 'object' && schema.additionalProperties === false) out.push({ notAKnownKey: true });
  return out;
}

e2e('every tool rejects hostile arguments with INVALID_ARGUMENT and nothing reaches the page', async () => {
  await go('form.html');
  const { result } = await mcp.request('tools/list', {});
  let cases = 0;
  for (const tool of result.tools) {
    const attempts = [
      { bogusKey: 1 },
      JSON.parse('{"__proto__": {"polluted": true}}'),
      JSON.parse('{"constructor": {"prototype": {"polluted": true}}}'),
    ];
    for (const [key, schema] of Object.entries(tool.inputSchema.properties || {})) {
      for (const value of badValues(schema)) attempts.push({ ...requiredFiller(tool), [key]: value });
    }
    for (const args of attempts) {
      const response = await mcp.request('tools/call', { name: tool.name, arguments: args });
      const env = JSON.parse(response.result.content.at(-1).text);
      assert.equal(env.ok, false, `${tool.name} accepted ${JSON.stringify(args).slice(0, 120)}`);
      assert.equal(env.error.code, 'INVALID_ARGUMENT', `${tool.name} ${JSON.stringify(args).slice(0, 120)} → ${env.error.code}`);
      cases++;
    }
  }
  assert.ok(cases > 100, `ran ${cases} hostile cases`);
  // Wrong top-level shapes.
  for (const args of [[], 'string', 42]) {
    const response = await mcp.request('tools/call', { name: 'element_click', arguments: args });
    const env = JSON.parse(response.result.content.at(-1).text);
    assert.equal(env.error.code, 'INVALID_ARGUMENT');
  }
  const ping = await mcp.request('ping', {});
  assert.deepEqual(ping.result, {}, 'the server is still alive');
  const untouched = await page('form.html', `document.getElementById('full-name').value + '|' + document.getElementById('form-status').textContent`);
  assert.match(untouched, /^Alex Fixture\|.*nothing submitted/, 'no hostile call changed the page');
});

/** Minimal valid values for a tool's required properties, so one bad key is the only problem. */
function requiredFiller(tool) {
  const fill = {};
  const samples = {
    url: 'http://127.0.0.1:1/', target: { name: 'x' }, value: 'x', option: { label: 'x' }, key: 'Tab',
    direction: 'down', message: 'x', tabId: 1, name: 'x', steps: [], paramSets: [{}], version: 1,
  };
  for (const key of tool.inputSchema.required || []) fill[key] = samples[key] ?? 'x';
  return fill;
}

// ─── Bursts and races ────────────────────────────────────────────────────────

e2e('30 parallel snapshots from one client all succeed', async () => {
  await go('form.html');
  const results = await Promise.all(Array.from({ length: 30 }, () => call('page_inspect', { includeText: false })));
  for (const r of results) assert.equal(r.ok, true, r.summary);
  const counts = new Set(results.map((r) => r.snapshot.elements.length));
  assert.equal(counts.size, 1, 'every snapshot saw the same page');
});

e2e('parallel fills on one tab are serialised and every value lands exactly', async () => {
  await go('form.html');
  const [name, email, nick] = await Promise.all([
    call('field_fill', { target: { label: 'Full name' }, value: 'Parallel One' }),
    call('field_fill', { target: { label: 'Email address' }, value: 'parallel@example.invalid' }),
    call('field_fill', { target: { text: 'Nickname' }, value: 'para' }),
  ]);
  for (const r of [name, email, nick]) assert.equal(r.ok, true, r.summary);
  const values = await page('form.html', `[document.getElementById('full-name').value, document.getElementById('email').value, document.getElementById('nickname').value].join('|')`);
  assert.equal(values, 'Parallel One|parallel@example.invalid|para');
});

e2e('40 rapid scoped clicks register exactly 40 times, in order, on the right button', async () => {
  await go('ambiguous.html');
  for (let i = 0; i < 40; i++) {
    // Each click waits for its own log line, so it returns when that line appears instead of watching 1.5 s for a
    // change it cannot see (the log is not counted as one). "N. clicked" cannot match an earlier line: those are 1..N-1.
    const r = await call('element_click', {
      target: { name: 'Continue', within: 'Billing account' },
      expect: { text: `${i + 1}. clicked: Billing account -> Continue` },
    });
    assert.equal(r.ok, true, `click ${i + 1}: ${r.summary}`);
  }
  const lines = (await page('ambiguous.html', `document.getElementById('click-log').textContent`)).split('\n');
  assert.equal(lines.length, 40);
  lines.forEach((line, i) => assert.equal(line, `${i + 1}. clicked: Billing account -> Continue`));
});

e2e('unicode, RTL, emoji and a 10 000-character value are written and verified exactly', async () => {
  await go('form.html');
  const values = ['Ünïcødé 名前 😀 שלום مرحبا', 'line\twith\ttabs', 'a'.repeat(10000)];
  for (const value of values) {
    const r = await call('field_fill', { target: { label: 'Full name' }, value });
    assert.equal(r.ok, true, r.summary);
    assert.equal(r.evidence.verified, true);
    assert.equal(JSON.stringify(r).includes(value.slice(0, 20)), false, 'value is not echoed');
    assert.equal(await page('form.html', `document.getElementById('full-name').value`), value);
  }
  const tooLong = await call('field_fill', { target: { label: 'Full name' }, value: 'a'.repeat(10001) });
  assert.equal(tooLong.error?.code, 'INVALID_ARGUMENT');
});

e2e('a cancelled wait gets no response and the next call works at once', async () => {
  await go('about.html');
  const seen = [];
  // A raw listener, not a second readline: closing a readline interface pauses
  // the shared stdout stream and would starve the harness's own reader.
  const listener = (chunk) => { if (chunk.toString().includes('"stress-cancel"')) seen.push(chunk.toString()); };
  mcp.child.stdout.on('data', listener);
  mcp.child.stdin.write(`${JSON.stringify({
    jsonrpc: '2.0', id: 'stress-cancel', method: 'tools/call',
    params: { name: 'wait_for_state', arguments: { text: 'never appears', timeoutMs: 15000 } },
  })}\n`);
  await sleep(400);
  mcp.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'stress-cancel' } })}\n`);
  const started = Date.now();
  const next = await call('page_inspect', { includeText: false });
  assert.equal(next.ok, true, next.summary);
  assert.ok(Date.now() - started < 3000, `next call took ${Date.now() - started} ms`);
  await sleep(1500);
  mcp.child.stdout.off('data', listener);
  assert.deepEqual(seen, [], 'a cancelled request gets no response');
});

e2e('navigating while a wait is pending: both return, nothing hangs', async () => {
  await go('index.html');
  const started = Date.now();
  const [wait, nav] = await Promise.all([
    call('wait_for_state', { text: 'About BrowserZap Fixtures', timeoutMs: 5000 }),
    call('browser_navigate', { url: `${base}/about.html` }),
  ]);
  assert.ok(Date.now() - started < 12000);
  assert.equal(nav.ok, true, nav.summary);
  assert.ok(wait.ok || ['TIMEOUT', 'STALE_SNAPSHOT', 'NAVIGATION_FAILED'].includes(wait.error.code), `wait → ${wait.error?.code}`);
  assert.notEqual(wait.error?.code, 'INTERNAL');
});

// ─── Bad inputs that are valid JSON ──────────────────────────────────────────

e2e('select_option with a missing option fails and leaves the selection alone', async () => {
  await go('form.html');
  const r = await call('select_option', { target: { label: 'Plan' }, option: { label: 'Platinum' } });
  assert.equal(r.ok, false);
  assert.notEqual(r.error.code, 'INTERNAL');
  assert.equal(await page('form.html', `document.getElementById('plan').value`), '');
});

e2e('a target that matches nothing fails with near-miss candidates and clicks nothing', async () => {
  await go('ambiguous.html');
  const r = await call('element_click', { target: { name: 'Contin' } });
  assert.equal(r.error?.code, 'TARGET_NOT_FOUND');
  assert.equal(await page('ambiguous.html', `document.getElementById('click-log').textContent`), '');
});

// ─── Approvals under abuse ───────────────────────────────────────────────────

e2e('approval spam shows one prompt; a denied approval blocks the action and nothing is submitted', async () => {
  await go('form.html');
  const ids = [];
  for (let i = 0; i < 5; i++) {
    const r = await call('element_click', { target: { name: 'Submit Registration' } });
    assert.equal(r.error?.code, 'USER_CONFIRMATION_REQUIRED');
    ids.push(r.approvalId);
  }
  assert.equal(new Set(ids).size, 1, 'the same question keeps its id, so a click on the card is never lost to a newer copy');
  assert.equal(await stack.panelEval(`document.querySelectorAll('.approval-alert').length`), 1, 'one prompt, however often it is asked');

  await panelDecide(ids.at(-1), 'deny');
  const denied = await call('element_click', { target: { name: 'Submit Registration' }, approvalId: ids.at(-1) });
  assert.equal(denied.ok, false);
  assert.equal(denied.error.code, 'POLICY_BLOCKED');
  const used = await call('element_click', { target: { name: 'Submit Registration' }, approvalId: ids[0] });
  assert.equal(used.error?.code, 'USER_CONFIRMATION_REQUIRED', 'an answered question is over: its id opens nothing');
  assert.notEqual(used.approvalId, ids[0], 'the next question is a new one');
  assert.match(await page('form.html', `document.getElementById('form-status').textContent`), /nothing submitted/);
  assert.equal(await page('form.html', `location.pathname`), '/form.html');
});

// ─── Lost tab, several clients ───────────────────────────────────────────────

e2e('the user closes the session tab: a clear error, then recovery with a new tab', async () => {
  await go('about.html');
  await stack.closePage('about.html');
  await pageGone('about.html');
  const lost = await call('page_inspect', {});
  assert.equal(lost.ok, false);
  assert.equal(lost.error.code, 'NO_ACTIVE_TAB', `lost tab → ${lost.error.code}`);
  assert.ok(lost.nextAction);
  const fresh = await call('browser_new_tab', { url: `${base}/index.html` });
  assert.equal(fresh.ok, true, fresh.summary);
  await until(async () => (await call('page_inspect', { includeText: false })).ok, { what: 'new tab to load' });

  // D-20: Chrome deleted the old (now empty) group. The new tab must still join
  // the session, and later calls must stay on it instead of opening blank tabs.
  for (let i = 0; i < 5; i++) {
    const r = await call('page_inspect', { includeText: false });
    assert.equal(r.ok, true, r.summary);
    assert.ok(r.page.url.endsWith('/index.html'), `call ${i} ran on ${r.page.url}`);
  }
  const tabs = await call('browser_list_tabs', {});
  assert.equal(tabs.tabs.length, 1, `session has ${tabs.tabs.length} tabs: ${JSON.stringify(tabs.tabs.map((t) => t.url))}`);
  // Navigation is an explicit choice of page, so it works right after a loss too.
  await stack.closePage('index.html');
  await pageGone('index.html');
  const nav = await call('browser_navigate', { url: `${base}/about.html` });
  assert.equal(nav.ok, true, nav.summary);
  const after = await call('page_inspect', { includeText: false });
  assert.equal(after.ok, true, after.summary);
  assert.ok(after.page.url.endsWith('/about.html'));
});

e2e('four clients working at once each stay on their own tab', async () => {
  const pages = ['index.html', 'about.html', 'form.html', 'ambiguous.html'];
  const clients = pages.map(() => startMcp({ home: stack.home, port: stack.bridgePort }));
  try {
    await Promise.all(clients.map((c) => until(() => c.stderr().includes('session_registered'), { what: 'extra session' })));
    const results = await Promise.all(clients.map(async (c, i) => {
      const nav = await c.call('browser_navigate', { url: `${base}/${pages[i]}` });
      const snaps = [];
      for (let n = 0; n < 5; n++) snaps.push(await c.call('page_inspect', { includeText: false }));
      return { nav, snaps };
    }));
    results.forEach(({ nav, snaps }, i) => {
      assert.equal(nav.ok, true, `${pages[i]}: ${nav.summary}`);
      for (const s of snaps) {
        assert.equal(s.ok, true, s.summary);
        assert.ok(s.page.url.endsWith(pages[i]), `client ${i} saw ${s.page.url}`);
      }
    });
  } finally {
    await Promise.all(clients.map((c) => c.stop()));
  }
});

// ─── Bridge dies mid-action (keep last) ──────────────────────────────────────

e2e('the bridge dies during a long wait: the call fails fast, then everything recovers', async () => {
  await go('about.html');
  const started = Date.now();
  const pending = call('wait_for_state', { text: 'never appears', timeoutMs: 15000 });
  await sleep(500);
  await stack.stopBridge();
  const result = await pending;
  const elapsed = Date.now() - started;
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'BRIDGE_DISCONNECTED');
  assert.ok(elapsed < 6000, `failed after ${elapsed} ms, not at the 15 s timeout`);

  await stack.restartBridge();
  const up = await until(async () => {
    const s = await call('browser_status', {});
    return s.ok && s.evidence.extension === 'connected' ? s : null;
  }, { timeout: 20000, interval: 500, what: 'reconnect after bridge death' });
  assert.equal(up.ok, true);
  const nav = await call('browser_navigate', { url: `${base}/index.html` });
  assert.equal(nav.ok, true, nav.summary);
});
