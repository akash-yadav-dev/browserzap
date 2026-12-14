/**
 * Perf wave 1, independent E2E tests (T1): the claims that need a real browser.
 *
 *   npm run build:e2e && npm run test:e2e
 *
 * Written by the test layer, not by the implementers. Each test attacks one claim in
 * artifacts/perf-wave1/REPORT-A.md / REPORT-B.md: the dispatch-time hit-check never clicks the wrong element, a
 * clipped `within` resolves (and stays strict), the change report, click variants and new tabs, the background-tab
 * POST follow (B-02), a screenshot that keeps the person's focus, console capture across a debugger reattach, a
 * dialog during the new waits, and browser_close_tab { all } (the shared release core).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startStack, startMcp, until, sleep, EFFECTIVE_LIMITS, E2E_LIMITS } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

let stack;
let base;
let skipReason = null;

test.before(async () => {
  stack = await startStack();
  if (stack.skip) {
    skipReason = stack.skip;
    return;
  }
  base = stack.fixtures.base;
});

test.after(async () => {
  if (stack && !stack.skip) await stack.stop();
});

function e2e(name, fnOrOptions, maybeFn) {
  const [fn, options] = typeof fnOrOptions === 'function' ? [fnOrOptions, maybeFn ?? {}] : [maybeFn, fnOrOptions];
  test(name, options, async (t) => {
    if (skipReason) {
      t.skip(skipReason);
      return;
    }
    attachFailureBundle(t, () => stack, {});
    await fn(t);
  });
}

async function connect() {
  const mcp = startMcp({ home: stack.home, port: stack.bridgePort });
  await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });
  return mcp;
}

const tabsWith = (marker) => stack.panelEval(
  `chrome.tabs.query({}).then((ts) => ts.filter((t) => (t.url || t.pendingUrl || '').includes(${JSON.stringify(marker)})).length)`,
);
const tabOf = (marker) => stack.panelEval(
  `chrome.tabs.query({}).then((ts) => { const t = ts.find((x) => (x.url || x.pendingUrl || '').includes(${JSON.stringify(marker)})); return t ? { id: t.id, groupId: t.groupId, active: t.active } : null; })`,
);
/** Which BrowserZap overlay hosts a page still carries (closed shadow roots; the host attributes are visible). */
// Read through CDP's pierced DOM like session-tabs.e2e.mjs does (updated by T1b: the page-world querySelector did not
// find the hosts).
const overlayHosts = (fragment) => stack.overlays(fragment, ({ tree }) => {
  const found = new Set();
  const walk = (node) => {
    if (node.nodeType === 1) for (const k of ['note', 'handoff', 'cursor', 'control', 'approval']) if (Object.hasOwn(node.attrs, `data-browserzap-${k}`)) found.add(k);
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
  return [...found];
});
/** Press Approve on one request in the side panel, the way the person would (as scenarios.e2e.mjs does). */
async function approveInPanel(approvalId) {
  const selector = `.approval-btn[data-decision="approve"][data-approval="${approvalId}"]`;
  await until(() => stack.panelEval(`!!document.querySelector('${selector}')`), { what: 'approval prompt in side panel' });
  await stack.panelEval(`document.querySelector('${selector}').click()`);
}

async function go(mcp, path) {
  const r = await mcp.call('browser_navigate', { url: `${base}/${path}` });
  assert.equal(r.ok, true, r.summary);
  return r;
}

// ─── A7: the dispatch-time hit-check never clicks the wrong element ──────────

for (const [variant, target, decoy] of [
  ['slide', 'Choose blue', 'red'],
  ['shift', 'Choose green', 'yellow'],
  ['drawer', 'Choose green', 'drawer-action'],
]) {
  e2e(`A7: a ${variant === 'slide' ? 'sliding target' : variant === 'shift' ? 'layout shift' : 'drawer sliding over the target'} never gets a wrong click`, async (t) => {
    const mcp = await connect();
    try {
      await go(mcp, `perf1/moving.html?${variant}=1&t1=${variant}`);
      const outcomes = [];
      for (let i = 0; i < 8; i += 1) {
        const seenBefore = (await stack.pageEval(`t1=${variant}`, 'window.__clicks')).length;
        const r = await mcp.call('element_click', { target: { role: 'button', name: target }, timeoutMs: 4000 });
        // V4 (fix round 3, V3-1): a press the hit guard never saw, with no other effect, is refused as
        // POSTCONDITION_NOT_MET with `pressUnseen`. That is a correct refusal only when nothing was clicked (checked
        // below); POSTCONDITION_NOT_MET without `pressUnseen` stays a failure.
        outcomes.push(r.ok ? 'ok' : r.error?.code === 'POSTCONDITION_NOT_MET' && r.evidence?.pressUnseen === true ? 'PRESS_UNSEEN' : r.error?.code);
        // V2: per call, an ok is exactly one press on the target, and a failure pressed nothing.
        const added = (await stack.pageEval(`t1=${variant}`, 'window.__clicks')).slice(seenBefore);
        // V3: every call's outcome before the checks, so a failing call can be read.
        t.diagnostic(`${variant} call ${i}: ${outcomes.at(-1)} added ${JSON.stringify(added)} ${JSON.stringify({ via: r.evidence?.clickVia, changed: r.evidence?.domChanged, guard: r.evidence?.guardPending, unseen: r.evidence?.pressUnseen, t: r.evidence?.timings })}`);
        const want = target === 'Choose blue' ? 'blue' : 'green';
        if (r.ok) assert.deepEqual(added, [want], `call ${i} ok but the page logged ${JSON.stringify(added)}`);
        else assert.deepEqual(added, [], `call ${i} failed (${r.error?.code}) but the page logged ${JSON.stringify(added)}`);
        if (r.ok) t.diagnostic(`${variant} #${i}: ${JSON.stringify({ via: r.evidence?.clickVia, hit: r.evidence?.hitCheck ?? r.evidence?.point ?? null, moved: r.evidence?.targetMoved ?? null, changed: r.evidence?.domChanged, t: r.evidence?.timings })}`);
      }
      const clicks = await stack.pageEval(`t1=${variant}`, 'window.__clicks');
      t.diagnostic(`${variant}: outcomes ${outcomes.join(',')}; page clicks ${clicks.join(',')}`);
      assert.equal(clicks.filter((id) => id === decoy).length, 0, `never "${decoy}": ${clicks.join(',')}`);
      // Every reported success really landed on the target.
      const wanted = target === 'Choose blue' ? 'blue' : 'green';
      assert.ok(clicks.filter((id) => id === wanted).length >= outcomes.filter((o) => o === 'ok').length,
        `each ok is a click on ${wanted} (${outcomes.join(',')} vs ${clicks.join(',')})`);
      assert.ok(outcomes.every((o) => ['ok', 'TARGET_NOT_INTERACTABLE', 'TARGET_NOT_FOUND', 'TIMEOUT', 'PRESS_UNSEEN'].includes(o)), outcomes.join(','));
    } finally {
      await mcp.stop();
    }
  });
}

// ─── A8: a clipped `within` resolves; strictness stays ───────────────────────

e2e('A8: a container name clipped at 60 characters resolves by prefix, and a shared prefix is still ambiguous', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/clipped.html?t1=clip');
    const seen = await mcp.call('page_inspect', {});
    assert.equal(seen.ok, true);
    const text = JSON.stringify(seen);
    const us = text.match(/"(Quarterly infrastructure maintenance window for the America[^"]*…)"/)?.[1];
    const eu = text.match(/"(Quarterly infrastructure maintenance window for the Europ[^"]*…)"/)?.[1];
    assert.ok(us, 'page_inspect shows the American section clipped with "…"');
    assert.ok(eu, 'page_inspect shows the European sections clipped with "…"');
    const ok = await mcp.call('element_click', { target: { role: 'button', name: 'Edit', within: us } });
    assert.equal(ok.ok, true, ok.summary);
    assert.equal(await stack.pageEval('t1=clip', `document.getElementById('log').textContent`), 'edit-us');
    // Two sections share the clipped European prefix: exactly one match is still required.
    const amb = await mcp.call('element_click', { target: { role: 'button', name: 'Edit', within: eu }, timeoutMs: 1500 });
    assert.equal(amb.ok, false, 'a clipped prefix shared by two containers is not guessed');
    assert.equal(amb.error.code, 'TARGET_AMBIGUOUS', amb.summary);
    assert.equal(await stack.pageEval('t1=clip', `document.getElementById('log').textContent`), 'edit-us', 'nothing else was clicked');
  } finally {
    await mcp.stop();
  }
});

// ─── A9/A12: the change report ───────────────────────────────────────────────

e2e('A12: a click and a key press report the controls they added and removed, value-free', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/changes.html?t1=changes');
    const open = await mcp.call('element_click', { target: { role: 'button', name: 'Show more options' } });
    assert.equal(open.ok, true, open.summary);
    const added = open.evidence.changes?.added ?? [];
    assert.ok(added.some((c) => c.role === 'checkbox' && c.name === 'Include archived'), JSON.stringify(open.evidence.changes));
    assert.ok(added.some((c) => c.role === 'button' && c.name === 'Reset filters'));
    for (const c of added) {
      assert.deepEqual(Object.keys(c).sort(), ['name', 'ref', 'role'], 'ref, role and name only');
      assert.match(c.ref, /^e\d+/);
    }
    const close = await mcp.call('element_click', { target: { role: 'button', name: 'Show more options' } });
    assert.ok((close.evidence.changes?.removed ?? []).some((c) => c.name === 'Include archived'), JSON.stringify(close.evidence.changes));

    // A ref from the change report is usable at once, without page_inspect.
    const reopen = await mcp.call('element_click', { target: { role: 'button', name: 'Show more options' } });
    const box = reopen.evidence.changes.added.find((c) => c.role === 'checkbox');
    const ticked = await mcp.call('element_click', { target: { ref: box.ref } });
    assert.equal(ticked.ok, true, ticked.summary);

    assert.equal((await mcp.call('field_fill', { target: { label: 'New tag' }, value: 'urgent' })).ok, true);
    const key = await mcp.call('browser_press_key', { key: 'Enter' });
    assert.equal(key.ok, true, key.summary);
    assert.ok((key.evidence.changes?.added ?? []).some((c) => c.role === 'button' && c.name === 'Tag urgent'), JSON.stringify(key.evidence));
  } finally {
    await mcp.stop();
  }
});

// ─── A10: click variants ─────────────────────────────────────────────────────

e2e('A10: right, double and modifier clicks arrive as trusted events with the asked-for button and keys', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/variants.html?t1=variants');
    const right = await mcp.call('element_click', { target: { name: 'Probe button' }, button: 'right' });
    assert.equal(right.ok, true, right.summary);
    assert.equal(right.evidence.button, 'right');
    const dbl = await mcp.call('element_click', { target: { name: 'Probe button' }, clickCount: 2 });
    assert.equal(dbl.ok, true, dbl.summary);
    const shift = await mcp.call('element_click', { target: { name: 'Probe button' }, modifiers: ['Shift'] });
    assert.equal(shift.ok, true, shift.summary);
    const events = await stack.pageEval('t1=variants', 'window.__events');
    assert.ok(events.some((e) => e.type === 'contextmenu' && e.button === 2 && e.trusted), JSON.stringify(events));
    assert.ok(events.some((e) => e.type === 'dblclick' && e.detail === 2 && e.trusted));
    assert.ok(events.some((e) => e.type === 'click' && e.shift && e.trusted));
    assert.ok(!events.some((e) => e.type === 'click' && e.button === 2), 'a right click is not also a left click');
  } finally {
    await mcp.stop();
  }
});

e2e('A10/D-36: a ctrl-click and a middle click on a link open helper tabs; the agent stays on its main tab', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/variants.html?t1=newtab');
    const ctrl = await mcp.call('element_click', { target: { role: 'link', name: 'Helper page' }, modifiers: ['Control'] });
    assert.equal(ctrl.ok, true, ctrl.summary);
    assert.match(ctrl.page.url, /t1=newtab/, 'the main tab did not navigate');
    await until(async () => (await tabsWith('from=variants')) === 1, { what: 'the helper tab from ctrl-click' });
    const mid = await mcp.call('element_click', { target: { role: 'link', name: 'Helper page' }, button: 'middle' });
    assert.equal(mid.ok, true, mid.summary);
    await until(async () => (await tabsWith('from=variants')) === 2, { what: 'the helper tab from middle click' });
    const list = await mcp.call('browser_list_tabs', {});
    const helpers = list.tabs.filter((tb) => /from=variants/.test(tb.url));
    assert.equal(helpers.length, 2, JSON.stringify(list.tabs));
    assert.ok(helpers.every((tb) => tb.role === 'helper'), 'site-opened tabs are helpers (D-36)');
    const status = await mcp.call('page_inspect', {});
    assert.match(status.page.url, /t1=newtab/, 'the agent is still on its main tab');
    const done = await mcp.call('browser_close_tab', { all: true });
    assert.equal(done.ok, true, done.summary);
    await until(async () => (await tabsWith('from=variants')) === 0 && (await tabsWith('t1=newtab')) === 0, { what: 'all closed' });
  } finally {
    await mcp.stop();
  }
});

// ─── A4: the navigation follow (B-02) ────────────────────────────────────────

e2e('B-02: a form POST in a background tab is still followed to the new page', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/post-form.html?t1=post');
    await stack.background('t1=post');
    // A submit is a final action: it asks first (default permissions). Updated by T1b; the approval is not the claim.
    const ask = await mcp.call('element_click', { target: { role: 'button', name: 'Continue' } });
    assert.equal(ask.error?.code, 'USER_CONFIRMATION_REQUIRED', ask.summary);
    await approveInPanel(ask.approvalId);
    const r = await mcp.call('element_click', { target: { role: 'button', name: 'Continue' }, approvalId: ask.approvalId });
    assert.equal(r.ok, true, r.summary);
    assert.equal(r.evidence.navigated, true, JSON.stringify(r.evidence));
    assert.match(r.page.url, /__count/);
  } finally {
    await mcp.stop();
  }
});

// Was a todo (T1 finding, A4); fixed by a933297 (R1-04, owner N-6: a click that sent a POST is followed).
e2e('A4: a plain button that posts and then navigates 400 ms later is reported as navigated', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/post-form.html?t1=latejs');
    await stack.background('t1=latejs');
    const r = await mcp.call('element_click', { target: { role: 'button', name: 'Go to results' } });
    assert.equal(r.ok, true, r.summary);
    assert.equal(r.evidence.navigated, true, `the click returned navigated:${r.evidence.navigated} on ${r.page?.url}`);
    assert.match(r.page.url, /submit-result/);
  } finally {
    await mcp.stop();
  }
});

// ─── A14: screenshots keep the person's focus ────────────────────────────────

e2e('A14: a screenshot of a background session tab does not bring it to the front', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'bench2/click.html?t1=shot');
    await stack.background('t1=shot');
    const r = await mcp.call('screenshot_capture', {});
    assert.equal(r.ok, true, r.summary);
    assert.equal(await stack.tabActive('t1=shot'), false, `the person's tab stayed in front (${r.summary})`);
    assert.doesNotMatch(r.summary, /front/i);
    const image = r._content.find((c) => c.type === 'image');
    assert.ok(image && image.data.length > 1000, 'an image came back');
  } finally {
    await mcp.stop();
  }
});

// ─── A11: console capture survives an idle detach ────────────────────────────

e2e('A11: page_console still captures after the debugger was let go of and attached again', async (t) => {
  if (!E2E_LIMITS) {
    t.skip('needs the E2E build: the production idle detach is 300 s (DEBUGGER_IDLE_MS)');
    return;
  }
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/console.html?t1=console');
    const first = await mcp.call('page_console', {});
    assert.equal(first.ok, true, first.summary);
    assert.ok(first.entries.some((e) => e.text.includes('t1-marker-on-load')), 'messages from before the first call are replayed');
    assert.equal((await mcp.call('element_click', { target: { name: 'Write a log line' } })).ok, true);
    await until(async () => (await mcp.call('page_console', { contains: 't1-marker-click-1' })).entries.length === 1, { what: 'click 1 logged' });
    // Let the debugger go (D-35 idle detach), then act again: the action attaches again.
    await sleep(EFFECTIVE_LIMITS.DEBUGGER_IDLE_MS + 2000);
    assert.equal((await mcp.call('element_click', { target: { name: 'Write a log line' } })).ok, true);
    const after = await until(async () => {
      const r = await mcp.call('page_console', { contains: 't1-marker-click-2' });
      return r.entries.length === 1 ? r : null;
    }, { what: 'click 2 captured after the reattach', timeout: 6000 });
    assert.equal(after.ok, true);
  } finally {
    await mcp.stop();
  }
});

// ─── Dialogs during the new waits stay bounded ───────────────────────────────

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

// ─── A18/B11: browser_close_tab { all } and the shared release core ──────────

e2e('close-all: nothing open succeeds with zeros, and it is idempotent', async () => {
  const mcp = await connect();
  try {
    const empty = await mcp.call('browser_close_tab', { all: true });
    assert.equal(empty.ok, true, empty.summary);
    assert.equal(empty.finished, true);
    assert.equal(empty.closed, 0);
    await go(mcp, 'bench2/click.html?t1=idem');
    assert.equal((await mcp.call('browser_new_tab', { url: `${base}/bench2/helper.html?t1=idem-helper` })).ok, true);
    const first = await mcp.call('browser_close_tab', { all: true });
    assert.equal(first.closed, 2, first.summary);
    const again = await mcp.call('browser_close_tab', { all: true });
    assert.equal(again.ok, true);
    assert.equal(again.closed, 0);
    assert.equal(again.kept, 0);
    await until(async () => (await tabsWith('t1=idem')) === 0, { what: 'both tabs closed' });
  } finally {
    await mcp.stop();
  }
});

e2e('close-all: the main tab with no tabId finishes the task, and the next call opens a fresh group', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'bench2/click.html?t1=main1');
    const before = await tabOf('t1=main1');
    const status1 = await mcp.call('browser_status', {});
    const r = await mcp.call('browser_close_tab', {});
    assert.equal(r.ok, true, r.summary);
    assert.equal(r.finished, true, 'closing the main tab ends the task');
    await until(async () => (await tabsWith('t1=main1')) === 0, { what: 'main tab closed' });
    await go(mcp, 'bench2/click.html?t1=main2');
    const after = await tabOf('t1=main2');
    assert.notEqual(after.id, before.id);
    assert.ok(after.groupId !== -1 && after.groupId !== before.groupId, 'a new group');
    const status2 = await mcp.call('browser_status', {});
    assert.equal(status2.ok, true);
    assert.equal(JSON.stringify(status2.session?.name ?? status2.sessionName ?? null), JSON.stringify(status1.session?.name ?? status1.sessionName ?? null), 'same session name');
  } finally {
    await mcp.stop();
  }
});

e2e('close-all: a tab the person dragged out stays, with the note, and no agent overlay', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'bench2/click.html?t1=drag-main');
    assert.equal((await mcp.call('browser_new_tab', { url: `${base}/bench2/helper.html?t1=drag-out` })).ok, true);
    const helper = await tabOf('t1=drag-out');
    await stack.panelEval(`chrome.tabs.ungroup(${helper.id})`);
    const r = await mcp.call('browser_close_tab', { all: true });
    assert.equal(r.ok, true, r.summary);
    assert.equal(r.kept, 1, r.summary);
    await until(async () => (await tabsWith('t1=drag-main')) === 0, { what: 'main closed' });
    assert.equal(await tabsWith('t1=drag-out'), 1, 'the dragged-out tab stays');
    // The note is painted only on a visible tab (src/engine/note.ts), as the person would see it. Updated by T1b.
    await stack.panelEval(`chrome.tabs.update(${helper.id}, { active: true })`);
    const alive = await until(async () => { const h = await overlayHosts('t1=drag-out'); return h.includes('note') ? h : null; }, { what: 'the note', timeout: 4000 }).catch(() => null);
    t.diagnostic(`note while the agent is still connected: ${JSON.stringify(alive)}`);
    await mcp.stop();
    const hosts = alive ?? await until(async () => { const h = await overlayHosts('t1=drag-out'); return h.includes('note') ? h : null; }, { what: 'the note after the agent left', timeout: 6000 });
    assert.deepEqual(hosts, ['note'], `only the note is left: ${hosts.join(',')}`);
    await stack.closePage('t1=drag-out');
  } finally {
    await mcp.stop();
  }
});

e2e("close-all: another session's tabs are never closed", async () => {
  const a = await connect();
  const b = await connect();
  try {
    await go(a, 'bench2/click.html?t1=sess-a');
    await go(b, 'bench2/click.html?t1=sess-b');
    const r = await b.call('browser_close_tab', { all: true });
    assert.equal(r.ok, true, r.summary);
    await until(async () => (await tabsWith('t1=sess-b')) === 0, { what: "b's tab closed" });
    assert.equal(await tabsWith('t1=sess-a'), 1, "a's tab is untouched");
    const still = await a.call('element_click', { target: { name: 'Add item' } });
    assert.equal(still.ok, true, 'session a keeps working in its tab');
  } finally {
    await Promise.all([a.stop(), b.stop()]);
  }
});

e2e('close-all: a tab the person shared is kept', async () => {
  const tabId = await stack.panelEval(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/bench2/click.html?t1=shared`)}, active: true }).then((t) => t.id)`);
  await until(async () => (await stack.panelEval(`chrome.tabs.get(${tabId}).then((t) => t.status)`)) === 'complete', { what: "the person's tab" });
  const bg = (type, data = {}) => stack.panelEval(`chrome.runtime.sendMessage(${JSON.stringify({ source: 'sidepanel', type, ...data })})`);
  assert.equal((await bg('share_tab', { tabId, share: true })).ok, true);
  const mcp = await connect();
  try {
    const seen = await mcp.call('page_inspect', {});
    assert.match(seen.page.url, /t1=shared/);
    const r = await mcp.call('browser_close_tab', { all: true });
    assert.equal(r.ok, true, r.summary);
    assert.equal(r.kept, 1, r.summary);
    assert.equal(await tabsWith('t1=shared'), 1, "the person's shared tab stays");
    assert.equal(await stack.panelEval(`chrome.tabs.get(${tabId}).then((t) => t.groupId)`), -1, 'ungrouped');
  } finally {
    await mcp.stop();
    await stack.closePage('t1=shared').catch(() => {});
  }
});

e2e('close-all: a hand-off the person typed in is kept', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'form.html?t1=typed');
    const refused = await mcp.call('field_fill', { target: { label: 'Password' }, value: 'never-typed' });
    assert.equal(refused.state, 'needs_user', refused.summary);
    await until(() => stack.pageEval('t1=typed', `document.querySelector('[data-browserzap-handoff]') !== null`), { what: 'the "Your turn" card' });
    await stack.userInput('t1=typed', [{ type: 'typed-by-the-person' }]);
    // Updated by T1b: while the person has control, every agent call except pause is refused (service-worker.ts
    // controlMode gate), close-all included. That is the safe reading; PLAN.md says hand-offs "end the same way as
    // at session end", so this is listed in TEST-1.md as a question. Either way the person's tab must survive.
    // Owner decision N-7 (V2): close-all during a hand-off stays refused with USER_ACTION_REQUIRED.
    const r = await mcp.call('browser_close_tab', { all: true });
    assert.equal(r.ok, false, r.summary);
    assert.equal(r.error.code, 'USER_ACTION_REQUIRED', r.summary);
    assert.equal(await tabsWith('t1=typed'), 1, 'the tab the person was typing in stays');
    // The agent goes away while the hand-off is open: the session-end path of the same release core keeps it too.
    await mcp.stop();
    await sleep(3000);
    assert.equal(await tabsWith('t1=typed'), 1, 'still there after the session ended');
    await stack.closePage('t1=typed');
  } finally {
    await mcp.stop();
  }
});

// ─── T1b: wrong clicks under the new matching and fail-fast rules ────────────

const clicksOn = (marker) => stack.pageEval(marker, 'window.__clicks');

e2e('wrong clicks: a near-miss name fails fast and never clicks the near miss (A9)', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/wrong.html?t1=nearmiss');
    const started = Date.now();
    const r = await mcp.call('element_click', { target: { role: 'button', name: 'Sav' } });
    const ms = Date.now() - started;
    assert.equal(r.ok, false, r.summary);
    assert.equal(r.error.code, 'TARGET_NOT_FOUND', r.summary);
    assert.ok(ms < 4000, `failed after ${ms} ms (fail fast on a quiet page)`);
    const typo = await mcp.call('element_click', { target: { role: 'button', name: 'Svae draft' } });
    assert.equal(typo.ok, false, typo.summary);
    assert.deepEqual(await clicksOn('t1=nearmiss'), [], 'neither Save nor Save draft was clicked');
  } finally {
    await mcp.stop();
  }
});

e2e('wrong clicks: a clipped name shared by two controls is ambiguous; a unique clipped name clicks only its own', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/wrong.html?t1=clipname');
    const amb = await mcp.call('element_click', { target: { role: 'button', name: 'Open the quarterly report for the …' } });
    assert.equal(amb.ok, false, amb.summary);
    assert.equal(amb.error.code, 'TARGET_AMBIGUOUS', amb.summary);
    assert.deepEqual(await clicksOn('t1=clipname'), [], 'nothing clicked on ambiguity');
    const one = await mcp.call('element_click', { target: { role: 'button', name: 'Open the quarterly report for the North…' } });
    assert.equal(one.ok, true, one.summary);
    assert.deepEqual(await clicksOn('t1=clipname'), ['north']);
    // A short clipped prefix is not a wildcard (A8: prefix match needs >= 12 characters before the ellipsis).
    const short = await mcp.call('element_click', { target: { role: 'button', name: 'Sa…' }, timeoutMs: 1500 });
    assert.equal(short.ok, false, short.summary);
    assert.deepEqual(await clicksOn('t1=clipname'), ['north'], 'the short prefix clicked nothing');
  } finally {
    await mcp.stop();
  }
});

e2e('wrong clicks: a target under an invisible overlay is refused, and the overlay never receives the click (A7)', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/wrong.html?t1=shield');
    const r = await mcp.call('element_click', { target: { role: 'button', name: 'Publish now' }, timeoutMs: 2500 });
    assert.equal(r.ok, false, `clicked through a cover: ${r.summary}`);
    assert.ok(['TARGET_NOT_INTERACTABLE', 'TIMEOUT'].includes(r.error.code), `${r.error.code}: ${r.summary}`);
    assert.deepEqual(await clicksOn('t1=shield'), [], 'neither the shield nor the button got a click');
  } finally {
    await mcp.stop();
  }
});

e2e('wrong clicks: a ref whose element was replaced in place never clicks the replacement', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/wrong.html?t1=swap');
    const snap = await mcp.call('page_inspect', { includeText: false });
    const archiveRef = snap.snapshot.elements.find((e) => e.name === 'Archive')?.ref;
    assert.ok(archiveRef, 'Archive has a ref');
    assert.equal((await mcp.call('element_click', { target: { role: 'button', name: 'Swap in place' } })).ok, true);
    const stale = await mcp.call('element_click', { target: { ref: archiveRef }, timeoutMs: 1500 });
    assert.equal(stale.ok, false, `the old ref clicked something: ${stale.summary}`);
    assert.deepEqual(await clicksOn('t1=swap'), ['do-swap'], 'Delete forever was never clicked');
  } finally {
    await mcp.stop();
  }
});

// ─── T1b: close-all never touches the person's own tabs ──────────────────────

e2e("close-all: the person's own unrelated tab, and a tab of theirs the agent named, stay open", async () => {
  const personTab = await stack.panelEval(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/bench2/click.html?t1=persons-own`)}, active: false }).then((t) => t.id)`);
  await until(async () => (await stack.panelEval(`chrome.tabs.get(${personTab}).then((t) => t.status)`)) === 'complete', { what: "the person's tab" });
  const mcp = await connect();
  try {
    await go(mcp, 'bench2/click.html?t1=own-main');
    assert.equal((await mcp.call('browser_new_tab', { url: `${base}/bench2/helper.html?t1=own-helper` })).ok, true);
    // An agent that names the person's tab by id is refused, by close and by close-all alike.
    const named = await mcp.call('browser_close_tab', { tabId: personTab });
    assert.equal(named.ok, false, named.summary);
    const r = await mcp.call('browser_close_tab', { all: true });
    assert.equal(r.ok, true, r.summary);
    assert.equal(r.closed, 2, r.summary);
    assert.equal(r.kept, 0, r.summary);
    await until(async () => (await tabsWith('t1=own-main')) === 0 && (await tabsWith('t1=own-helper')) === 0, { what: 'session tabs closed' });
    assert.equal(await tabsWith('t1=persons-own'), 1, "the person's tab is still open");
    assert.equal(await stack.panelEval(`chrome.tabs.get(${personTab}).then((t) => t.groupId)`), -1, 'and not grouped');
  } finally {
    await mcp.stop();
    await stack.closePage('t1=persons-own').catch(() => {});
  }
});

e2e('close: a plain browser_close_tab while working in a tab the person shared does not close it', async () => {
  const tabId = await stack.panelEval(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/bench2/click.html?t1=shared-plain`)}, active: true }).then((t) => t.id)`);
  await until(async () => (await stack.panelEval(`chrome.tabs.get(${tabId}).then((t) => t.status)`)) === 'complete', { what: "the person's tab" });
  const bg = (type, data = {}) => stack.panelEval(`chrome.runtime.sendMessage(${JSON.stringify({ source: 'sidepanel', type, ...data })})`);
  assert.equal((await bg('share_tab', { tabId, share: true })).ok, true);
  const mcp = await connect();
  try {
    const seen = await mcp.call('page_inspect', {});
    assert.match(seen.page.url, /t1=shared-plain/);
    const r = await mcp.call('browser_close_tab', {});
    await sleep(500);
    assert.equal(await tabsWith('t1=shared-plain'), 1, `the person's shared tab was closed: ${r.summary}`);
  } finally {
    await mcp.stop();
    await stack.closePage('t1=shared-plain').catch(() => {});
  }
});

// ─── V2: claims of fix round 1 that need a real browser ──────────────────────

e2e('V2 R1-04/N-6: a GET-only SPA click still skips the navigation follow', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'bench2/spa.html?v2=spa');
    const started = Date.now();
    const r = await mcp.call('element_click', { target: { role: 'button', name: 'Load details' } });
    const ms = Date.now() - started;
    assert.equal(r.ok, true, r.summary);
    assert.equal(r.evidence.navigated, false);
    assert.equal(r.evidence.timings?.follow, undefined, `no follow ran: ${JSON.stringify(r.evidence.timings)}`);
    // The proof is `timings.follow` being absent (above). The time bound only catches a long wait, and it has to leave
    // room for a loaded machine: it failed at 1,622 ms in the 0.9.2 release run (wave 2, A1). A follow adds 1.2 s or more.
    assert.ok(ms < 2500, `returned after ${ms} ms`);
  } finally {
    await mcp.stop();
  }
});

e2e('V2 R1-03: a click on a 5 000-control page does not wait out the 500 ms conclude, and SITE_ERROR is still found', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'v2/large-error.html?v2=large');
    const concludes = [];
    for (const name of ['Count once', 'Edit row 2400', 'Edit row 1200', 'Count once', 'Edit row 7']) {
      const r = await mcp.call('element_click', { target: { role: 'button', name } });
      assert.equal(r.ok, true, r.summary);
      concludes.push(r.evidence.timings?.conclude);
    }
    t.diagnostic(`conclude ms: ${concludes.join(',')}`);
    assert.ok(concludes.every((ms) => typeof ms === 'number' && ms < 450), `conclude stays under its 500 ms bound: ${concludes.join(',')}`);
    const broken = await mcp.call('element_click', { target: { role: 'button', name: 'Break the app' } });
    t.diagnostic(`break: ${broken.error?.code ?? 'ok'} ${JSON.stringify(broken.evidence?.timings ?? {})}`);
    assert.equal(broken.ok, false, broken.summary);
    assert.equal(broken.error.code, 'SITE_ERROR', broken.summary);
    assert.deepEqual((await stack.pageEval('v2=large', 'window.__clicks')).filter((c) => c === 'break'), ['break'], 'clicked once');
  } finally {
    await mcp.stop();
  }
});

e2e('V2 R1-05: the hit guard never refuses a label, a click proxy, a shadow-root button, an icon inside a button, or a button under the Stop pill', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'v2/guard.html?v2=guard');
    const cases = [
      [{ role: 'checkbox', name: 'Show hints' }, 'terms:true'],
      [{ role: 'checkbox', name: 'Dark mode' }, 'dark:true'],
      [{ role: 'checkbox', name: 'Compact rows' }, 'news:true'],
      [{ role: 'button', name: 'Save draft' }, 'icon-btn'],
      [{ role: 'button', name: 'Shadow save' }, 'shadow'],
      [{ role: 'button', name: 'Under the pill' }, 'under-pill'],
    ];
    for (const [target, expected] of cases) {
      if (target.name === 'Under the pill') {
        const hosts = await overlayHosts('v2=guard');
        t.diagnostic(`overlays on the page: ${hosts.join(',')}`);
        assert.ok(hosts.includes('control'), 'the Stop pill is drawn, so the last case really presses under it');
      }
      const before = (await stack.pageEval('v2=guard', 'window.__clicks')).length;
      const r = await mcp.call('element_click', { target });
      const added = (await stack.pageEval('v2=guard', 'window.__clicks')).slice(before);
      t.diagnostic(`${target.name}: ${r.ok ? 'ok' : r.error?.code} ${JSON.stringify(added)} ${r.ok ? '' : r.summary}`);
      assert.equal(r.ok, true, `${target.name}: ${r.summary}`);
      assert.deepEqual(added, [expected], `${target.name} pressed exactly once`);
    }
  } finally {
    await mcp.stop();
  }
});

e2e('V2 R1-08: close-all while a call is in flight cancels it, and a tab opened during the finish is never orphaned', async (t) => {
  for (let round = 0; round < 3; round += 1) {
    const mcp = await connect();
    try {
      await go(mcp, `bench2/click.html?v2=fin${round}`);
      assert.equal((await mcp.call('browser_new_tab', { url: `${base}/bench2/helper.html?v2=fin${round}-helper` })).ok, true);
      const slow = mcp.call('element_click', { target: { role: 'button', name: 'Never appears' }, timeoutMs: 12000 });
      await sleep(400);
      const started = Date.now();
      const finish = mcp.call('browser_close_tab', { all: true });
      await sleep(20);
      const late = mcp.call('browser_new_tab', { url: `${base}/bench2/helper.html?v2=fin${round}-late` });
      const [s, f, l] = await Promise.all([slow, finish, late]);
      t.diagnostic(`round ${round}: slow ${s.ok ? 'ok' : s.error?.code} after ${Date.now() - started} ms; finish closed ${f.closed} kept ${f.kept}; late ${l.ok ? 'ok' : l.error?.code}`);
      assert.equal(f.ok, true, f.summary);
      assert.equal(f.finished, true);
      assert.equal(s.ok, false, 'the in-flight click did not succeed');
      assert.ok(['CANCELLED', 'TARGET_NOT_FOUND'].includes(s.error?.code), s.summary);
      assert.ok(Date.now() - started < 8000, 'the in-flight call ended with the finish, not at its own 12 s bound');
      await until(async () => (await tabsWith(`v2=fin${round}-helper`)) === 0, { what: 'helper closed by the finish' });
      // The tab opened during the finish belongs to the next task, so the next finish closes it.
      const again = await mcp.call('browser_close_tab', { all: true });
      assert.equal(again.ok, true, again.summary);
      await until(async () => (await tabsWith(`v2=fin${round}`)) === 0, { what: 'no tab of this session left open (no orphan)' });
    } finally {
      await mcp.stop();
    }
  }
});

e2e('V2 R1-15: a button whose value is changed by script is found by its new name right after a cached lookup', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'v2/value-name.html?v2=value');
    const first = await mcp.call('element_click', { target: { role: 'button', name: 'Start timer' } });
    assert.equal(first.ok, true, first.summary);
    await stack.pageEval('v2=value', "document.getElementById('toggle').value = 'Stop timer'");
    const second = await mcp.call('element_click', { target: { role: 'button', name: 'Stop timer' }, timeoutMs: 2000 });
    assert.equal(second.ok, true, second.summary);
    const stale = await mcp.call('element_click', { target: { role: 'button', name: 'Start timer' }, timeoutMs: 1000 });
    assert.equal(stale.ok, false, 'the old name no longer matches');
    assert.deepEqual(await stack.pageEval('v2=value', 'window.__clicks'), ['Start timer', 'Stop timer']);
  } finally {
    await mcp.stop();
  }
});
