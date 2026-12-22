/**
 * The 0.9.1 debugging and profile tools in a real browser: page_request, page_stream, page_har, page_styles,
 * page_storage, page_dialog, page_emulate, browser_profile_info and browser_profile_probe.
 *
 * The fixtures (fixtures/site/debug-tools.html, fixtures/server.mjs /__token, /__ws, /__sse) put one credential,
 * FIXTURE_SECRET, in a response body, a response header, a request header, a query string, a cookie, a WebSocket
 * frame, an SSE message and localStorage. Every result in this file is checked for it: these tools read network
 * bodies and storage, so "redaction looks right" is not enough — it has to be shown.
 *
 *   npm run build:e2e && node scripts/run-tests.mjs tests/e2e debug-tools.e2e.mjs --e2e-limits
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startStack, startMcp, until, EFFECTIVE_LIMITS } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

const FIXTURE_SECRET = 'fixture-secret-9f8e7d6c5b4a';

let stack;
let base;
let mcp;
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
  await mcp.request('initialize', { protocolVersion: '2024-11-05', clientInfo: { name: 'browserzap-e2e', version: '1' } });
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

/** Call a tool and prove the fixture credential is nowhere in what came back. */
async function call(name, args = {}) {
  const response = await mcp.request('tools/call', { name, arguments: args });
  const text = response.result.content.at(-1).text;
  assert.ok(!text.includes(FIXTURE_SECRET), `${name} returned the fixture credential:\n${text.slice(0, 2000)}`);
  return JSON.parse(text);
}

const header = (pairs, name) => pairs.find((pair) => pair.name.toLowerCase() === name.toLowerCase())?.value;

// ─── Profiles (first: the probe must see this profile before debug-tools.html signs it in) ─────────────

e2e('browser_profile_info and browser_profile_probe: hosts only, and a signed-out then signed-in verdict', async () => {
  const listed = await call('browser_list_profiles', {});
  const label = listed.profiles?.[0]?.label;
  assert.ok(label, 'the harness profile is listed');

  const out = await call('browser_profile_probe', { url: `${base}/account.html` });
  assert.equal(out.ok, true, out.summary);
  assert.equal(out.results.length, 1);
  assert.equal(out.results[0].classification, 'signedOut', JSON.stringify(out.results[0]));
  assert.match(out.results[0].signal, /sign-in control: Sign in/);

  assert.equal((await call('browser_navigate', { url: `${base}/debug-tools.html` })).ok, true);
  const signedIn = await call('browser_profile_probe', { url: `${base}/account.html` });
  assert.equal(signedIn.results[0].classification, 'signedIn', JSON.stringify(signedIn.results[0]));
  // The account control's text (a person's name or email, in another profile's page) never reaches the agent.
  assert.ok(!JSON.stringify(signedIn).includes('Account menu'), JSON.stringify(signedIn.results[0]));

  // Find across profiles: a name on a heading is an exact match, part of it is partial, and the result carries
  // verdicts and counts only. select: true switches to the one match; an address whose opening acts is refused.
  const found = await call('browser_profile_probe', { url: `${base}/account.html?fresh`, find: 'Store', select: true, fresh: true });
  assert.equal(found.ok, true, found.summary);
  assert.equal(found.results[0].found, 'exact', JSON.stringify(found.results[0]));
  assert.equal(found.decision.action, 'select');
  assert.match(found.summary, /this session now acts in/);
  assert.ok(!JSON.stringify(found).includes('Account menu'), 'no page text from the probed profile');
  const part = await call('browser_profile_probe', { url: `${base}/account.html`, find: 'Sto', fresh: true });
  assert.equal(part.results[0].found, 'partial', JSON.stringify(part.results[0]));
  assert.equal(part.decision.action, 'report');
  const none = await call('browser_profile_probe', { url: `${base}/account.html`, find: 'Project xyz', fresh: true });
  assert.equal(none.results[0].found, 'none');
  const risky = await call('browser_profile_probe', { url: `${base}/logout`, find: 'Store' });
  assert.equal(risky.ok, false);
  assert.equal(risky.error.code, 'POLICY_BLOCKED');

  const info = await call('browser_profile_info', { profile: label });
  assert.equal(info.ok, true, info.summary);
  assert.ok(info.info.openTabCount >= 1);
  assert.ok(info.info.topHosts.some((h) => h.host === '127.0.0.1'), JSON.stringify(info.info));
  const shown = JSON.stringify(info);
  assert.ok(!shown.includes('/debug-tools.html') && !shown.includes('Debug tools fixture'), 'hosts only: no path, no title');

  const bad = await call('browser_profile_info', {});
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'INVALID_ARGUMENT');
});

// ─── Network depth ──────────────────────────────────────────────────────────

/** A second MCP session whose origin allowlist is the primary fixture origin only. */
async function restricted(run) {
  const limited = startMcp({ home: stack.home, port: stack.bridgePort, env: { BROWSERZAP_ALLOWED_ORIGINS: base } });
  try {
    await until(() => limited.stderr().includes('session_registered'), { what: 'restricted MCP session' });
    return await run(async (name, args = {}) => limited.call(name, args));
  } finally {
    await limited.stop();
  }
}

e2e('SEC-H5: a profile probe that is redirected off the session\'s origins reads nothing there: the verdict comes from the address alone', async () => {
  const altBase = stack.fixtures.altBase;
  await restricted(async (limited) => {
    // The shared cookie makes account.html read "signed in" on any fixture origin: if the probe read the page it landed
    // on, the verdict would be signedIn, and the allowlist would not have held.
    assert.equal((await call('browser_navigate', { url: `${base}/debug-tools.html` })).ok, true);
    const off = await limited('browser_profile_probe', { url: `${base}/__redirect?to=${encodeURIComponent(`${altBase}/account.html`)}`, fresh: true });
    assert.equal(off.ok, true, off.summary);
    assert.notEqual(off.results[0].classification, 'signedIn', `the page outside the allowlist was read: ${JSON.stringify(off.results[0])}`);
    assert.equal(off.results[0].classification, 'unknown', JSON.stringify(off.results[0]));
    assert.match(JSON.stringify(off.results[0]), /outside the origins this session may use/);
    // A redirect to a login address is an honest "signed out" verdict (from the address), not an error.
    const login = await limited('browser_profile_probe', { url: `${base}/__redirect?to=${encodeURIComponent(`${altBase}/login`)}`, fresh: true });
    assert.equal(login.ok, true, login.summary);
    assert.equal(login.results[0].classification, 'signedOut', JSON.stringify(login.results[0]));
    assert.match(JSON.stringify(login.results[0]), /sign-in path/);
    // On the allowed origin the page is still read as before.
    const same = await limited('browser_profile_probe', { url: `${base}/account.html`, fresh: true });
    assert.equal(same.results[0].classification, 'signedIn', JSON.stringify(same.results[0]));
  });
});

e2e('SEC-H5: browser_new_tab keeps to the allowed origins, and page_emulate on an off-list page is refused except reset', async () => {
  const altBase = stack.fixtures.altBase;
  await restricted(async (limited) => {
    const refused = await limited('browser_new_tab', { url: `${altBase}/index.html` });
    assert.equal(refused.ok, false, refused.summary);
    assert.equal(refused.error.code, 'POLICY_BLOCKED');
    const fine = await limited('browser_new_tab', { url: `${base}/index.html` });
    assert.equal(fine.ok, true, fine.summary);
    assert.equal((await limited('browser_close_tab', {})).ok, true);

    // Land the session's tab off the list by a redirect (the navigation itself is reported blocked).
    assert.equal((await limited('browser_navigate', { url: `${base}/index.html` })).ok, true);
    const redirected = await limited('browser_navigate', { url: `${base}/redirect.html?to=${encodeURIComponent(`${altBase}/scoped.html`)}` });
    assert.equal(redirected.error?.code, 'POLICY_BLOCKED');
    const emulate = await limited('page_emulate', { colorScheme: 'dark' });
    assert.equal(emulate.error?.code, 'POLICY_BLOCKED', `page_emulate acted on a page outside the allowlist: ${emulate.summary}`);
    const reset = await limited('page_emulate', { reset: true });
    assert.notEqual(reset.error?.code, 'POLICY_BLOCKED', 'a reset only gives back what BrowserZap set, and is always allowed');
  });
});

e2e('page_request: headers and body, with every credential redacted and the rest intact', async () => {
  // Perf wave 1 (A11, owner decision N-2): response bodies are kept only from the first page_request / page_har of
  // the tab on. Updated by V2: the first call says capture started and has no body for the earlier request; after
  // the page is loaded again, the same request has its (redacted) body.
  await call('page_network', { clear: true });
  assert.equal((await call('browser_navigate', { url: `${base}/debug-tools.html` })).ok, true);
  await until(async () => (await call('page_network', { urlContains: '/__token' })).total >= 1, { what: 'the token fetch' });
  const first = await call('page_request', { urlContains: '/__token' });
  assert.equal(first.ok, true, first.summary);
  assert.equal(first.evidence.bodyCaptureStarted, true, first.summary);
  assert.equal(first.evidence.bodyAvailable, false, 'a body from before the first call was not kept');
  assert.match(first.summary, /kept from this call on/);
  // One fresh load, so exactly one /__token request is in the list.
  await call('page_network', { clear: true });
  assert.equal((await call('browser_navigate', { url: `${base}/debug-tools.html` })).ok, true);
  await until(async () => (await call('page_network', { urlContains: '/__token' })).total >= 1, { what: 'the token fetch' });

  const detail = await call('page_request', { urlContains: '/__token' });
  assert.equal(detail.ok, true, detail.summary);
  assert.equal(detail.request.status, 200);
  assert.match(detail.request.url, /\/__token\?code=%5Bredacted%5D&page=2$/, 'the code query value is redacted, page=2 kept');
  assert.equal(header(detail.headers.request, 'X-Api-Key'), '[redacted]');
  assert.equal(header(detail.headers.response, 'X-Api-Key'), '[redacted]');
  // Chrome may leave Set-Cookie out of the basic response headers; when it is there, it is redacted.
  assert.ok([undefined, '[redacted]'].includes(header(detail.headers.response, 'Set-Cookie')));
  assert.equal(header(detail.headers.response, 'Content-Type'), 'application/json; charset=utf-8', 'ordinary headers are kept');

  assert.equal(detail.body.available, true, JSON.stringify(detail.body));
  const body = JSON.parse(detail.body.text);
  assert.equal(body.access_token, '[redacted]');
  assert.equal(body.token_type, 'Bearer');
  assert.deepEqual(body.user, { id: 7, name: 'Pat' }, 'the evidence an agent needs is still there');
  assert.equal(detail.body.redacted, 1);

  const headersOnly = await call('page_request', { urlContains: '/__token', part: 'headers' });
  assert.equal(headersOnly.body, undefined);

  const missing = await call('page_request', {});
  assert.equal(missing.error.code, 'INVALID_ARGUMENT');
});

e2e('page_stream: WebSocket frames both ways and SSE messages, tokens redacted', async () => {
  await until(async () => (await call('page_stream', { kind: 'ws' })).messages.length >= 1, { what: 'the socket greeting' });
  const sent = await call('element_click', { target: { name: 'Ping the socket' } });
  assert.equal(sent.ok, true, sent.summary);
  const ws = await until(async () => {
    const read = await call('page_stream', { kind: 'ws' });
    return read.messages.length >= 3 ? read : null;
  }, { what: 'greeting, sent frame and echo' });
  const socket = ws.connections.at(-1);
  assert.match(socket.url, /\/__ws$/);
  assert.equal(header(socket.handshakeHeaders, 'Cookie'), '[redacted]');
  const frame = ws.messages.find((m) => m.direction === 'sent');
  assert.deepEqual(JSON.parse(frame.text), { say: 'ping', password: '[redacted]' });
  assert.equal(frame.redacted, 1);
  const hello = ws.messages.find((m) => m.direction === 'received' && m.text.includes('hello'));
  assert.deepEqual(JSON.parse(hello.text), { type: 'hello', session_token: '[redacted]' });

  const sse = await call('page_stream', { kind: 'sse' });
  const events = sse.messages.map((m) => [m.eventName, m.text]);
  assert.deepEqual(events.slice(-2), [['tick', '{"count":1}'], ['auth', '{"token":"[redacted]"}']]);

  const bad = await call('page_stream', {});
  assert.equal(bad.error.code, 'INVALID_ARGUMENT');
});

e2e('page_har: valid HAR 1.2, credentials redacted, and save writes the same file', async () => {
  const har = await call('page_har', {});
  assert.equal(har.ok, true, har.summary);
  const log = JSON.parse(har.har).log;
  assert.equal(log.version, '1.2');
  assert.equal(log.creator.name, 'BrowserZap');
  assert.ok(Array.isArray(log.pages) && log.pages.length >= 1);
  assert.ok(log.entries.length >= 2, `${log.entries.length} entries`);
  for (const entry of log.entries) {
    for (const field of ['startedDateTime', 'time', 'request', 'response', 'cache', 'timings']) {
      assert.ok(field in entry, `HAR entry has ${field}`);
    }
    assert.deepEqual(entry.request.cookies, []);
    assert.deepEqual(entry.response.cookies, []);
  }
  const token = log.entries.find((e) => e.request.url.includes('/__token'));
  assert.deepEqual(token.request.queryString.find((q) => q.name === 'code'), { name: 'code', value: '[redacted]' });
  // page_request above captured the body, so the HAR carries it — redacted.
  assert.match(token.response.content.text ?? '', /"access_token":"\[redacted\]"/);

  const saved = await call('page_har', { save: true });
  assert.ok(saved.harPath && fs.existsSync(saved.harPath), JSON.stringify(saved).slice(0, 400));
  assert.equal(saved.har, undefined, 'a saved HAR is not also returned inline');
  const file = fs.readFileSync(saved.harPath, 'utf8');
  assert.ok(!file.includes(FIXTURE_SECRET), 'the saved HAR holds no credential');
  assert.equal(JSON.parse(file).log.version, '1.2');
});

// ─── Storage, styles, emulation ─────────────────────────────────────────────

e2e('page_storage: cookie, localStorage and sessionStorage metadata, never a value', async () => {
  const cookies = await call('page_storage', { kind: 'cookies' });
  assert.equal(cookies.ok, true, cookies.summary);
  const names = cookies.storage.entries.map((c) => c.name).sort();
  for (const name of ['csrf_token', 'signed_in', 'sid', 'theme']) assert.ok(names.includes(name), names.join(','));
  const sid = cookies.storage.entries.find((c) => c.name === 'sid');
  assert.equal(sid.httpOnly, true);
  for (const entry of cookies.storage.entries) assert.equal('value' in entry, false);
  assert.equal(cookies.storage.valuesReturned, false);

  const local = await call('page_storage', { kind: 'local' });
  assert.equal(local.ok, true, local.summary);
  assert.deepEqual(local.storage.entries, [{ key: 'draft', size: `secret draft ${FIXTURE_SECRET}`.length }]);

  const session = await call('page_storage', { kind: 'session', key: 'step' });
  assert.deepEqual(session.storage.entries, [{ key: 'step', size: 1, matches: true }]);
});

e2e('page_styles: the matched rules for an element, highest precedence first, each declaration once', async () => {
  const styles = await call('page_styles', { target: { role: 'heading', name: 'Debug tools' } });
  assert.equal(styles.ok, true, styles.summary);
  const author = styles.styles.rules.filter((r) => r.origin === 'author');
  assert.deepEqual(author.map((r) => r.selector), ['#hero', '.hero']);
  assert.deepEqual(author[1].declarations.map((d) => [d.property, d.value]), [['color', 'rgb(200, 0, 0)'], ['padding', '12px']]);
  for (const rule of styles.styles.rules) {
    const seen = rule.declarations.map((d) => d.property);
    assert.equal(new Set(seen).size, seen.length, `no declaration listed twice in ${rule.selector}`);
  }
});

e2e('page_emulate: dark mode the page sees, offline, and reset; no time zone or locale is offered', async () => {
  // Real Chrome refuses time zone and locale overrides to an extension ("only available to trusted clients"),
  // although headless Chromium allows them: they are not offered, so an agent is never told they worked.
  const zone = await call('page_emulate', { timezone: 'Asia/Tokyo' });
  assert.equal(zone.ok, false);
  assert.equal(zone.error.code, 'INVALID_ARGUMENT');
  const dark = await call('page_emulate', { colorScheme: 'dark' });
  assert.equal(dark.ok, true, dark.summary);
  assert.equal((await call('browser_navigate', { url: `${base}/debug-tools.html` })).ok, true);
  assert.equal((await call('wait_for_state', { text: 'Scheme: dark' })).ok, true);

  const offline = await call('page_emulate', { offline: true });
  assert.equal(offline.ok, true, offline.summary);
  assert.equal((await call('wait_for_state', { text: 'Online: false' })).ok, true);

  const reset = await call('page_emulate', { reset: true });
  assert.equal(reset.ok, true, reset.summary);
  assert.equal((await call('wait_for_state', { text: 'Online: true' })).ok, true);
  assert.equal((await call('browser_navigate', { url: `${base}/debug-tools.html` })).ok, true);
  assert.equal((await call('wait_for_state', { text: 'Scheme: light' })).ok, true);
});

// ─── Dialogs (last: an unanswered dialog would stall anything after it) ─────

e2e('page_dialog: a click that opens an alert returns at once, other calls fail fast, and page_dialog answers', async () => {
  const started = Date.now();
  const click = await call('element_click', { target: { name: 'Show alert' } });
  assert.equal(click.ok, true, click.summary);
  assert.deepEqual(click.evidence.pendingDialog, { type: 'alert', message: 'Saved', hasDefaultPrompt: false });
  assert.match(click.summary, /opened an alert dialog \("Saved"\)/);
  assert.match(click.nextAction, /page_dialog/);
  assert.ok(Date.now() - started < 15_000, `the click returned in ${Date.now() - started} ms, not after a timeout`);

  const blocked = await call('page_inspect', {});
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error.code, 'DIALOG_OPEN');
  assert.equal(blocked.evidence.pendingDialog.type, 'alert');

  const answered = await call('page_dialog', { action: 'accept' });
  assert.equal(answered.ok, true, answered.summary);
  assert.deepEqual(answered.dialog.handled, { type: 'alert', action: 'accept' });
  assert.equal((await call('wait_for_state', { text: 'alert closed' })).ok, true);

  const prompt = await call('element_click', { target: { name: 'Ask for a name' } });
  assert.equal(prompt.evidence.pendingDialog.type, 'prompt');
  const typed = await call('page_dialog', { action: 'accept', promptText: 'Sam' });
  assert.equal(typed.ok, true, typed.summary);
  assert.ok(!JSON.stringify(typed).includes('Sam'), 'the prompt text is never echoed');
  assert.equal((await call('wait_for_state', { text: 'name: Sam' })).ok, true);

  const none = await call('page_dialog', { action: 'dismiss' });
  assert.equal(none.ok, true);
  assert.deepEqual(none.dialog, { open: false });
});

/** Press a side-panel approval button (the page is paused, so the panel is where a dialog approval is answered). */
async function panelDecide(approvalId, decision) {
  const selector = `.approval-btn[data-decision="${decision}"][data-approval="${approvalId}"]`;
  await until(() => stack.panelEval(`!!document.querySelector('${selector}')`), { what: `${decision} button in side panel` });
  await stack.panelEval(`document.querySelector('${selector}').click()`);
}

e2e('page_dialog: accepting "Delete the draft?" needs the person’s approval; dismissing never does', async () => {
  // Cancel is the safe answer: no approval.
  const first = await call('element_click', { target: { name: 'Open the draft question' } });
  assert.equal(first.ok, true, first.summary);
  assert.equal(first.evidence.pendingDialog.type, 'confirm');
  const cancelled = await call('page_dialog', { action: 'dismiss' });
  assert.equal(cancelled.ok, true, cancelled.summary);
  assert.equal((await call('wait_for_state', { text: 'cancelled' })).ok, true);

  // OK deletes: it asks, like a "Delete" button would (D-0.8-12).
  await call('element_click', { target: { name: 'Open the draft question' } });
  const asked = await call('page_dialog', { action: 'accept' });
  assert.equal(asked.ok, false);
  assert.equal(asked.error.code, 'USER_CONFIRMATION_REQUIRED', asked.summary);
  assert.equal(asked.risk ?? asked.payload?.risk ?? 'destructive', 'destructive');
  const approvalId = asked.approvalId ?? asked.payload?.approvalId;
  assert.ok(approvalId, `an approvalId comes back: ${JSON.stringify(asked).slice(0, 400)}`);

  await panelDecide(approvalId, 'approve');
  const accepted = await call('page_dialog', { action: 'accept', approvalId });
  assert.equal(accepted.ok, true, accepted.summary);
  assert.deepEqual(accepted.dialog.handled, { type: 'confirm', action: 'accept' });
  assert.equal((await call('wait_for_state', { text: 'confirmed' })).ok, true);
});

// ─── Dialogs during the new waits stay bounded (A13, 0.9.3) ──────────────────────

{
async function connect() {
  const mcp = startMcp({ home: stack.home, port: stack.bridgePort });
  await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });
  return mcp;
}

async function go(mcp, path) {
  const r = await mcp.call('browser_navigate', { url: `${base}/${path}` });
  assert.equal(r.ok, true, r.summary);
  return r;
}

e2e('a dialog that opens during the post-click watch is reported, and the call stays bounded', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/dialog.html?t1=dialog');
    const started = Date.now();
    const r = await mcp.call('element_click', { target: { name: 'Show notice later' } });
    const ms = Date.now() - started;
    assert.ok(ms < 10_000, `returned after ${ms} ms`);
    const pending = r.evidence?.pendingDialog ?? (r.error?.code === 'DIALOG_OPEN' ? true : null);
    // The dialog may open after the watch ended; then the next call must say so instead of timing out.
    // Updated by T1b: the click may return before the 300 ms alert; ask again until the dialog is there (bounded).
    const next = pending ? r : await until(async () => {
      const x = await mcp.call('page_inspect', {});
      return x.evidence?.pendingDialog || x.error?.code === 'DIALOG_OPEN' ? x : null;
    }, { what: 'the dialog reported by the next call', timeout: 5000 });
    assert.ok(next.evidence?.pendingDialog || next.error?.code === 'DIALOG_OPEN', JSON.stringify({ code: next.error?.code, ev: next.evidence }));
    const answered = await mcp.call('page_dialog', { action: 'accept' });
    assert.equal(answered.ok, true, answered.summary);
    await until(async () => (await stack.pageEval('t1=dialog', `document.getElementById('status').textContent`)) === 'notice closed', { what: 'dialog closed' });
  } finally {
    await mcp.stop();
  }
});

// Was a todo (T1b finding); fixed by 6399072 (R1-02: Page.enable before Page.navigate). Navigate now ends at once with
// evidence.pendingDialog, and page_dialog answers it.
e2e('a dialog that opens while the page loads keeps browser_navigate bounded (A13)', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'bench2/click.html?t1=dlgload-start');
    const started = Date.now();
    const r = await mcp.call('browser_navigate', { url: `${base}/perf1/dialog.html?onload=1&t1=dlgload` });
    const ms = Date.now() - started;
    t.diagnostic(`navigate with a DOMContentLoaded alert: ${ms} ms, ${r.error?.code ?? 'ok'}, pendingDialog=${JSON.stringify(r.evidence?.pendingDialog ?? null)}`);
    // Bounded by its own budget (NAVIGATION_TIMEOUT_MS) plus overhead. Updated by T1b: 16 s was below budget + overhead.
    assert.ok(ms < EFFECTIVE_LIMITS.NAVIGATION_TIMEOUT_MS + 3000, `navigate returned after ${ms} ms (${r.error?.code ?? 'ok'})`);
    assert.equal(r.evidence?.pendingDialog?.message, 'T1 load notice', `navigate reports the open dialog: ${r.summary}`);
    const answered = await until(async () => {
      const x = await mcp.call('page_dialog', { action: 'accept' });
      return x.ok ? x : null;
    }, { what: 'page_dialog to answer the load-time alert', timeout: 6000 }).catch((e) => ({ ok: false, summary: String(e.message) }));
    assert.equal(answered.ok, true, `${answered.summary} / navigate said: ${r.summary}`);
  } finally {
    await mcp.stop();
  }
});
}
