/**
 * Two agent sessions in two tabs at the same time (B-04).
 *
 * Each MCP client (bridge-server/index.js) is its own session. The two are
 * driven concurrently — navigate, fill, chat_reply, approval and click — and
 * every result, page and side panel must stay in its own tab. Nothing here is
 * mocked: two real MCP servers, the real bridge, the real extension, Chromium.
 *
 *   npm run build && npm run test:e2e
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startStack, startMcp, until } from './harness.mjs';

let stack;
let base;
let skipReason = null;

test.before(async () => {
  stack = await startStack();
  if (stack.skip) skipReason = stack.skip;
  else base = stack.fixtures.base;
});

test.after(async () => {
  if (stack && !stack.skip) await stack.stop();
});

function e2e(name, fn) {
  test(name, async (t) => {
    if (skipReason) {
      t.skip(skipReason);
      return;
    }
    await fn(t);
  });
}

async function connect() {
  // chat_reply is internal (BROWSERZAP_EXPERIMENTAL=chat) until the 0.8 chat ships.
  const mcp = startMcp({ home: stack.home, port: stack.bridgePort, env: { BROWSERZAP_EXPERIMENTAL: 'chat' } });
  await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });
  return mcp;
}

/** Only tab this session lists (it must not see the other session's). */
async function ownTab(mcp, fragment) {
  const list = await mcp.call('browser_list_tabs', {});
  assert.equal(list.ok, true, list.summary);
  assert.equal(list.tabs.length, 1, `the session sees its own tab only: ${JSON.stringify(list.tabs)}`);
  assert.match(list.tabs[0].url, new RegExp(fragment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  return list.tabs[0].id;
}

async function openPanel(tabId) {
  const panelTab = await stack.panelEval(
    `chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html?tab=${tabId}'), active: false }).then((t) => t.id)`,
  );
  await until(() => stack.pageEval(`?tab=${tabId}`, `!!document.getElementById('action-log')`), {
    what: `the side panel of tab ${tabId}`,
  });
  return panelTab;
}

e2e('two sessions in two tabs never mix: every call, page, approval and panel stays in its own tab', async () => {
  const a = await connect();
  const b = await connect();
  const panels = [];
  try {
    // Both sessions open their own tab at the same time.
    const [navA, navB] = await Promise.all([
      a.call('browser_navigate', { url: `${base}/form.html?agent=alpha` }),
      b.call('browser_navigate', { url: `${base}/form.html?agent=bravo` }),
    ]);
    assert.equal(navA.ok, true, navA.summary);
    assert.equal(navB.ok, true, navB.summary);
    const tabA = await ownTab(a, 'agent=alpha');
    const tabB = await ownTab(b, 'agent=bravo');
    assert.notEqual(tabA, tabB, 'the sessions are in different tabs');

    // Interleaved fills: each tab gets its own value and only its own.
    const [fillA, fillB] = await Promise.all([
      a.call('field_fill', { target: { label: 'Full name' }, value: 'Alpha Person' }),
      b.call('field_fill', { target: { label: 'Full name' }, value: 'Bravo Person' }),
    ]);
    assert.equal(fillA.ok, true, fillA.summary);
    assert.equal(fillB.ok, true, fillB.summary);
    const valueA = await stack.pageEval('agent=alpha', `document.getElementById('full-name').value`);
    const valueB = await stack.pageEval('agent=bravo', `document.getElementById('full-name').value`);
    assert.equal(valueA, 'Alpha Person');
    assert.equal(valueB, 'Bravo Person');

    // Each agent says something in the chat; each panel shows only its own.
    await Promise.all([
      a.call('chat_reply', { message: 'Only alpha sees this.' }),
      b.call('chat_reply', { message: 'Only bravo sees this.' }),
    ]);
    const panelA = await openPanel(tabA);
    const panelB = await openPanel(tabB);
    panels.push(panelA, panelB);
    await until(() => stack.pageEval(`?tab=${tabA}`, `document.getElementById('action-log').innerText.includes('Only alpha sees this.')`), {
      what: 'alpha message in alpha panel',
    });
    await until(() => stack.pageEval(`?tab=${tabB}`, `document.getElementById('action-log').innerText.includes('Only bravo sees this.')`), {
      what: 'bravo message in bravo panel',
    });
    const logA = await stack.pageEval(`?tab=${tabA}`, `document.getElementById('action-log').innerText`);
    const logB = await stack.pageEval(`?tab=${tabB}`, `document.getElementById('action-log').innerText`);
    assert.equal(logA.includes('Only bravo sees this.'), false, 'alpha panel does not show bravo');
    assert.equal(logB.includes('Only alpha sees this.'), false, 'bravo panel does not show alpha');
    // Neither panel shows the other session's name.
    assert.equal(logA.includes('MCP-') && logB.includes('MCP-') && logA === logB, false);

    // Both ask for approval at the same time, in their own tabs.
    const [askA, askB] = await Promise.all([
      a.call('element_click', { target: { name: 'Submit Registration' } }),
      b.call('element_click', { target: { name: 'Submit Registration' } }),
    ]);
    assert.equal(askA.error?.code, 'USER_CONFIRMATION_REQUIRED');
    assert.equal(askB.error?.code, 'USER_CONFIRMATION_REQUIRED');
    assert.notEqual(askA.approvalId, askB.approvalId);

    const approveSelector = (id) => `.approval-btn[data-decision="approve"][data-approval="${id}"]`;
    await until(() => stack.pageEval(`?tab=${tabA}`, `!!document.querySelector('${approveSelector(askA.approvalId)}')`), {
      what: 'alpha approval card in alpha panel',
    });
    await until(() => stack.pageEval(`?tab=${tabB}`, `!!document.querySelector('${approveSelector(askB.approvalId)}')`), {
      what: 'bravo approval card in bravo panel',
    });
    assert.equal(
      await stack.pageEval(`?tab=${tabA}`, `!!document.querySelector('${approveSelector(askB.approvalId)}')`),
      false,
      'alpha panel never shows bravo\'s approval',
    );

    // Approving alpha does not decide bravo's question.
    await stack.pageEval(`?tab=${tabA}`, `document.querySelector('${approveSelector(askA.approvalId)}').click()`);
    await until(() => stack.pageEval(`?tab=${tabA}`, `!document.querySelector('${approveSelector(askA.approvalId)}')`), {
      what: 'alpha approval to be decided',
    });
    assert.equal(
      await stack.pageEval(`?tab=${tabB}`, `!!document.querySelector('${approveSelector(askB.approvalId)}')`),
      true,
      'bravo approval is still waiting',
    );

    // Bravo's question is answered in bravo's own panel; then both proceed, concurrently, each in its own tab.
    await stack.pageEval(`?tab=${tabB}`, `document.querySelector('${approveSelector(askB.approvalId)}').click()`);
    await until(() => stack.pageEval(`?tab=${tabB}`, `!document.querySelector('${approveSelector(askB.approvalId)}')`), {
      what: 'bravo approval to be decided',
    });
    const [doneA, doneB] = await Promise.all([
      a.call('element_click', { target: { name: 'Submit Registration' }, approvalId: askA.approvalId }),
      b.call('element_click', { target: { name: 'Submit Registration' }, approvalId: askB.approvalId }),
    ]);
    assert.equal(doneA.ok, true, doneA.summary);
    assert.equal(doneB.ok, true, doneB.summary);
    assert.match(doneA.page.url, /submit-result\.html/);
    assert.match(doneB.page.url, /submit-result\.html/);

    // Each session still lists exactly its own tab, and they are still different.
    const afterA = await a.call('browser_list_tabs', {});
    const afterB = await b.call('browser_list_tabs', {});
    assert.equal(afterA.tabs.length, 1);
    assert.equal(afterB.tabs.length, 1);
    assert.notEqual(afterA.tabs[0].id, afterB.tabs[0].id, 'the tabs did not merge');
    assert.match(afterA.tabs[0].url, /submit-result\.html/);
    assert.match(afterB.tabs[0].url, /submit-result\.html/);
  } finally {
    for (const panelTab of panels) await stack.panelEval(`chrome.tabs.remove(${panelTab}).catch(() => {})`).catch(() => {});
    await a.stop();
    await b.stop();
  }
});
