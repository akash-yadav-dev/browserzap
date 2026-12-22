/**
 * Auto-launch through the real MCP server (docs/AUTO_LAUNCH.md).
 *
 * Each stack starts with no extension connected, and a preloaded fake launcher
 * (`node -r tests/helpers/fake-chrome-launcher.cjs`) stands in for Chrome, so no
 * test here can start this machine's real browser.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startStdioStack } from './helpers/stdio-stack.mjs';

const PRELOAD = path.join(import.meta.dirname, 'helpers', 'fake-chrome-launcher.cjs');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-autolaunch-test-'));
test.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Bounded poll (no fixed sleep): wait until the launcher has recorded a launch. */
async function until(fn, { timeout = 5000, interval = 25, what = 'condition' } = {}) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await delay(interval);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** A stack with no extension, a fake launcher and a record of every launch attempt. */
async function stack({ env = {}, onAction } = {}) {
  const record = path.join(sandbox, `chrome-${Math.random().toString(16).slice(2)}.jsonl`);
  const started = await startStdioStack({
    sandbox,
    extension: false,
    onAction,
    nodeArgs: ['-r', PRELOAD],
    env: {
      BROWSERZAP_AUTO_LAUNCH: '1',
      BROWSERZAP_CHROME_LAUNCH_WAIT_MS: '5000',
      FAKE_CHROME_RECORD: record,
      ...env,
    },
  });
  const launches = () => (fs.existsSync(record)
    ? fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
    : []);
  return { ...started, launches };
}

test('the first browser call opens Chrome, waits for the extension and then runs', async (t) => {
  const s = await stack({ env: { BROWSERZAP_PROFILE: 'Profile 2' } });
  t.after(() => s.stop());

  const pending = s.request('tools/call', {
    name: 'page_inspect',
    arguments: {},
    _meta: { progressToken: 'autolaunch-progress' },
  });
  // Chrome "starts" (the launcher recorded it); its extension connects a moment later.
  await until(() => s.launches().length > 0, { what: 'the call to start Chrome' });
  await s.connectExtension();
  const response = await pending;

  const envelope = JSON.parse(response.result.content.at(-1).text);
  assert.equal(envelope.ok, true, envelope.summary);
  assert.equal(response.result.isError, false);

  const launches = s.launches();
  assert.deepEqual(launches.map((l) => l.status), ['launched'], 'Chrome was started exactly once');
  assert.equal(launches[0].profileDirectory, 'Profile 2', 'BROWSERZAP_PROFILE names the profile to open');

  assert.ok(
    s.notifications.some((n) => n.method === 'notifications/progress' && /Chrome/.test(n.params?.message ?? '')),
    'the wait is reported as MCP progress',
  );
  assert.ok(
    s.received.some((m) => m.type === 'action' && m.action === 'inspect'),
    'the call ran once the extension had connected',
  );
});

test('two calls that arrive together start Chrome once', async (t) => {
  const s = await stack();
  t.after(() => s.stop());

  const both = Promise.all([s.call('page_inspect', {}), s.call('browser_list_tabs', {})]);
  // Connect as soon as the first launch is recorded (not after a fixed 200 ms:
  // under load a slower second call could miss the shared launch window).
  await until(() => s.launches().some((l) => l.status === 'launched'), { what: 'the launch' });
  await s.connectExtension();
  const [first, second] = await both;

  assert.equal(first.envelope.ok, true, first.envelope.summary);
  assert.equal(second.envelope.ok, true, second.envelope.summary);
  assert.equal(s.launches().filter((l) => l.status === 'launched').length, 1, 'one launch per wait');
});

test('Chrome running without the extension: a clear error and no launch', async (t) => {
  const s = await stack({ env: { FAKE_CHROME_RUNNING: '1', BROWSERZAP_CHROME_LAUNCH_WAIT_MS: '700' } });
  t.after(() => s.stop());

  const { envelope, result } = await s.call('page_inspect', {});

  assert.equal(result.isError, true);
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error.code, 'EXTENSION_NOT_CONNECTED');
  assert.equal(envelope.state, 'needs_user');
  assert.match(envelope.summary, /Chrome is running/i);
  assert.ok(envelope.nextAction, 'tells the agent what to ask the user');
  assert.deepEqual(s.launches().map((l) => l.status), ['already_running'], 'an already-running Chrome is not started again');
  assert.equal(s.received.filter((m) => m.type === 'action').length, 0, 'nothing was sent to the browser');
});

test('a launched Chrome with no extension times out with the reason, and status remembers the launch', async (t) => {
  const s = await stack({ env: { BROWSERZAP_CHROME_LAUNCH_WAIT_MS: '700' } });
  t.after(() => s.stop());

  const { envelope } = await s.call('page_inspect', {});
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error.code, 'EXTENSION_NOT_CONNECTED');
  assert.match(envelope.summary, /opened Google Chrome/i);
  assert.match(envelope.summary, /did not connect within 1 s/);

  await s.connectExtension();
  const status = await s.call('browser_status', {});
  assert.equal(status.envelope.ok, true, status.envelope.summary);
  assert.equal(status.envelope.evidence.autoLaunch.enabled, true);
  assert.equal(status.envelope.evidence.autoLaunch.launched, true);
  assert.equal(typeof status.envelope.evidence.autoLaunch.launchedAt, 'string');
});

test('Chrome not installed: CHROME_NOT_FOUND, with something the agent can ask for', async (t) => {
  const s = await stack({ env: { FAKE_CHROME_FOUND: '0' } });
  t.after(() => s.stop());

  const { envelope } = await s.call('page_inspect', {});
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error.code, 'CHROME_NOT_FOUND');
  assert.equal(envelope.state, 'needs_user');
  assert.ok(envelope.nextAction);
  assert.deepEqual(s.launches().map((l) => l.status), ['not_found']);
});

test('BROWSERZAP_AUTO_LAUNCH=0: Chrome is never started, and the error says why', async (t) => {
  const s = await stack({ env: { BROWSERZAP_AUTO_LAUNCH: '0' } });
  t.after(() => s.stop());

  const { envelope } = await s.call('page_inspect', {});
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error.code, 'EXTENSION_NOT_CONNECTED');
  assert.match(envelope.summary, /BROWSERZAP_AUTO_LAUNCH=0/);
  assert.deepEqual(s.launches(), [], 'the launcher was not even asked');
});

test('local tools never open Chrome', async (t) => {
  const s = await stack();
  t.after(() => s.stop());

  const list = await s.call('workflow_list', {});
  assert.equal(list.envelope.ok, true, list.envelope.summary);
  const profiles = await s.call('browser_list_profiles', {});
  assert.equal(profiles.envelope.ok, true, profiles.envelope.summary);

  await delay(300);
  assert.deepEqual(s.launches(), []);
});
