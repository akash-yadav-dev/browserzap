/**
 * A message the person sent must never become unreadable because the agent it was
 * addressed to went away (0.8.0 fix; seen in the owner's Chrome: the panel stored
 * "session": "bd327608" after that session disconnected, and every later agent
 * ignored it). bridge-server/feedback.js releaseOrphans + the bridge's session end.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { WebSocket } = require('ws');
const { createBridgeServer, PROTOCOL_VERSION } = require('../bridge-server/server.js');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-orphans-test-'));
test.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

const SECRET = 'o'.repeat(64);
const message = (text, session = null) => ({
  session,
  createdAt: Date.now(),
  comments: [{ n: 1, kind: 'message', text, createdAt: Date.now() }],
});

/** Load feedback with this sandbox as the config home (the path is read on every call). */
function inHome(home) {
  const before = process.env.BROWSERZAP_HOME;
  process.env.BROWSERZAP_HOME = home;
  delete require.cache[require.resolve('../bridge-server/feedback.js')];
  const feedback = require('../bridge-server/feedback.js');
  const restore = () => {
    if (before === undefined) delete process.env.BROWSERZAP_HOME;
    else process.env.BROWSERZAP_HOME = before;
  };
  return { feedback, restore };
}

const open = (ws) => new Promise((resolve, reject) => {
  ws.once('open', resolve);
  ws.once('error', reject);
});

function waitFor(ws, match, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no message matching ${match}`)), timeout);
    const onMessage = (data) => {
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      if (!match(msg)) return;
      clearTimeout(timer);
      ws.off('message', onMessage);
      resolve(msg);
    };
    ws.on('message', onMessage);
  });
}

test('an undelivered batch is released when its agent is not live, and never when it is', () => {
  const home = fs.mkdtempSync(path.join(sandbox, 'home-'));
  const { feedback, restore } = inHome(home);
  try {
    feedback.saveBatch(message('for a', 'agent-a'), { now: new Date(Date.now() - 3000) });
    feedback.saveBatch(message('for b', 'agent-b'), { now: new Date(Date.now() - 2000) });
    const delivered = feedback.saveBatch(message('already read', 'agent-c'), { now: new Date(Date.now() - 1000) });
    feedback.markDelivered(delivered.id);

    // Only "a" has gone.
    assert.equal(feedback.releaseOrphans({ liveSessionIds: new Set(['agent-b']) }), 1);
    assert.equal(feedback.pendingCount({ session: 'agent-anyone' }), 1, 'only the released one is readable by any agent');
    assert.equal(feedback.get(undefined, { session: 'agent-anyone' }).comments[0].text, 'for a');
    assert.equal(feedback.pendingCount({ session: 'agent-b' }), 2, 'the live agent keeps its own message, plus the released one');

    // A delivered batch keeps its stamp even when its session ends.
    assert.equal(feedback.releaseOrphans({ session: 'agent-c', liveSessionIds: new Set() }), 0);
    assert.equal(feedback.releaseOrphans({ session: 'agent-b', liveSessionIds: new Set() }), 1);
  } finally {
    restore();
  }
});

test('the bridge releases a message when the agent session ends, and a new agent can read it', async () => {
  const home = fs.mkdtempSync(path.join(sandbox, 'home-'));
  const before = process.env.BROWSERZAP_HOME;
  process.env.BROWSERZAP_HOME = home;
  const bridge = createBridgeServer({ port: 0, secret: SECRET, log: () => {} });
  const { port } = await bridge.ready;
  const url = `ws://127.0.0.1:${port}`;
  const ext = new WebSocket(url);
  const agent = new WebSocket(url);
  try {
    await Promise.all([open(ext), open(agent)]);
    ext.send(JSON.stringify({
      type: 'hello', role: 'extension', token: SECRET, protocolVersion: PROTOCOL_VERSION,
      browser: 'chrome', instanceId: 'orphan-test-ext',
    }));
    const started = waitFor(agent, (m) => m.type === 'session_started');
    agent.send(JSON.stringify({ type: 'hello', role: 'agent', token: SECRET, protocolVersion: PROTOCOL_VERSION, name: 'orphan-test' }));
    const { session } = await started;

    // The panel submits a message addressed to that agent, as the side panel does.
    const answer = waitFor(ext, (m) => m.type === 'panel_response');
    ext.send(JSON.stringify({ type: 'panel_request', id: 'p1', op: 'feedback_submit', args: { batch: message('ping', session) } }));
    const saved = await answer;
    assert.equal(saved.ok, true);
    assert.equal(saved.data.session, session);
    assert.equal(saved.data.live, true);

    // The agent goes away without reading it.
    agent.send(JSON.stringify({ type: 'session_end', session }));
    await waitFor(agent, () => false, 300).catch(() => {});

    const { feedback, restore } = inHome(home);
    try {
      const pending = feedback.get(undefined, { session: 'a-new-agent' });
      assert.ok(pending, 'the next agent gets the message the old one left');
      assert.equal(pending.comments[0].text, 'ping');
      assert.equal(pending.session, null);
    } finally {
      restore();
    }
  } finally {
    ext.close();
    agent.close();
    await bridge.close();
    if (before === undefined) delete process.env.BROWSERZAP_HOME;
    else process.env.BROWSERZAP_HOME = before;
  }
});

test('a bridge that starts fresh releases messages left by a previous run', async () => {
  const home = fs.mkdtempSync(path.join(sandbox, 'home-'));
  fs.writeFileSync(path.join(home, 'bridge-secret'), SECRET, { mode: 0o600 });
  const before = process.env.BROWSERZAP_HOME;
  process.env.BROWSERZAP_HOME = home;
  try {
    const { feedback, restore } = inHome(home);
    feedback.saveBatch(message('left behind', 'gone-session'));
    restore();

    const bridge = createBridgeServer({ port: 0, secret: SECRET, log: () => {} });
    await bridge.ready;
    try {
      const reader = inHome(home);
      try {
        assert.equal(reader.feedback.get(undefined, { session: 'brand-new' })?.comments[0].text, 'left behind');
      } finally {
        reader.restore();
      }
    } finally {
      await bridge.close();
    }
  } finally {
    if (before === undefined) delete process.env.BROWSERZAP_HOME;
    else process.env.BROWSERZAP_HOME = before;
  }
});
