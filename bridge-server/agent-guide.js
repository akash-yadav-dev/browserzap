'use strict';

/**
 * The agent guide (0.9.1): a `browserzap` skill and a short rule block that tell
 * an agent to use BrowserZap — not Playwright, a headless browser or another
 * browser skill — when the person means their own Chrome.
 *
 * Why it exists: MCP `initialize.instructions` reach the model only when the
 * client passes them on, and several do not. A skill's description and a global
 * AGENTS.md are read on every turn, so that is where the routing rule has to
 * live. Before this, agents with Playwright MCP or a browser skill installed
 * kept choosing those even when the person said "use BrowserZap".
 *
 * What it writes, only for clients found on this computer and only with consent
 * (setup's [y/N] or --yes):
 *   - <client skills folder>/browserzap/SKILL.md (Claude Code, Codex, OpenCode, Command Code);
 *   - a block between BROWSERZAP_BEGIN and BROWSERZAP_END in the client's global
 *     rules file (Codex, OpenCode and Command Code AGENTS.md, Gemini CLI GEMINI.md).
 * Nothing outside the markers is ever changed, a second run replaces the block in
 * place, and `removeAgentGuide` (browserzap uninstall) takes both away. Every
 * function takes `home`, so tests run in a sandbox and never touch real configs.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const SKILL_SOURCE = path.join(__dirname, 'agent-guide', 'SKILL.md');
const SKILL_NAME = 'browserzap';
/** The line every installed SKILL.md carries; only a file with it is ever replaced or removed. */
const SKILL_MARKER = '<!-- Installed by `browserzap setup`; `browserzap uninstall` removes it. -->';

const BROWSERZAP_BEGIN = '<!-- browserzap:begin — added by `browserzap setup`; `browserzap uninstall` removes it -->';
const BROWSERZAP_END = '<!-- browserzap:end -->';

/** The rule block for a global AGENTS.md / GEMINI.md. Short: it is read on every turn. */
const RULE_TEXT = [
  '## Browser: BrowserZap (my own Chrome)',
  '',
  '- When I say BrowserZap, "my Chrome" or "my browser", or ask you to open, read, click through, fill or debug a',
  '  website for me, use the `browserzap` MCP tools (start with `page_inspect`). They drive my own signed-in Chrome.',
  '- Do not start Playwright, a headless browser or another browser skill for that unless I name it.',
  '- If the BrowserZap tools are missing or disconnected, run `browser_status` and tell me; do not switch browsers.',
].join('\n');

function ruleBlock() {
  return `${BROWSERZAP_BEGIN}\n${RULE_TEXT}\n${BROWSERZAP_END}\n`;
}

/**
 * Where each client keeps skills and global rules. `folder` is the client's own
 * folder: the guide is offered only where it exists (the client has been run).
 */
function guideTargets({ home = os.homedir() } = {}) {
  return [
    { id: 'claude-code', label: 'Claude Code', folder: path.join(home, '.claude'), skills: path.join(home, '.claude', 'skills') },
    { id: 'codex', label: 'Codex CLI', folder: path.join(home, '.codex'), skills: path.join(home, '.codex', 'skills'), rules: path.join(home, '.codex', 'AGENTS.md') },
    { id: 'opencode', label: 'OpenCode', folder: path.join(home, '.config', 'opencode'), skills: path.join(home, '.config', 'opencode', 'skills'), rules: path.join(home, '.config', 'opencode', 'AGENTS.md') },
    { id: 'command-code', label: 'Command Code', folder: path.join(home, '.commandcode'), skills: path.join(home, '.commandcode', 'skills'), rules: path.join(home, '.commandcode', 'AGENTS.md') },
    { id: 'gemini-cli', label: 'Gemini CLI', folder: path.join(home, '.gemini'), rules: path.join(home, '.gemini', 'GEMINI.md') },
  ];
}

/** Replace a file whole (never truncate it in place), keeping its mode. */
function writeAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let mode = 0o644;
  try { mode = fs.statSync(file).mode & 0o777; } catch { /* new file */ }
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, { mode });
  fs.renameSync(tmp, file);
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

function skillText() {
  return fs.readFileSync(SKILL_SOURCE, 'utf8');
}

function skillFile(target) {
  return path.join(target.skills, SKILL_NAME, 'SKILL.md');
}

/** A text with our block taken out, and whether there was one. Text outside the markers is untouched. */
function withoutBlock(text) {
  const start = text.indexOf(BROWSERZAP_BEGIN);
  if (start < 0) return { text, found: false };
  const endAt = text.indexOf(BROWSERZAP_END, start);
  if (endAt < 0) return { text, found: false };
  let end = endAt + BROWSERZAP_END.length;
  if (text[end] === '\r') end += 1;
  if (text[end] === '\n') end += 1;
  let before = text.slice(0, start);
  // The blank line setup put in front of the block goes with it.
  if (before.endsWith('\n\n')) before = before.slice(0, -1);
  return { text: before + text.slice(end), found: true };
}

/**
 * What installing the guide would do, per detected client: each file and
 * whether it is created, updated, already current, or refused (a SKILL.md that
 * is not ours is never overwritten).
 */
function planAgentGuide({ home = os.homedir() } = {}) {
  const skill = skillText();
  const block = ruleBlock();
  const plans = [];
  for (const target of guideTargets({ home })) {
    if (!fs.existsSync(target.folder)) continue;
    const files = [];
    if (target.skills) {
      const file = skillFile(target);
      const current = readText(file);
      let action = 'create';
      if (current !== null) {
        if (!current.includes(SKILL_MARKER)) action = 'foreign';
        else action = current === skill ? 'current' : 'update';
      }
      files.push({ kind: 'skill', file, action });
    }
    if (target.rules) {
      const current = readText(target.rules);
      let action = current === null ? 'create' : 'append';
      if (current !== null && current.includes(BROWSERZAP_BEGIN)) {
        // A begin marker without its end marker (or two blocks) was edited by hand: cutting from it would take the
        // person's own text with it, so the file is left alone.
        if (!withoutBlock(current).found || current.split(BROWSERZAP_BEGIN).length > 2) action = 'foreign';
        else action = current.includes(block) ? 'current' : 'update';
      }
      files.push({ kind: 'rules', file: target.rules, action });
    }
    plans.push({ id: target.id, label: target.label, files });
  }
  return plans;
}

/** Write one plan (from planAgentGuide). Returns the files changed. */
function applyAgentGuide(plan) {
  const changed = [];
  for (const entry of plan.files) {
    if (entry.action === 'current' || entry.action === 'foreign') continue;
    if (entry.kind === 'skill') {
      writeAtomic(entry.file, skillText());
      changed.push(entry.file);
      continue;
    }
    const current = readText(entry.file) ?? '';
    const { text: rest } = withoutBlock(current);
    const spacer = rest === '' ? '' : rest.endsWith('\n\n') ? '' : rest.endsWith('\n') ? '\n' : '\n\n';
    writeAtomic(entry.file, `${rest}${spacer}${ruleBlock()}`);
    changed.push(entry.file);
  }
  return changed;
}

/**
 * Take the guide away again (browserzap uninstall): our SKILL.md (only one that
 * carries the marker) and our block. A rules file that held nothing else is
 * removed; any other text in it stays exactly as it was.
 */
function removeAgentGuide({ home = os.homedir() } = {}) {
  const removed = [];
  for (const target of guideTargets({ home })) {
    if (target.skills) {
      const file = skillFile(target);
      const current = readText(file);
      if (current !== null && current.includes(SKILL_MARKER)) {
        // Our SKILL.md only; the folder goes too when nothing the person added is left in it.
        fs.rmSync(file, { force: true });
        try { fs.rmdirSync(path.dirname(file)); } catch { /* not empty: theirs */ }
        removed.push(file);
      }
    }
    if (target.rules) {
      const current = readText(target.rules);
      if (current === null) continue;
      const { text, found } = withoutBlock(current);
      if (!found || current.split(BROWSERZAP_BEGIN).length > 2) continue;
      if (text.trim() === '') fs.rmSync(target.rules, { force: true });
      else writeAtomic(target.rules, text);
      removed.push(`${target.rules} (BrowserZap block)`);
    }
  }
  return removed;
}

/** For doctor: which detected clients have the guide, and which have an older copy. */
function agentGuideStatus({ home = os.homedir() } = {}) {
  return planAgentGuide({ home }).map((plan) => ({
    id: plan.id,
    label: plan.label,
    installed: plan.files.every((f) => f.action === 'current'),
    outdated: plan.files.some((f) => f.action === 'update'),
    missing: plan.files.some((f) => f.action === 'create' || f.action === 'append'),
  }));
}

module.exports = {
  BROWSERZAP_BEGIN,
  BROWSERZAP_END,
  SKILL_MARKER,
  SKILL_SOURCE,
  RULE_TEXT,
  ruleBlock,
  guideTargets,
  planAgentGuide,
  applyAgentGuide,
  removeAgentGuide,
  agentGuideStatus,
  withoutBlock,
};
