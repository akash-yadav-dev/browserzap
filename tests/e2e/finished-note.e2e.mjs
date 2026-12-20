/**
 * The "the agent finished, this tab is yours" note on tabs the agent leaves behind (R2-03, 0.9.3): a helper tab the
 * person dragged out of the group, a tab the person shared, and a hand-off tab the person typed in keep the note after
 * close-all or when the agent goes away, with no agent overlay left on them.
 *
 *   npm run build:e2e && node scripts/run-tests.mjs tests/e2e finished-note.e2e.mjs --test-concurrency=1 --e2e-limits
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startStack, startMcp, until, sleep } from './harness.mjs';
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

async function go(mcp, path) {
  const r = await mcp.call('browser_navigate', { url: `${base}/${path}` });
  assert.equal(r.ok, true, r.summary);
  return r;
}

const tabOf = (marker) => stack.panelEval(
  `chrome.tabs.query({}).then((ts) => { const t = ts.find((x) => (x.url || x.pendingUrl || '').includes(${JSON.stringify(marker)})); return t ? { id: t.id, groupId: t.groupId, active: t.active } : null; })`,
);
const tabsWith = (marker) => stack.panelEval(
  `chrome.tabs.query({}).then((ts) => ts.filter((t) => (t.url || t.pendingUrl || '').includes(${JSON.stringify(marker)})).length)`,
);
const overlayHosts = (fragment) => stack.overlays(fragment, ({ tree }) => {
  const found = new Set();
  const walk = (node) => {
    if (node.nodeType === 1) for (const k of ['note', 'handoff', 'cursor', 'control', 'approval']) if (Object.hasOwn(node.attrs, `data-browserzap-${k}`)) found.add(k);
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
  return [...found];
});

// ─── R2-03: the finished note on kept tabs ───────────────────────────────────

for (let run = 1; run <= 5; run += 1) {
  e2e(`R2-03: a helper tab the person dragged out gets the finished note (run ${run}/5)`, async (t) => {
    const mcp = await connect();
    const marker = `v3=dragout${run}`;
    try {
      await go(mcp, `bench2/click.html?v3=dragmain${run}`);
      assert.equal((await mcp.call('browser_new_tab', { url: `${base}/bench2/helper.html?${marker}` })).ok, true);
      const helper = await tabOf(marker);
      await until(async () => (await stack.panelEval(`chrome.tabs.get(${helper.id}).then((t) => t.status)`)) === 'complete', { what: 'helper loaded' });
      await stack.panelEval(`chrome.tabs.ungroup(${helper.id})`);
      const r = await mcp.call('browser_close_tab', { all: true });
      assert.equal(r.ok, true, r.summary);
      assert.equal(r.kept, 1, r.summary);
      await stack.panelEval(`chrome.tabs.update(${helper.id}, { active: true })`);
      const hosts = await until(async () => { const h = await overlayHosts(marker); return h.includes('note') ? h : null; }, { what: 'the finished note', timeout: 4000 }).catch(() => null);
      t.diagnostic(`hosts: ${JSON.stringify(hosts)}`);
      assert.ok(hosts, 'the dragged-out tab shows the finished note while the agent is still connected');
      assert.deepEqual(hosts, ['note'], `only the note: ${hosts.join(',')}`);
    } finally {
      await mcp.stop();
      await stack.closePage(marker).catch(() => {});
    }
  });
}

e2e('R2-03: a tab the person shared keeps the finished note after close-all', async (t) => {
  const tabId = await stack.panelEval(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/bench2/click.html?v3=shared`)}, active: true }).then((t) => t.id)`);
  await until(async () => (await stack.panelEval(`chrome.tabs.get(${tabId}).then((t) => t.status)`)) === 'complete', { what: "the person's tab" });
  const bg = (type, data = {}) => stack.panelEval(`chrome.runtime.sendMessage(${JSON.stringify({ source: 'sidepanel', type, ...data })})`);
  assert.equal((await bg('share_tab', { tabId, share: true })).ok, true);
  const mcp = await connect();
  try {
    assert.equal((await mcp.call('element_click', { target: { name: 'Add item' } })).ok, true);
    const r = await mcp.call('browser_close_tab', { all: true });
    assert.equal(r.ok, true, r.summary);
    assert.equal(r.kept, 1, r.summary);
    await stack.panelEval(`chrome.tabs.update(${tabId}, { active: true })`);
    // The cursor and the Stop pill fade out before their hosts go: wait for the note alone.
    let last = null;
    const hosts = await until(async () => { last = await overlayHosts('v3=shared'); return last.length === 1 && last[0] === 'note' ? last : null; }, { what: 'the finished note alone', timeout: 6000 }).catch(() => null);
    t.diagnostic(`hosts: ${JSON.stringify(hosts ?? last)}`);
    assert.ok(hosts, `the shared tab shows the finished note and no agent overlay (last: ${JSON.stringify(last)})`);
  } finally {
    await mcp.stop();
    await stack.closePage('v3=shared').catch(() => {});
  }
});

e2e('R2-03: a hand-off tab the person typed in keeps the finished note when the agent goes away', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'form.html?v3=typed');
    const refused = await mcp.call('field_fill', { target: { label: 'Password' }, value: 'never-typed' });
    assert.equal(refused.state, 'needs_user', refused.summary);
    await until(() => stack.pageEval('v3=typed', `document.querySelector('[data-browserzap-handoff]') !== null`), { what: 'the "Your turn" card' });
    await stack.userInput('v3=typed', [{ type: 'typed-by-the-person' }]);
    await mcp.stop();
    await until(async () => (await tabsWith('v3=typed')) === 1, { what: 'the typed tab kept' });
    await stack.activate('v3=typed');
    const hosts = await until(async () => { const h = await overlayHosts('v3=typed'); return h.includes('note') && !h.includes('handoff') ? h : null; }, { what: 'the finished note and no hand-off card', timeout: 8000 }).catch(() => null);
    t.diagnostic(`hosts: ${JSON.stringify(hosts)}`);
    assert.ok(hosts, 'the kept hand-off tab shows the finished note');
    assert.equal(await stack.pageEval('v3=typed', `document.getElementById('password').value`), 'typed-by-the-person', 'the person\'s text stays');
  } finally {
    await mcp.stop();
    await stack.closePage('v3=typed').catch(() => {});
  }
});

/** True when the BrowserZap engine is already in that tab's isolated world (read without injecting it). */
const hasEngine = (marker) => stack.panelEval(`(async () => {
  const tabs = await chrome.tabs.query({});
  const tab = tabs.find((x) => (x.url || '').includes(${JSON.stringify(marker)}));
  if (!tab) throw new Error('no tab ${marker}');
  const [frame] = await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, func: () => !!globalThis.__browserzapEngine });
  return frame.result;
})()`);

/** The text of every "agent finished" note host on the page, read inside its closed shadow root. */
const notes = (fragment) => stack.overlays(fragment, ({ tree }) => {
  const found = [];
  const walk = (node) => {
    if (node.nodeType === 1 && Object.hasOwn(node.attrs, 'data-browserzap-note')) { found.push(node); return; }
    for (const child of node.children) walk(child);
  };
  walk(tree);
  return found.map((host) => (function collect(node) {
    if (node.nodeType === 3) return node.value;
    return node.children.map(collect).join(' ');
  })(host).replace(/\s+/g, ' ').trim());
});

// ─── C3: the finished note on kept tabs with no engine ───────────────────────

e2e('C3: a helper tab nobody inspected (no engine in it), dragged out by the person, shows exactly one finished note after close-all, and keeps it', async (t) => {
  for (let run = 1; run <= 3; run += 1) {
    const mcp = await connect();
    const marker = `c3=drag${run}`;
    try {
      await go(mcp, `bench2/click.html?c3=dragmain${run}`);
      assert.equal((await mcp.call('browser_new_tab', { url: `${base}/bench2/helper.html?${marker}` })).ok, true);
      const helper = await tabOf(marker);
      await until(async () => (await stack.panelEval(`chrome.tabs.get(${helper.id}).then((x) => x.status)`)) === 'complete', { what: 'helper loaded' });
      const engine = await hasEngine(marker);
      t.diagnostic(`run ${run}: engine in the helper before the finish: ${engine}`);
      await stack.panelEval(`chrome.tabs.ungroup(${helper.id})`);
      const r = await mcp.call('browser_close_tab', { all: true });
      assert.equal(r.ok, true, r.summary);
      assert.equal(r.kept, 1, r.summary);
      assert.deepEqual(r.keptTabIds, [helper.id]);
      await stack.panelEval(`chrome.tabs.update(${helper.id}, { active: true })`);
      const shown = await until(async () => { const n = await notes(marker); return n.length ? n : null; }, { what: 'the finished note', timeout: 5000 });
      assert.equal(shown.length, 1, `exactly one note host: ${JSON.stringify(shown)}`);
      assert.match(shown[0], /agent finished/i);
      assert.match(shown[0], /this tab is yours/i);
      // And it stays: nothing queued behind the show takes it down again.
      await sleep(1500);
      assert.equal((await notes(marker)).length, 1, 'the note is still there 1.5 s later');
    } finally {
      await mcp.stop();
      await stack.closePage(marker).catch(() => {});
      await stack.closePage(`c3=dragmain${run}`).catch(() => {});
    }
  }
});

e2e('C3: a tab the person shared and the agent never touched (no engine in it) shows the finished note after close-all', async (t) => {
  const marker = 'c3=shared';
  const tabId = await stack.panelEval(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/bench2/helper.html?${marker}`)}, active: true }).then((x) => x.id)`);
  await until(async () => (await stack.panelEval(`chrome.tabs.get(${tabId}).then((x) => x.status)`)) === 'complete', { what: "the person's tab" });
  const bg = (type, data = {}) => stack.panelEval(`chrome.runtime.sendMessage(${JSON.stringify({ source: 'sidepanel', type, ...data })})`);
  assert.equal((await bg('share_tab', { tabId, share: true })).ok, true);
  const mcp = await connect();
  try {
    await go(mcp, 'bench2/click.html?c3=sharedmain');
    t.diagnostic(`engine in the shared tab before the finish: ${await hasEngine(marker)}`);
    const r = await mcp.call('browser_close_tab', { all: true });
    assert.equal(r.ok, true, r.summary);
    assert.ok(r.keptTabIds.includes(tabId), `the shared tab is kept: ${JSON.stringify(r.keptTabIds)}`);
    await stack.panelEval(`chrome.tabs.update(${tabId}, { active: true })`);
    const shown = await until(async () => { const n = await notes(marker); return n.length ? n : null; }, { what: 'the finished note on the shared tab', timeout: 6000 });
    assert.equal(shown.length, 1, JSON.stringify(shown));
    assert.match(shown[0], /this tab is yours/i);
    await sleep(1200);
    assert.equal((await notes(marker)).length, 1, 'still there');
  } finally {
    await mcp.stop();
    await stack.closePage(marker).catch(() => {});
    await stack.closePage('c3=sharedmain').catch(() => {});
  }
});

e2e('C3: the same dragged-out helper at SESSION END (not close-all) gets the note too', async (t) => {
  const mcp = await connect();
  const marker = 'c3=endhelper';
  try {
    await go(mcp, 'bench2/click.html?c3=endmain');
    assert.equal((await mcp.call('browser_new_tab', { url: `${base}/bench2/helper.html?${marker}` })).ok, true);
    const helper = await tabOf(marker);
    await until(async () => (await stack.panelEval(`chrome.tabs.get(${helper.id}).then((x) => x.status)`)) === 'complete', { what: 'helper loaded' });
    t.diagnostic(`engine in the helper before the end: ${await hasEngine(marker)}`);
    await stack.panelEval(`chrome.tabs.ungroup(${helper.id})`);
    await mcp.stop();
    await stack.panelEval(`chrome.tabs.update(${helper.id}, { active: true })`);
    const shown = await until(async () => { const n = await notes(marker); return n.length ? n : null; }, { what: 'the finished note after session end', timeout: 8000 });
    assert.equal(shown.length, 1, JSON.stringify(shown));
    assert.match(shown[0], /this tab is yours/i);
    assert.equal(await tabsWith(marker), 1, 'a tab the person took is never closed');
  } finally {
    await mcp.stop();
    await stack.closePage(marker).catch(() => {});
    await stack.closePage('c3=endmain').catch(() => {});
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
