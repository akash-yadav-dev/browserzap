/**
 * The agent guide (bridge-server/agent-guide.js) and the two MCP clients setup
 * learned in 0.9.1 (Command Code, OpenCode).
 *
 * Every test runs in a sandbox home: nothing here may touch the owner's real
 * ~/.claude, ~/.codex, ~/.commandcode or ~/.config/opencode (AGENTS.md ground rules).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const guide = require('../bridge-server/agent-guide.js');
const setup = require('../bridge-server/setup.js');
const { MCP_TOOLS } = require('../bridge-server/tools.js');

function sandbox(clients = ['.claude', '.codex', '.commandcode', path.join('.config', 'opencode'), '.gemini']) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bz-guide-'));
  for (const folder of clients) fs.mkdirSync(path.join(home, folder), { recursive: true });
  return home;
}

const read = (file) => fs.readFileSync(file, 'utf8');

test('the skill names only tools that exist, and its description stays short', () => {
  const text = read(guide.SKILL_SOURCE);
  const names = new Set(MCP_TOOLS.map((t) => t.name));
  const mentioned = [...text.matchAll(/`([a-z]+_[a-z_]+)`/g)].map((m) => m[1]).filter((n) => /^(page|browser|element|field|select|wait|screenshot|task|workflow|feedback|chat|style|text|file)_/.test(n));
  assert.ok(mentioned.length > 15, 'the skill names the tools an agent needs');
  for (const name of mentioned) assert.ok(names.has(name), `SKILL.md names ${name}, which is not a tool`);
  const description = text.match(/^description: (.+)$/m)[1];
  // Read by the agent on every turn: keep it a sentence or two.
  assert.ok(description.length <= 400, `skill description is ${description.length} chars`);
  assert.match(text, /^---\nname: browserzap\n/);
  assert.ok(text.includes(guide.SKILL_MARKER));
  assert.ok(guide.RULE_TEXT.length <= 600, `rule block is ${guide.RULE_TEXT.length} chars`);
});

test('only detected clients are offered the guide', () => {
  const home = sandbox(['.commandcode']);
  const plans = guide.planAgentGuide({ home });
  assert.deepEqual(plans.map((p) => p.id), ['command-code']);
  assert.deepEqual(plans[0].files.map((f) => [f.kind, f.action]), [['skill', 'create'], ['rules', 'create']]);
});

test('install writes the skill and the block; a second run changes nothing', () => {
  const home = sandbox();
  const agents = path.join(home, '.commandcode', 'AGENTS.md');
  fs.writeFileSync(agents, '# My rules\n\n- keep this line\n');
  for (const plan of guide.planAgentGuide({ home })) guide.applyAgentGuide(plan);

  assert.equal(read(path.join(home, '.claude', 'skills', 'browserzap', 'SKILL.md')), read(guide.SKILL_SOURCE));
  assert.ok(fs.existsSync(path.join(home, '.config', 'opencode', 'skills', 'browserzap', 'SKILL.md')));
  const text = read(agents);
  assert.ok(text.startsWith('# My rules\n\n- keep this line\n\n'), 'the person\'s own text is untouched and first');
  assert.ok(text.includes(guide.ruleBlock()));
  assert.ok(read(path.join(home, '.gemini', 'GEMINI.md')).includes(guide.BROWSERZAP_BEGIN));

  for (const plan of guide.planAgentGuide({ home })) {
    for (const f of plan.files) assert.equal(f.action, 'current', `${plan.id} ${f.kind}`);
  }
  assert.ok(guide.agentGuideStatus({ home }).every((s) => s.installed));
});

test('an older block is replaced in place, never duplicated', () => {
  const home = sandbox(['.codex']);
  const agents = path.join(home, '.codex', 'AGENTS.md');
  fs.writeFileSync(agents, `top\n\n${guide.BROWSERZAP_BEGIN}\nold rule\n${guide.BROWSERZAP_END}\n\nbottom\n`);
  const [plan] = guide.planAgentGuide({ home });
  assert.equal(plan.files.find((f) => f.kind === 'rules').action, 'update');
  guide.applyAgentGuide(plan);
  const text = read(agents);
  assert.equal(text.split(guide.BROWSERZAP_BEGIN).length, 2, 'one block');
  assert.ok(!text.includes('old rule'));
  assert.ok(text.includes('top') && text.includes('bottom'));
});

test('a SKILL.md that is not ours is never overwritten or removed', () => {
  const home = sandbox(['.claude']);
  const file = path.join(home, '.claude', 'skills', 'browserzap', 'SKILL.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '---\nname: browserzap\ndescription: mine\n---\n');
  const [plan] = guide.planAgentGuide({ home });
  assert.equal(plan.files[0].action, 'foreign');
  guide.applyAgentGuide(plan);
  guide.removeAgentGuide({ home });
  assert.equal(read(file), '---\nname: browserzap\ndescription: mine\n---\n');
});

test('uninstall removes our skill and block and leaves the rest exactly as it was', () => {
  const home = sandbox();
  const agents = path.join(home, '.config', 'opencode', 'AGENTS.md');
  const original = '# Rules\r\n\r\n- CRLF line kept\r\n';
  fs.writeFileSync(agents, original);
  for (const plan of guide.planAgentGuide({ home })) guide.applyAgentGuide(plan);
  const removed = guide.removeAgentGuide({ home });
  assert.ok(removed.length >= 8);
  assert.equal(read(agents), original);
  assert.equal(fs.existsSync(path.join(home, '.claude', 'skills', 'browserzap')), false);
  // A rules file that only ever held our block is removed with it.
  assert.equal(fs.existsSync(path.join(home, '.codex', 'AGENTS.md')), false);
  assert.deepEqual(guide.removeAgentGuide({ home }), [], 'safe to repeat');
});

test('setup knows Command Code (mcpServers + stdio transport) and OpenCode (its own shape)', () => {
  const home = sandbox(['.commandcode', path.join('.config', 'opencode')]);
  fs.writeFileSync(path.join(home, '.config', 'opencode', 'opencode.json'), JSON.stringify({
    $schema: 'https://opencode.ai/config.json',
    mcp: { playwright: { type: 'local', command: ['npx', '@playwright/mcp@latest'], enabled: true } },
  }));
  const opts = { home, cwd: home, nodePath: '/usr/bin/node', serverPath: '/opt/bz/index.js' };
  const plans = setup.planMcpClients(opts).filter((p) => p.id === 'command-code' || p.id === 'opencode');
  assert.deepEqual(plans.map((p) => [p.id, p.action]), [['command-code', 'create'], ['opencode', 'update']]);
  for (const plan of plans) setup.applyMcpPlan(plan, opts);

  const cc = JSON.parse(read(path.join(home, '.commandcode', 'mcp.json')));
  assert.deepEqual(cc.mcpServers.browserzap, { transport: 'stdio', enabled: true, command: '/usr/bin/node', args: ['/opt/bz/index.js'] });
  const oc = JSON.parse(read(path.join(home, '.config', 'opencode', 'opencode.json')));
  assert.deepEqual(oc.mcp.browserzap, { type: 'local', command: ['/usr/bin/node', '/opt/bz/index.js'], enabled: true });
  assert.deepEqual(oc.mcp.playwright.command, ['npx', '@playwright/mcp@latest'], 'another server is never changed');

  const entry = setup.mcpClientEntry(setup.mcpClientFiles({ home, cwd: home }).find((c) => c.id === 'opencode'));
  assert.deepEqual([entry.ok, entry.command, entry.args], [true, '/usr/bin/node', ['/opt/bz/index.js']]);
  assert.equal(setup.otherBrowserServer({ home, cwd: home }), 'playwright');
  assert.deepEqual(setup.planMcpClients(opts).filter((p) => p.id === 'opencode').map((p) => p.action), ['skip']);
});

test('a rules file whose BrowserZap end marker was deleted is left alone by setup and uninstall', () => {
  const home = sandbox(['.gemini']);
  const file = path.join(home, '.gemini', 'GEMINI.md');
  const mine = `# My rules\n\n${guide.BROWSERZAP_BEGIN}\nold text\n\nMy own notes I wrote after it.\n`;
  fs.writeFileSync(file, mine);
  const [plan] = guide.planAgentGuide({ home });
  assert.equal(plan.files.find((f) => f.kind === 'rules').action, 'foreign');
  guide.applyAgentGuide(plan);
  guide.removeAgentGuide({ home });
  assert.equal(read(file), mine, 'nothing the person wrote is cut');
});

test('uninstall removes only our SKILL.md, not files the person added beside it', () => {
  const home = sandbox(['.claude']);
  for (const plan of guide.planAgentGuide({ home })) guide.applyAgentGuide(plan);
  const skill = path.join(home, '.claude', 'skills', 'browserzap', 'SKILL.md');
  assert.ok(fs.existsSync(skill));
  const theirs = path.join(path.dirname(skill), 'notes.md');
  fs.writeFileSync(theirs, 'mine');
  guide.removeAgentGuide({ home });
  assert.equal(fs.existsSync(skill), false);
  assert.equal(read(theirs), 'mine');
});

test('Codex: a [mcp_servers.browserzap] table with a comment or a quoted name is already configured', () => {
  for (const header of ['[mcp_servers.browserzap] # added by hand', '[mcp_servers."browserzap"]', '[ mcp_servers.browserzap ]']) {
    const servers = setup.tomlServers(`${header}\ncommand = "node"\nargs = ["x.js"]\n`);
    assert.deepEqual(servers.browserzap, { command: 'node', args: ['x.js'] }, header);
  }
});
