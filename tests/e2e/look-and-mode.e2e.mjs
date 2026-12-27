/**
 * The two looks and the two modes, in real Chromium (0.9.3).
 *
 *   npm run build:e2e && node scripts/run-tests.mjs tests/e2e look-and-mode.e2e.mjs --test-concurrency=1 --e2e-limits
 *
 * Looks: the approval card is light on a light page and dark on a dark one, a choice of Light or Dark wins, and the side
 * panel, Settings and the bypass question follow the same choice.
 * Modes (D-0.10-3): an agent may start its task in default or bypass mode. Bypass needs the person's trusted click in a
 * window of BrowserZap's own; after the first page call the agent can change nothing, and the person's switch ends it.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startStack, startMcp, until } from './harness.mjs';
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
  mcp = await agent();
});

test.after(async () => {
  if (mcp) await mcp.stop();
  if (stack && !stack.skip) await stack.stop();
});

/** A new agent connection: its own session, so its own task and its own choice of mode. */
async function agent() {
  const started = startMcp({ home: stack.home, port: stack.bridgePort });
  await until(() => started.stderr().includes('session_registered'), { what: 'MCP session' });
  return started;
}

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

const chooseLook = (look) => stack.panelEval(`chrome.storage.local.set({ bz_theme: '${look}' })`);
const personSwitch = (enabled) => stack.panelEval(`chrome.runtime.sendMessage({ source: 'sidepanel', type: 'set_bypass_mode', enabled: ${enabled} })`);
const badge = () => stack.panelEval(`chrome.tabs.query({ url: '*://*/look.html*' }).then((t) => chrome.action.getBadgeText({ tabId: t[0].id }))`);
/** What a page of the extension shows as its background, whatever the look is called. */
const background = (fragment) => stack.pageEval(fragment, 'getComputedStyle(document.body).backgroundColor');
const LIGHT = 'rgb(250, 250, 250)';
const DARK = 'rgb(13, 13, 13)';

function findNode(node, match) {
  if (match(node)) return node;
  for (const child of node.children) {
    const found = findNode(child, match);
    if (found) return found;
  }
  return null;
}

const wordsOf = (node) => node.value + node.children.map(wordsOf).join('');

/** A part BrowserZap drew that says `words`: its look, its background as painted, its text and where it is. */
function drawn(attribute, words) {
  return stack.overlays('look.html', async ({ tree, call }) => {
    const host = findNode(tree, (node) => Object.hasOwn(node.attrs, attribute));
    const part = host && findNode(host, (node) => Object.hasOwn(node.attrs, 'data-bz-look') && wordsOf(node).includes(words));
    if (!part) return null;
    return call(part.backendNodeId, `function () {
      const { left, top, right, bottom } = this.getBoundingClientRect();
      return { look: this.getAttribute('data-bz-look'), background: getComputedStyle(this).backgroundColor, text: this.textContent,
        box: { left, top, right, bottom } };
    }`);
  });
}
const card = () => drawn('data-browserzap-approve', 'Needs your approval');

async function askOn(query) {
  assert.equal((await mcp.call('browser_navigate', { url: `${base}/look.html${query}` })).ok, true);
  const asked = await mcp.call('element_click', { target: { name: 'Delete order' } });
  assert.equal(asked.error?.code, 'USER_CONFIRMATION_REQUIRED', asked.summary);
  return until(card, { what: 'the approval card' });
}

e2e('the approval card is light on a light page and dark on a dark one, also when the page writes its colours in oklch', async () => {
  const light = await askOn('');
  assert.equal(light.look, 'light');
  assert.equal(light.background, 'rgb(255, 255, 255)');
  assert.match(light.text, /Needs your approval/);
  assert.match(light.text, /Click “Delete order”/);
  const dark = await askOn('?dark');
  assert.equal(dark.look, 'dark');
  assert.equal(dark.background, 'rgb(23, 23, 23)');
  // The Stop pill stands on the bare window under a body that is shorter than it: that is painted dark too.
  assert.equal((await drawn('data-browserzap-control', 'BrowserZap')).look, 'dark');
  // In a low window the card finds a place that leaves the pill free.
  await stack.withViewport('look.html', 900, 520, () => until(async () => {
    const [a, b] = [(await card()).box, (await drawn('data-browserzap-control', 'BrowserZap')).box];
    return b.top >= a.bottom || b.left >= a.right || b.right <= a.left;
  }, { timeout: 3000, what: 'a card beside the Stop pill, not on it' }));
});

e2e('"Your turn" keeps clear of the field the person has to fill: at the top when that field is at the bottom', async () => {
  assert.equal((await mcp.call('browser_navigate', { url: `${base}/look.html` })).ok, true);
  await stack.pageEval('look.html', `document.body.insertAdjacentHTML('beforeend',
    '<label id="low" style="position:fixed;bottom:40px;left:calc(50% - 120px)">Password <input id="pw" type="password"></label>')`);
  assert.equal((await mcp.call('field_fill', { target: { label: 'Password' }, value: 'not-used' })).error?.code, 'USER_ACTION_REQUIRED');
  const turn = () => drawn('data-browserzap-handoff', 'Your turn');
  const field = () => stack.pageEval('look.html', `(() => { const { left, top, right, bottom } = document.getElementById('pw').getBoundingClientRect(); return { left, top, right, bottom }; })()`);
  const apart = (a, b) => b.top >= a.bottom || b.bottom <= a.top || b.left >= a.right || b.right <= a.left;
  const high = await until(turn, { what: 'the "Your turn" card' });
  assert.ok(apart(high.box, await field()), `the card covers the field: ${JSON.stringify([high.box, await field()])}`);
  assert.ok(high.box.top < 60, 'it moved to the top');
  // The field is elsewhere now: the card goes back to its usual place.
  await stack.pageEval('look.html', `document.getElementById('low').style.cssText = 'position:fixed;top:60px;left:40px'; dispatchEvent(new Event('resize'))`);
  const usual = await until(async () => { const now = await turn(); return now && now.box.top > 200 ? now : null; }, { what: 'the card at the bottom again' });
  assert.ok(apart(usual.box, await field()));
  await stack.panelEval(`document.querySelector('.user-done-btn').click()`);
  await until(async () => (await turn()) === null, { what: 'the hand-off to end' });
});

e2e('a choice of Light or Dark wins everywhere at once: the card already up, the side panel and Settings', async () => {
  const settings = await stack.panelEval(`chrome.tabs.create({ url: 'settings.html', active: false }).then((t) => t.id)`);
  try {
    await askOn('');
    await until(() => stack.pageEval('settings.html', `Boolean(document.getElementById('theme-choice'))`), { what: 'the Settings page' });
    for (const [look, expected] of [['dark', DARK], ['light', LIGHT]]) {
      await chooseLook(look);
      await until(async () => (await card())?.look === look, { what: `the ${look} card` });
      await until(async () => await background('sidepanel.html') === expected && await background('settings.html') === expected,
        { what: `the ${look} pages` });
    }
    // The header's button goes to the other look with one press.
    await stack.userInput('sidepanel.html', [{ click: '#theme-btn' }]);
    await until(async () => await background('sidepanel.html') === DARK, { what: 'the dark side panel' });
    assert.equal(await stack.panelEval(`chrome.storage.local.get('bz_theme').then((s) => s.bz_theme)`), 'dark');
  } finally {
    await chooseLook('auto');
    await stack.panelEval(`chrome.tabs.remove(${settings})`);
  }
});

e2e('bypass mode: the person says yes in BrowserZap\'s own window, the task runs without questions, and only the person ends it', async () => {
  await mcp.stop();
  mcp = await agent();
  const asked = await mcp.call('browser_set_mode', { mode: 'bypass' });
  assert.equal(asked.error?.code, 'USER_CONFIRMATION_REQUIRED', asked.summary);
  assert.match(asked.nextAction, /browser_set_mode again/);
  await until(() => stack.pageEval('mode.html', `document.getElementById('mode-bypass-btn')?.disabled === false`), { what: 'the question' });
  assert.match(await stack.pageEval('mode.html', 'document.body.innerText'), /Payments still ask you/);
  // A script's click (isTrusted false) answers nothing.
  await stack.pageEval('mode.html', `document.getElementById('mode-bypass-btn').click()`);
  assert.equal((await mcp.call('browser_status')).session?.mode, 'default');
  const again = mcp.call('browser_set_mode', { mode: 'bypass' });
  await stack.userInput('mode.html', [{ click: '#mode-bypass-btn' }]).catch((err) => {
    // The window closes with the click, sometimes before the last mouse event is answered.
    if (!/closed|detached|not found|No session/i.test(err.message)) throw err;
  });
  const granted = await again;
  assert.equal(granted.ok, true, granted.summary);
  assert.equal(granted.mode, 'bypass');

  assert.equal((await mcp.call('browser_navigate', { url: `${base}/look.html` })).ok, true);
  const done = await mcp.call('element_click', { target: { name: 'Delete order' } });
  assert.equal(done.ok, true, done.summary);
  assert.match(done.summary, /Allowed by bypass mode/);
  assert.deepEqual(await stack.pageEval('look.html', 'window.__log'), ['deleted']);
  assert.equal(await badge(), 'ALL');
  assert.equal(await stack.panelEval(`document.getElementById('mode-pill').textContent`), 'Bypass mode');

  // Another agent is not covered by this yes.
  const other = await agent();
  try {
    assert.equal((await other.call('browser_status')).session?.mode, 'default');
  } finally {
    await other.stop();
  }

  // Mid-task the agent can change nothing, not even back.
  const back = await mcp.call('browser_set_mode', { mode: 'default' });
  assert.equal(back.error?.code, 'PERMISSION_REQUIRED', back.summary);

  // The person can, from the side panel.
  await stack.userInput('sidepanel.html', [{ click: '#bypass-off-btn' }]);
  await until(() => stack.panelEval(`document.getElementById('mode-pill').textContent === 'Default mode'`), { what: 'default mode in the panel' });
  const asks = await mcp.call('element_click', { target: { name: 'Delete order' } });
  assert.equal(asks.error?.code, 'USER_CONFIRMATION_REQUIRED', asks.summary);
  const retry = await mcp.call('browser_set_mode', { mode: 'bypass' });
  assert.equal(retry.error?.code, 'PERMISSION_REQUIRED', 'and the agent cannot take it back');
});

e2e('closing the question is a no, and that agent does not get to ask again', async () => {
  const asker = await agent();
  try {
    const asked = asker.call('browser_set_mode', { mode: 'bypass' });
    await until(() => stack.pageEval('mode.html', `Boolean(document.getElementById('mode-default-btn'))`).catch(() => false), { what: 'the question' });
    await stack.closePage('mode.html');
    const refused = await asked;
    assert.equal(refused.error?.code, 'PERMISSION_REQUIRED', refused.summary);
    assert.equal((await asker.call('browser_set_mode', { mode: 'bypass' })).error?.code, 'PERMISSION_REQUIRED');
    await assert.rejects(stack.pageEval('mode.html', '1'), /no page matching/, 'no second window');
  } finally {
    await asker.stop();
  }
});

e2e('an agent that starts in default mode is asked for approval even while the person\'s own bypass switch is on', async () => {
  const careful = await agent();
  await personSwitch(true);
  try {
    assert.equal((await careful.call('browser_set_mode', { mode: 'default' })).mode, 'default');
    assert.equal((await careful.call('browser_navigate', { url: `${base}/look.html?careful` })).ok, true);
    const asked = await careful.call('element_click', { target: { name: 'Delete order' } });
    assert.equal(asked.error?.code, 'USER_CONFIRMATION_REQUIRED', asked.summary);
  } finally {
    await personSwitch(false);
    await careful.stop();
  }
});
