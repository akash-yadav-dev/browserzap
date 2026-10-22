#!/usr/bin/env node
/**
 * Visual walkthrough: a headed Chromium with the BrowserZap extension, driven over
 * MCP exactly as an agent would, pausing between steps so a person can watch.
 * Captures the agent's tab and the BrowserZap side panel at every step.
 *
 *   npm run build && npm run demo        → artifacts/demo/{demo.json, step-*.png}
 *
 * BROWSERZAP_DEMO_HEADLESS=1 runs it without a visible window.
 */

import fs from 'node:fs';
import path from 'node:path';
import { startStack, startMcp, until, sleep, ROOT } from './harness.mjs';

if (!process.env.BROWSERZAP_DEMO_HEADLESS) process.env.BROWSERZAP_E2E_HEADED = '1';
const PAUSE = Number(process.env.BROWSERZAP_DEMO_PAUSE_MS ?? 1200);
const OUT = path.join(ROOT, 'artifacts', 'demo');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const stack = await startStack();
if (stack.skip) {
  process.stdout.write(`SKIP: ${stack.skip}\n`);
  process.exit(0);
}
const base = stack.fixtures.base;
const mcp = startMcp({ home: stack.home, port: stack.bridgePort });
await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });

const steps = [];

/** Run one tool call, capture page + panel, record it. */
async function step(title, explain, tool, args, pageFragment, { before } = {}) {
  if (before) await before();
  const started = performance.now();
  const result = await mcp.call(tool, args);
  const ms = Math.round(performance.now() - started);
  await sleep(PAUSE);
  const n = steps.length + 1;
  const pageFile = `step-${n}-page.png`;
  const panelFile = `step-${n}-panel.png`;
  fs.writeFileSync(path.join(OUT, pageFile), await stack.screenshot(pageFragment, { width: 1100, height: 720 }));
  fs.writeFileSync(path.join(OUT, panelFile), await stack.screenshot('sidepanel', { width: 380, height: 720 }));
  const { _content, ...envelope } = result;
  if (envelope.snapshot) {
    envelope.snapshot = {
      ...envelope.snapshot,
      elements: `${envelope.snapshot.elements.length} elements, e.g. ${JSON.stringify(envelope.snapshot.elements.slice(0, 3))}`,
      text: `${(envelope.snapshot.text ?? '').slice(0, 120)}…`,
    };
  }
  steps.push({ n, title, explain, tool, args, ms, envelope, pageFile, panelFile });
  process.stdout.write(`  ${String(n).padStart(2)}. ${title.padEnd(58)} ${tool.padEnd(18)} ${String(ms).padStart(5)} ms  ${result.ok ? 'ok' : result.error.code}\n`);
  return result;
}

async function clickInPanel(selector) {
  await until(() => stack.panelEval(`!!document.querySelector('${selector}')`), { what: selector });
  await sleep(PAUSE);
  await stack.panelEval(`document.querySelector('${selector}').click()`);
}

try {
  process.stdout.write('[demo] watch the Chromium window; the side panel is the second tab\n');
  await mcp.call('browser_set_session_name', { name: 'BrowserZap demo' });

  await step('Agent opens the fixture site', 'browser_navigate waits for the page to load and reports where it landed.',
    'browser_navigate', { url: `${base}/index.html` }, 'index.html');

  await step('Agent reads the page', 'page_inspect returns roles, names and short-lived refs — no screenshot, no field values.',
    'page_inspect', { includeText: false }, 'index.html');

  await step('Click by name, verified', 'element_click finds exactly one link named "About", clicks it, and checks the expected heading appeared.',
    'element_click', { target: { role: 'link', name: 'About' }, expect: { target: { role: 'heading', name: 'About BrowserZap Fixtures' } } }, 'about.html');

  await step('Two buttons named "Continue": refused', 'Nothing is clicked. The agent gets both candidates with their section, and the page\'s click log stays empty.',
    'element_click', { target: { name: 'Continue' } }, 'ambiguous.html',
    { before: () => mcp.call('browser_navigate', { url: `${base}/ambiguous.html` }) });

  await step('Scoped to "Billing account": exactly one click', 'Adding within resolves it; the click log shows a single Billing click.',
    'element_click', { target: { name: 'Continue', within: 'Billing account' } }, 'ambiguous.html');

  await mcp.call('browser_navigate', { url: `${base}/form.html` });
  await mcp.call('field_fill', { target: { label: 'Full name' }, value: 'Robin Demo' });
  await mcp.call('field_fill', { target: { label: 'Email address' }, value: 'robin@example.invalid' });
  await mcp.call('select_option', { target: { label: 'Plan' }, option: { label: 'Team' } });
  await step('Form filled and verified', 'Name, email, plan and terms are set; each fill is verified in the page and the values never come back to the agent.',
    'field_fill', { target: { label: 'I accept the fixture terms' }, value: 'true' }, 'form.html');

  await step('Password field: refused', 'Sensitive fields are never typed by the agent — the user has to fill them.',
    'field_fill', { target: { label: 'Password' }, value: 'not-a-real-password' }, 'form.html');

  const ask = await step('Submit needs approval', 'A submit is a consequential action: BrowserZap pauses and the side panel asks the user to approve this exact button.',
    'element_click', { target: { name: 'Submit Registration' } }, 'form.html');

  await clickInPanel(`.approval-btn[data-decision="approve"][data-approval="${ask.approvalId}"]`);
  await step('User approved once → submitted and verified', 'The agent repeats the call with the approvalId; the click runs and the result page is confirmed.',
    'element_click', { target: { name: 'Submit Registration' }, approvalId: ask.approvalId, expect: { urlContains: 'submit-result.html' } }, 'submit-result.html');

  await step('Verification page detected', 'On a CAPTCHA-like page BrowserZap refuses to press the human-only button.',
    'element_click', { target: { name: 'I have completed verification' } }, 'captcha.html',
    { before: () => mcp.call('browser_navigate', { url: `${base}/captcha.html` }) });

  await step('Hand off to the user', 'task_pause gives the tab to the user; the side panel shows what they need to do.',
    'task_pause', { message: 'Please complete the verification on this page, then press "Hand back to AI".' }, 'captcha.html');

  // The "user" verifies on the page and hands back from the side panel.
  await sleep(PAUSE);
  await stack.pageEval('captcha.html', `document.getElementById('verify-human-button').click()`);
  await clickInPanel('.user-done-btn');
  await step('User handed back → agent resumes', 'task_resume reports the hand-back; the agent re-checks the page before continuing.',
    'task_resume', { waitMs: 5000 }, 'captcha.html');

  await step('Agent continues after verification', 'Continue is now enabled and the click goes through.',
    'element_click', { target: { name: 'Continue' } }, 'captcha.html');

  fs.writeFileSync(path.join(OUT, 'demo.json'), JSON.stringify({ date: new Date().toISOString(), chromium: stack.chromium, steps }, null, 2));
  process.stdout.write(`[demo] wrote ${OUT}\n`);
  await sleep(PAUSE * 2);
} finally {
  await mcp.stop();
  await stack.stop();
}
process.exit(0);
