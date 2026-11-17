/**
 * Lean-profile benchmark (docs/reports/browserzap-tool-token-optimization.html §5).
 *
 * The tool list is re-sent on every request, so a profile is a per-turn saving. This test pins the things a profile
 * must never break, and reports the measured size of each one:
 *
 *   1. every real tool belongs to exactly one family (a new tool without one would silently vanish from `core`),
 *   2. no profile may satisfy itself by mutating MCP_TOOLS (contract.test.mjs and workflow replay depend on it),
 *   3. the safety tools are visible in every profile (an unhandled dialog or hand-off is a timeout otherwise),
 *   4. a hidden tool is still CALLABLE — the profile controls discovery, not access,
 *   5. an unknown BROWSERZAP_TOOLS value falls back to `full` and says so, instead of hiding tools by typo.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  MCP_TOOLS, TOOL_FAMILIES, TOOL_PROFILES, PROFILE_NAMES, ALWAYS_ON,
  familyOf, configuredProfile, toolsForProfile, profileSummary, validateArguments,
} = require('../bridge-server/tools.js');

const bytes = (tools) => Buffer.byteLength(JSON.stringify(tools), 'utf8');
const tokens = (b) => Math.round(b / 4);

/** The commodity this file exists for: the ceiling per profile, in bytes. */
const CEILING = {
  // Measured today (Fix 1/2/4 landed; Fix 3's description rewrite is only part-done):
  //   full 67,830 · core+workflow 53,758 · core+debug 49,363 · core 42,290 · core-lite 35,111
  // Each ceiling falls as Fix 3 lands, because the page family carries the longest descriptions
  // (page_viewport alone is 635 B). Lower a value only with the new measurement next to it.
  full: 69_000,
  'core+workflow': 54_500,
  'core+debug': 50_000,
  core: 43_000,
  'core-lite': 36_000,
};

test('every tool belongs to exactly one family', () => {
  const orphans = MCP_TOOLS.filter((t) => familyOf(t.name) === null).map((t) => t.name);
  assert.deepEqual(orphans, [], `these tools are in no family, so a profile would drop them silently: ${orphans.join(', ')}`);

  // A name may not appear in two families either — it would make a profile's content depend on key order.
  const seen = new Map();
  for (const [family, names] of Object.entries(TOOL_FAMILIES)) {
    for (const name of names) {
      assert.ok(MCP_TOOLS.some((t) => t.name === name), `${family} names ${name}, which is not a tool`);
      assert.equal(seen.get(name), undefined, `${name} is in both ${seen.get(name)} and ${family}`);
      seen.set(name, family);
    }
  }
});

test('a profile filters a copy, never MCP_TOOLS itself', () => {
  const before = MCP_TOOLS.map((t) => t.name);
  for (const name of PROFILE_NAMES) toolsForProfile({ name });
  assert.deepEqual(MCP_TOOLS.map((t) => t.name), before, 'MCP_TOOLS must be untouched — replay resolves steps through it');
});

test('the safety tools are visible in every profile', () => {
  for (const name of PROFILE_NAMES) {
    const visible = new Set(toolsForProfile({ name }).map((t) => t.name));
    for (const safety of ALWAYS_ON) assert.ok(visible.has(safety), `${name} hides ${safety}, which is a safety tool`);
  }
});

test('a hidden tool is still callable, and still validated', () => {
  // The profile controls DISCOVERY, not access: a client with a cached list, or a saved workflow naming a hidden step,
  // must keep working. Validation looks the tool up in MCP_TOOLS, not in the profile.
  const visible = toolsForProfile({ name: 'core-lite' }).map((t) => t.name);
  assert.ok(!visible.includes('workflow_run'), 'workflow_run is hidden by core-lite');
  const workflowRun = MCP_TOOLS.find((t) => t.name === 'workflow_run');
  assert.ok(workflowRun, 'but it is still a real tool');
  assert.notEqual(validateArguments(workflowRun, { name: 'x' }), 'Unknown tool');
});

test('an unknown profile falls back to full and says so', () => {
  const bad = configuredProfile('not-a-profile');
  assert.equal(bad.name, 'full', 'a typo must never hide tools');
  assert.match(bad.error, /not a profile/);

  assert.equal(configuredProfile('').name, 'full', 'unset means full');
  assert.equal(configuredProfile(undefined).name, 'full');
  assert.equal(configuredProfile('CORE-LITE').name, 'core-lite', 'names are case-insensitive');
  assert.equal(configuredProfile('core').error, null);
});

test('profileSummary names what it hid, so nothing disappears silently', () => {
  const full = profileSummary('full');
  assert.deepEqual(full.hidden, [], 'full hides nothing');
  assert.equal(full.enableWith, undefined);

  const coreLite = profileSummary('core-lite');
  assert.ok(coreLite.hidden.length > 0);
  assert.equal(coreLite.enableWith, 'BROWSERZAP_TOOLS=full', 'the recovery path is machine-readable');
  assert.ok(coreLite.hidden.includes('workflow_run'));
  assert.deepEqual(coreLite.hiddenFamilies.sort(), ['debug', 'feedback', 'files', 'profiles', 'styles', 'tabs', 'workflow'].sort());
});

test('each profile stays inside its budget, and the sizes are reported', () => {
  const rows = [];
  for (const name of PROFILE_NAMES) {
    const tools = toolsForProfile({ name });
    const size = bytes(tools);
    rows.push(`  ${name.padEnd(14)} ${String(tools.length).padStart(3)} tools ${String(size).padStart(6)} B (~${tokens(size)} tok)`);
    assert.ok(size <= CEILING[name], `${name} is ${size} B, ceiling ${CEILING[name]} B`);
  }
  process.stderr.write(`[tools-profiles]\n${rows.join('\n')}\n`);
});

test('the profiles add up: every tool is reachable in full, and none is lost between families', () => {
  const all = toolsForProfile({ name: 'full' }).map((t) => t.name).sort();
  assert.deepEqual(all, MCP_TOOLS.map((t) => t.name).sort(), 'full is exactly MCP_TOOLS');

  const union = new Set(Object.values(TOOL_FAMILIES).flat());
  assert.equal(union.size, MCP_TOOLS.length, 'families cover every tool');
});

// ─── The server honours the profile ─────────────────────────────────────────
// The tests above prove the registry; this proves the SERVER actually filters, which is where a wiring mistake (a
// filtered copy that is never used, or MCP_TOOLS passed straight through) would hide. It spawns the real MCP server
// over stdio and asks for tools/list — the same message a client sends — with no extension attached, because the tool
// LIST does not need one.

import { spawn } from 'node:child_process';
import path from 'node:path';

const serverEntry = path.join(import.meta.dirname, '..', 'bridge-server', 'index.js');

async function listToolsWith(env) {
  const child = spawn(process.execPath, [serverEntry], {
    env: { ...process.env, BROWSERZAP_TOOLS: '', BROWSERZAP_AUTO_LAUNCH: '0', ...env },
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
  let buffer = '';
  const done = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no tools/list answer')), 20000);
    child.stdout.on('data', (chunk) => {
      buffer += String(chunk);
      for (let at = buffer.indexOf('\n'); at !== -1; at = buffer.indexOf('\n')) {
        const line = buffer.slice(0, at).trim();
        buffer = buffer.slice(at + 1);
        if (!line) continue;
        let message = null;
        try { message = JSON.parse(line); } catch { continue; } // startup log line
        if (message?.result?.tools) { clearTimeout(timer); resolve(message.result.tools); return; }
      }
    });
    child.on('error', reject);
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'budget-test', version: '1' } } })}\n`);
  // `initialize` answers with instructions, not the list: `tools/list` is a separate message.
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`);
  try {
    return await done;
  } finally {
    try { child.stdin.end(); } catch { /* gone */ }
    try { child.kill(); } catch { /* gone */ }
  }
}

test('the server answers tools/list with the profile it was started with', async () => {
  const full = await listToolsWith({ BROWSERZAP_TOOLS: 'full' });
  assert.deepEqual(full.map((t) => t.name).sort(), MCP_TOOLS.map((t) => t.name).sort(), 'full lists every tool');

  const lite = await listToolsWith({ BROWSERZAP_TOOLS: 'core-lite' });
  const names = lite.map((t) => t.name);
  assert.ok(!names.includes('workflow_run'), 'core-lite does not list workflow_run');
  assert.ok(names.includes('page_inspect'), 'but it still lists page_inspect');
  assert.ok(names.length < full.length, 'and the list really is shorter');

  // What a client is billed for, on the wire.
  const wireOf = (tools) => Buffer.byteLength(JSON.stringify(tools), 'utf8');
  assert.ok(wireOf(lite) < wireOf(full), `core-lite (${wireOf(lite)} B) is smaller than full (${wireOf(full)} B)`);
  process.stderr.write(`[tools-profiles] wire: full ${wireOf(full)} B, core-lite ${wireOf(lite)} B\n`);
});
