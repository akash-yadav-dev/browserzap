/**
 * Two-way chat (0.8): messages are addressed to the agent that owns the panel's tab, feedback_wait listens for the
 * next one, and chat_reply is offered without an experiment switch. tests/e2e/session-tabs.e2e.mjs drives the panel.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startStdioStack } from './helpers/stdio-stack.mjs';

const require = createRequire(import.meta.url);
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-chat-test-'));
test.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

/** Run fn with the feedback store of this sandbox home; the path is read on every call, so keep it set meanwhile. */
function inHome(home, fn) {
  const before = process.env.BROWSERZAP_HOME;
  process.env.BROWSERZAP_HOME = home;
  try {
    delete require.cache[require.resolve('../bridge-server/feedback.js')];
    return fn(require('../bridge-server/feedback.js'));
  } finally {
    if (before === undefined) delete process.env.BROWSERZAP_HOME;
    else process.env.BROWSERZAP_HOME = before;
  }
}

const message = (text, session = null) => ({ session, comments: [{ n: 1, kind: 'message', text, createdAt: Date.now() }] });

test('a batch addressed to one agent is not offered to another; an unaddressed one is offered to any', () => {
  const home = fs.mkdtempSync(path.join(sandbox, 'home-'));
  inHome(home, (feedback) => {
    feedback.saveBatch(message('for agent a', 'agent-a'), { now: new Date(Date.now() - 2000) });
    feedback.saveBatch(message('for anyone'), { now: new Date(Date.now() - 1000) });
    assert.equal(feedback.pendingCount({ session: 'agent-b' }), 1);
    assert.equal(feedback.get(undefined, { session: 'agent-b' }).comments[0].text, 'for anyone');
    assert.equal(feedback.pendingCount({ session: 'agent-a' }), 2);
    assert.equal(feedback.get(undefined, { session: 'agent-a', oldest: true }).comments[0].text, 'for agent a');
  });
});

test('feedback_wait returns the next message, says so when none came, and the panel is told it listens', async () => {
  const home = fs.mkdtempSync(path.join(sandbox, 'home-'));
  const s = await startStdioStack({ sandbox, home, onAction: (_msg, reply) => reply({ success: true, data: { summary: 'ok', evidence: {} } }) });
  try {
    const tools = (await s.request('tools/list', {})).result.tools.map((t) => t.name);
    assert.ok(tools.includes('chat_reply'), 'chat_reply is offered without BROWSERZAP_EXPERIMENTAL');
    assert.ok(tools.includes('feedback_wait'));

    const quiet = await s.call('feedback_wait', { waitMs: 1000 });
    assert.equal(quiet.envelope.ok, true);
    assert.equal(quiet.envelope.batch, null);
    assert.equal(quiet.envelope.timedOut, true);
    assert.match(quiet.envelope.nextAction, /feedback_wait again/);

    const waiting = s.call('feedback_wait', { waitMs: 10000 });
    setTimeout(() => inHome(home, (feedback) => feedback.saveBatch(message('Please check the footer'))), 400);
    const got = await waiting;
    assert.equal(got.envelope.batch.comments[0].text, 'Please check the footer');
    assert.match(got.envelope.summary, /^1 message\(s\) from the person\.$/);

    const flags = s.received.filter((m) => m.type === 'session_update' && typeof m.listening === 'boolean').map((m) => m.listening);
    assert.deepEqual(flags.slice(0, 2), [true, false], 'listening is shown, then cleared');

    inHome(home, (feedback) => feedback.saveBatch(message('for another agent', 'someone-else')));
    const other = await s.call('feedback_wait', { waitMs: 1000 });
    assert.equal(other.envelope.batch, null, 'a message for another agent is not taken');
  } finally {
    await s.stop();
  }
});

test('an agent that reads a message from a tab nobody owns is told to answer in that tab', async () => {
  const home = fs.mkdtempSync(path.join(sandbox, 'home-'));
  const s = await startStdioStack({ sandbox, home, onAction: (_msg, reply) => reply({ success: true, data: { summary: 'ok', evidence: {} } }) });
  try {
    // The person wrote from tab 4242, which no agent owned: the batch is unaddressed but names the tab.
    inHome(home, (feedback) => feedback.saveBatch({ ...message('hello again'), tabId: 4242 }));
    const got = await s.call('feedback_get', {});
    assert.equal(got.envelope.batch.comments[0].text, 'hello again');
    assert.equal(got.envelope.batch.tabId, 4242);

    // Sent beside the tool result, so it can land a moment after it: wait for it (bounded) rather than read once.
    const told = () => s.received.filter((m) => m.type === 'session_update' && Number.isInteger(m.chatTabId)).at(-1)?.chatTabId;
    for (let i = 0; i < 100 && told() === undefined; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(told(), 4242, 'the extension is told which tab to show the reply in');
  } finally {
    await s.stop();
  }
});

test('a message from the side panel wakes a waiting feedback_wait at once, not on its next poll', async () => {
  const home = fs.mkdtempSync(path.join(sandbox, 'home-'));
  const s = await startStdioStack({ sandbox, home, env: { BROWSERZAP_FEEDBACK_POLL_MS: '10000' }, onAction: (_msg, reply) => reply({ success: true, data: { summary: 'ok', evidence: {} } }) });
  // The bridge runs in this process: it must store the batch in the folder the MCP server child reads.
  const before = process.env.BROWSERZAP_HOME;
  process.env.BROWSERZAP_HOME = home;
  try {
    for (let i = 0; i < 3; i++) {
      const waiting = s.call('feedback_wait', { waitMs: 10000 });
      // The waiter is parked once the extension has been told it listens (the MCP server sends that after it
      // registers its wake-up and before it first sleeps), so nothing but the bridge's nudge can answer it now.
      for (let n = 0; n < 200 && s.received.filter((m) => m.type === 'session_update' && m.listening === true).length < i + 1; n++) await new Promise((resolve) => setTimeout(resolve, 10));
      assert.ok(s.received.filter((m) => m.type === 'session_update' && m.listening === true).length >= i + 1, `the extension was told the agent listens (round ${i})`);
      const sentAt = Date.now();
      // Exactly what the extension sends when the person presses Send (comment-mode.ts sendMessage).
      s.fromExtension({ type: 'panel_request', id: `wake-${i}`, op: 'feedback_submit', args: { batch: message(`wake ${i}`) } });
      const got = await waiting;
      const ms = Date.now() - sentAt;
      assert.equal(got.envelope.ok, true);
      assert.match(JSON.stringify(got.envelope), new RegExp(`wake ${i}`));
      // The poll is stretched to 10 s for this test, so only the bridge's nudge (a local socket hop) can answer; the
      // bound leaves room for a busy machine running the whole unit suite in parallel.
      assert.ok(ms < 2000, `answered ${ms} ms after the message was sent`);
    }
    assert.match(s.stderr(), /feedback_nudged/, 'the bridge nudged the waiting call');
  } finally {
    if (before === undefined) delete process.env.BROWSERZAP_HOME;
    else process.env.BROWSERZAP_HOME = before;
    await s.stop();
  }
});
