/**
 * Comment mode in real Chromium (docs/COMMENT_MODE.md): the person turns it on
 * from the side panel, clicks elements with real (trusted) input, writes a
 * note in the in-page card, and sends the batch; the agent reads it with
 * feedback_get — element, component and source file, screenshot — through the
 * real MCP server.
 *
 *   npm run build && npm run test:e2e
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startStack, startMcp, until } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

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

const bg = (type, data = {}) => stack.panelEval(`chrome.runtime.sendMessage(${JSON.stringify({ source: 'sidepanel', type, ...data })})`);
const page = (expression) => stack.pageEval('comment.html', expression);
const comments = async () => (await bg('get_state')).comments;

function pngSize(dataUrl) {
  const png = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

async function call(name, args = {}) {
  const response = await mcp.request('tools/call', { name, arguments: args });
  return { envelope: JSON.parse(response.result.content.at(-1).text), content: response.result.content };
}

/** Everything drawn inside the Comment mode host (a closed shadow root), as text. */
async function overlayText() {
  return stack.overlays('comment.html', async ({ tree }) => {
    const out = [];
    const walk = (node, inside) => {
      const here = inside || Object.hasOwn(node.attrs, 'data-browserzap-comment');
      if (here && node.nodeType === 3 && node.value.trim()) out.push(node.value.trim());
      for (const child of node.children) walk(child, here);
    };
    walk(tree, false);
    return out.join(' | ');
  });
}

async function comment(selector, text) {
  const before = (await comments()).comments.length;
  await stack.userInput('comment.html', [{ click: selector }, { type: text }, { key: 'Enter', modifiers: 2 }]);
  await until(async () => (await comments()).comments.length === before + 1, { what: `comment on ${selector}`, timeout: 10000 });
  return (await comments()).comments.at(-1);
}

e2e('Comment mode: real clicks pick elements, the page never gets them, and the batch reaches the agent', async () => {
  const tabId = await stack.panelEval(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/comment.html`)}, active: true }).then((t) => t.id)`);
  await until(() => page(`document.readyState === 'complete' && !!document.getElementById('buy')`), { what: 'comment fixture' });

  const started = await bg('comment_start', { tabId });
  assert.equal(started.ok, true, started.error);
  assert.match(await overlayText(), /Comment mode/);

  // The header: component and source file read from the (imitated) React fiber.
  const header = await comment('#site-header', 'Header is too tall on mobile');
  assert.equal(header.n, 1);
  assert.equal(header.text, 'Header is too tall on mobile');
  assert.equal(header.info.testId, 'site-header');
  assert.equal(header.component?.framework, 'react');
  assert.equal(header.component?.component, 'SiteHeader');
  assert.deepEqual(header.component?.chain, ['SiteHeader', 'Layout']);
  assert.equal(header.component?.source?.file, 'src/components/SiteHeader.tsx');
  assert.equal(header.component?.source?.line, 14);
  assert.ok(header.screenshot && header.screenshot.length > 100, 'an element screenshot was taken');

  // The Buy button: the click picks it, the page's own handler never runs.
  const buy = await comment('#buy', 'Use the brand colour');
  assert.equal(buy.n, 2);
  assert.equal(buy.info.role, 'button');
  assert.equal(buy.info.name, 'Buy now');
  assert.deepEqual(buy.info.target, { role: 'button', name: 'Buy now' });
  const context = pngSize(buy.screenshot);
  assert.ok(context.width >= 200 && context.height >= 200, `small targets include surrounding page context (${context.width}x${context.height})`);
  assert.equal(await page(`document.getElementById('log').textContent`), 'no clicks', 'Comment mode kept the click from the page');

  // A password field: labelled, marked sensitive, never its value.
  await page(`document.getElementById('pw').value = 'hunter2-secret'`);
  const pw = await comment('#pw', 'Show a hint under this field');
  assert.equal(pw.info.sensitive, true);
  assert.ok(!JSON.stringify(pw).includes('hunter2-secret'), 'the field value is never captured');
  assert.equal(await page(`document.querySelectorAll('[data-browserzap-comment-target]').length`), 0, 'temporary markers are removed');

  // Pins are numbered on the page.
  const pins = await overlayText();
  assert.match(pins, /\b1\b/);
  assert.match(pins, /\b3\b/);

  // Edit, delete, attach an image in the side panel.
  assert.equal((await bg('comment_update', { cid: buy.cid, text: 'Use the brand orange' })).ok, true);
  assert.equal((await bg('comment_delete', { cid: pw.cid })).ok, true);
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  assert.equal((await bg('comment_attach', { cid: header.cid, dataUrl: png })).ok, true);
  assert.equal((await bg('comment_attach', { cid: header.cid, dataUrl: 'data:text/html;base64,PGI+' })).ok, false, 'only images');
  await until(() => stack.panelEval(`document.querySelectorAll('#cm-list .cm-item').length === 2`), { what: 'two comments in the side panel' });

  // Send: stored by the bridge, Comment mode ends, the batch is empty.
  const sent = await bg('comment_send');
  assert.equal(sent.ok, true, sent.error);
  assert.match(sent.batchId, /^fb-/);
  const after = await comments();
  assert.equal(after.comments.length, 0);
  assert.equal(after.activeTabId, null);
  assert.doesNotMatch(await overlayText(), /Comment mode/, 'overlay removed');

  // The agent: browser_status mentions it, feedback_get returns it with images.
  const status = await call('browser_status');
  assert.match(status.envelope.summary, /comment batch/);
  const got = await call('feedback_get');
  assert.equal(got.envelope.ok, true);
  const batch = got.envelope.batch;
  assert.equal(batch.id, sent.batchId);
  assert.deepEqual(batch.comments.map((c) => c.text), ['Header is too tall on mobile', 'Use the brand orange']);
  assert.equal(batch.comments[0].component.source.file, 'src/components/SiteHeader.tsx');
  assert.equal(batch.comments[0].attachments.length, 1);
  assert.ok(fs.existsSync(batch.comments[0].screenshot), 'screenshot saved on disk');
  assert.equal(got.content.filter((c) => c.type === 'image').length, 3, 'two element screenshots + one attachment');
  assert.equal((await call('feedback_get')).envelope.batch, null, 'delivered once');
});

e2e('Comment mode: a script cannot add a comment, and Escape finishes', async () => {
  const state = await comments();
  const tabId = await stack.panelEval(`chrome.tabs.query({ url: '*://*/comment.html*' }).then((t) => t[0].id)`);
  assert.equal((await bg('comment_start', { tabId })).ok, true);
  // An untrusted click from the page is swallowed and adds nothing.
  await page(`document.getElementById('buy').click()`);
  assert.equal((await comments()).comments.length, state.comments.length);
  assert.equal(await page(`document.getElementById('log').textContent`), 'no clicks');
  await stack.userInput('comment.html', [{ key: 'Escape' }]);
  await until(async () => (await comments()).activeTabId === null, { what: 'Comment mode off after Escape' });
});

/** One page-engine operation in the comment.html tab. */
const engineOp = (op, args = {}) => stack.panelEval(`(async () => {
  const [tab] = await chrome.tabs.query({ url: '*://*/comment.html*' });
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId: tab.id, frameIds: [0] },
    func: (op, args) => globalThis.__browserzapEngine.run(op, args),
    args: [${JSON.stringify(op)}, ${JSON.stringify(args)}],
  });
  return frame.result;
})()`);

const SECRET_NUMBER = '4111 1111 1111 1111';

e2e('SEC-H8: a typed card number is not in the excerpt of its panel, and masks cover password fields in a shadow root and every kind of editable region', async () => {
  // Normally the fixture tab is open from the first test; opened here when this test runs alone.
  const existing = await stack.panelEval(`chrome.tabs.query({ url: '*://*/comment.html*' }).then((t) => t.length)`);
  let ownTab = null;
  if (!existing) {
    ownTab = await stack.panelEval(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/comment.html`)}, active: true }).then((t) => t.id)`);
    await until(() => page(`document.readyState === 'complete' && !!document.getElementById('buy')`), { what: 'comment fixture' });
  }
  await page(`(() => {
    const pay = document.createElement('div');
    pay.id = 'pay-panel';
    pay.style.cssText = 'position:relative;width:320px;height:220px;border:1px solid #888;margin:12px 0;';
    pay.innerHTML = '<h3 style="margin:4px">Pay with card</h3>' +
      '<div id="pay-card" role="textbox" aria-label="Card number" contenteditable="plaintext-only" ' +
      'style="position:absolute;left:8px;bottom:8px;width:240px;height:24px;border:1px solid #444;">${SECRET_NUMBER}</div>';
    document.body.append(pay);
    const holder = document.createElement('div');
    holder.id = 'shadow-holder';
    document.body.append(holder);
    const root = holder.attachShadow({ mode: 'open' });
    root.innerHTML = '<input type="password" id="shadow-pw" aria-label="Shadow password" value="shadow-secret-1" style="width:200px;height:24px">';
    return true;
  })()`);
  const tabId = await stack.panelEval(`chrome.tabs.query({ url: '*://*/comment.html*' }).then((t) => t[0].id)`);
  await stack.panelEval(`chrome.tabs.update(${tabId}, { active: true })`);
  assert.equal((await bg('comment_start', { tabId })).ok, true);
  try {
    // The click lands on the panel itself (the card box is tucked into its corner).
    const picked = await comment('#pay-panel', 'Check this panel');
    const text = String(picked.info?.text ?? '');
    assert.match(text, /Pay with card/, text);
    assert.ok(!JSON.stringify(picked).includes('4111'), `the card number reached the excerpt: ${JSON.stringify(picked.info)}`);

    // The capture covers each visible sensitive text box: the original password field, the one in a shadow root and the editable card box.
    await engineOp('commentCaptureStart', { cid: picked.cid });
    const masks = await stack.overlays('comment.html', ({ tree }) => {
      let count = 0;
      const walk = (node, inside) => {
        const here = inside || Object.hasOwn(node.attrs, 'data-browserzap-comment');
        if (here && node.nodeType === 1 && node.nodeName === 'DIV' && /rgb\(58, 58, 58\)|#3a3a3a/i.test(node.attrs.style ?? '')) count += 1;
        for (const child of node.children) walk(child, here);
      };
      walk(tree, false);
      return count;
    });
    await engineOp('commentCaptureEnd');
    assert.ok(masks >= 3, `masks drawn: ${masks} (the page password, the shadow-root password, the plaintext-only card box)`);
  } finally {
    await bg('comment_send').catch(() => {});
    await bg('comment_stop', { tabId }).catch(() => {});
    await page(`document.getElementById('pay-panel')?.remove(); document.getElementById('shadow-holder')?.remove(); true`).catch(() => {});
    await until(async () => (await comments()).activeTabId === null, { what: 'Comment mode off', timeout: 10000 }).catch(() => {});
    if (ownTab !== null) await stack.panelEval(`chrome.tabs.remove(${ownTab})`).catch(() => {});
  }
});

e2e('closing the side panel ends Comment mode on its tab, and a reload does not bring it back', async () => {
  const tabId = await stack.panelEval(`chrome.tabs.query({ url: '*://*/comment.html*' }).then((t) => t[0].id)`);
  await stack.panelEval(`chrome.tabs.update(${tabId}, { active: true })`);
  assert.equal((await bg('comment_start', { tabId })).ok, true);
  assert.match(await overlayText(), /Comment mode/);

  // The tab's own panel (sidepanel.html?tab=<id>, as panel-scope.ts opens it), then closed.
  const panelTab = await stack.panelEval(`chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html?tab=${tabId}'), active: false }).then((t) => t.id)`);
  await until(async () => (await stack.panelEval(`chrome.tabs.get(${panelTab}).then((t) => t.status)`)) === 'complete', { what: 'the tab panel to load' });
  await stack.panelEval(`chrome.tabs.update(${tabId}, { active: true }).then(() => chrome.tabs.remove(${panelTab}))`);

  await until(async () => (await comments()).activeTabId === null, { what: 'Comment mode off once the panel closed', timeout: 10000 });
  await until(async () => !/Comment mode/.test(await overlayText()), { what: 'the Comment mode overlay to go' });
  await page('location.reload()');
  await until(() => page(`document.readyState === 'complete' && !!document.getElementById('buy')`), { what: 'reloaded fixture' });
  assert.doesNotMatch(await overlayText(), /Comment mode/, 'not armed again after a reload');
  assert.equal((await comments()).activeTabId, null);
});

e2e('a message typed in the side panel reaches the agent through feedback_get (internal 0.8 chat)', async () => {
  // The panel page the harness drives is the side panel; type the way a person does, then Send.
  await stack.panelEval(`(() => {
    const box = document.getElementById('message-input');
    box.value = 'Please check the pricing page next';
    box.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await until(() => stack.panelEval(`!document.getElementById('message-send-btn').disabled`), { what: 'Send enabled' });
  await stack.panelEval(`document.getElementById('message-send-btn').click()`);
  await until(() => stack.panelEval(`document.getElementById('message-input').value === ''`), { what: 'the message to be sent' });
  // Shown on the person's side of the conversation.
  await until(() => stack.panelEval(`document.getElementById('action-log').innerText.includes('Please check the pricing page next')`), { what: 'the message in the chat' });

  const got = await call('feedback_get');
  assert.equal(got.envelope.ok, true);
  const entry = got.envelope.batch.comments.at(-1);
  assert.equal(entry.kind, 'message');
  assert.equal(entry.text, 'Please check the pricing page next');
});
