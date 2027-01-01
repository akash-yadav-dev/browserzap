/**
 * BrowserZap — session log: what every session did, for transparency and debugging.
 *
 * One JSON line per tool call or workflow step, appended to
 *   <config dir>/logs/YYYY-MM-DD.jsonl   (0600, kept 14 days)
 * by the MCP server (agent calls, agent-run workflows) and the bridge's panel
 * runner (workflows run from the side panel).
 *
 * Recorded: time, session and client, tool, structural target information, the
 * outcome (ok, state, error code), timing, and evidence useful for debugging
 * (waited-for-target time, click path, risk, navigation, where a workflow
 * stopped), plus the page origin. Verbose mode also includes names and paths.
 *
 * Never recorded: typed values (only their length), parameter values (only
 * their names), URL query strings or fragments, page text, approval ids,
 * screenshots. Result summaries quote page content, so they are added only
 * with BROWSERZAP_LOG=verbose. BROWSERZAP_LOG=off disables the file.
 *
 * Read it with `npm run logs` (bridge-server/index.js --logs).
 */

'use strict';

const fs = require('fs');
const path = require('path');

const { configDir } = require('./secret');

const KEEP_DAYS = 14;
const MAX_DAY_BYTES = 20 * 1024 * 1024;
const MAX_TEXT = 80;
const EVIDENCE_KEYS = [
  'waitedForTargetMs', 'clickVia', 'input', 'risk', 'navigated', 'urlChanged', 'domChanged', 'noObservableChange',
  'expectationMet', 'verified', 'redirected', 'crossOrigin', 'reResolvedStaleRef', 'elapsedMs',
  'workflow', 'version', 'stoppedAt', 'completedSteps', 'totalSteps', 'completedRuns',
  // slow-server evidence (docs/AUDIT.md AU-02, AU-06, AU-07, AU-05)
  'loaded', 'httpStatus', 'retryable', 'ttfbMs', 'domContentLoadedMs', 'loadMs', 'waitingFor', 'pageBusyMs', 'waitedForPersonMs',
  // why a step was slow or failed (AU-12); slowestRequest is origin + path only. busyIndicator is page text: verbose only.
  'likelyCause', 'slowestRequest', 'pendingRequests', 'readyState', 'slowSteps',
  // perf wave 1: how long the call waited for the page to settle before acting (a number)
  'waitedForSettleMs',
];
/**
 * Per-phase timings an acting result carries (`evidence.timings`, perf wave 1): integer milliseconds per phase plus the
 * number of engine calls. Numbers only — anything else in the object is dropped, so no text can ride along into the log.
 */
const TIMING_KEYS = ['settle', 'resolve', 'attach', 'glide', 'act', 'observe', 'requests', 'panelWait', 'navigationGuard', 'follow', 'conclude', 'total', 'prepare', 'extension', 'engineCalls'];
const MAX_TIMING_MS = 24 * 60 * 60 * 1000;
const CLICK_MODIFIERS = new Set(['Alt', 'Control', 'Meta', 'Shift']);
const PLAIN_ARGS = [
  // click variants (perf wave 1): enum and integer, never text
  'button', 'clickCount',
  'key', 'direction', 'amount', 'timeoutMs', 'maxElements', 'includeText', 'maxTextChars', 'within', 'tabId',
  'name', 'startAt', 'version', 'action', 'restoreVersion', 'limit', 'includeTab', 'waitMs', 'overwrite', 'keepValues',
  'device', 'zoom', 'all',
];

const mode = () => (process.env.BROWSERZAP_LOG || 'standard').toLowerCase();
const logDir = () => path.join(configDir(), 'logs');
const dayFile = (date = new Date()) => path.join(logDir(), `${date.toISOString().slice(0, 10)}.jsonl`);
const clip = (v) => (typeof v === 'string' && v.length > MAX_TEXT ? `${v.slice(0, MAX_TEXT)}…` : v);

/** origin + path only: query strings and fragments often carry tokens or personal data. */
function safeUrl(raw) {
  if (typeof raw !== 'string' || !raw) return undefined;
  // A template URL is not parsed, so a `user:password@` in it is cut out by hand before it is logged.
  if (raw.includes('{{')) return clip(raw.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@?#]*@/i, '$1').split(/[?#]/)[0]);
  try {
    const u = new URL(raw);
    return `${u.origin}${u.pathname}`;
  } catch {
    return '(invalid url)';
  }
}

function logUrl(raw) {
  if (mode() === 'verbose') return safeUrl(raw);
  try {
    const url = new URL(raw);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.origin;
  } catch { /* malformed or templated URL: omit it */ }
  return undefined;
}

function targetOf(target) {
  if (!target || typeof target !== 'object') return undefined;
  const out = {};
  const fields = mode() === 'verbose' ? ['ref', 'role', 'name', 'label', 'text', 'within'] : ['role'];
  for (const key of fields) if (typeof target[key] === 'string') out[key] = clip(target[key]);
  if (typeof target.href === 'string') out.href = logUrl(target.href);
  return out;
}

/** What a call asked for, without values. */
function describeArgs(args = {}) {
  if (!args || typeof args !== 'object') return {};
  const out = {};
  if (args.target) out.target = targetOf(args.target);
  if (args.from) out.from = targetOf(args.from);
  if (args.to) out.to = targetOf(args.to);
  if (Array.isArray(args.path)) out.pathPoints = args.path.length;
  if (args.expect && typeof args.expect === 'object') out.expect = Object.keys(args.expect);
  if (args.url !== undefined) out.url = logUrl(args.url);
  if (args.value !== undefined) out.valueLength = String(args.value).length;
  if (typeof args.text === 'string') out.textLength = args.text.length;
  if (args.option && typeof args.option === 'object') out.option = Object.keys(args.option);
  for (const key of PLAIN_ARGS) {
    if (mode() !== 'verbose' && (key === 'within' || key === 'name')) continue;
    if (args[key] !== undefined && typeof args[key] !== 'object') out[key] = clip(args[key]);
  }
  if (args.params && typeof args.params === 'object') out.params = Object.keys(args.params);
  if (Array.isArray(args.paramSets)) out.paramSets = args.paramSets.length;
  if (Array.isArray(args.steps)) out.steps = args.steps.length;
  if (args.approvalId) out.approval = true;
  if (typeof args.message === 'string') out.messageLength = args.message.length;
  // form_fill: how many fields, never their targets' values (each field is logged as its own step, `via: form_fill`).
  if (Array.isArray(args.fields)) out.fields = args.fields.length;
  if (args.submit === true) out.submit = true;
  if (Array.isArray(args.modifiers)) out.modifiers = args.modifiers.filter((m) => CLICK_MODIFIERS.has(m));
  return out;
}

/** `evidence.timings` reduced to known keys with whole, non-negative, bounded numbers; null when nothing is left. */
function timingsOf(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const key of TIMING_KEYS) {
    const value = Object.hasOwn(raw, key) ? raw[key] : undefined;
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_TIMING_MS) out[key] = Math.round(value);
  }
  return Object.keys(out).length ? out : null;
}

/** What came back, without page text unless verbose. */
function describeResult(env = {}) {
  const out = { ok: env.ok === true, state: env.state };
  if (env.error?.code) out.code = env.error.code;
  const page = logUrl(env.page?.url);
  if (page) out.page = page;
  const evidence = {};
  for (const key of EVIDENCE_KEYS) {
    if (key === 'slowestRequest' && mode() !== 'verbose') continue;
    if (env.evidence?.[key] !== undefined) evidence[key] = env.evidence[key];
  }
  const timings = timingsOf(env.evidence?.timings);
  if (timings) evidence.timings = timings;
  if (Object.keys(evidence).length) out.evidence = evidence;
  if (Array.isArray(env.candidates)) out.candidates = env.candidates.length;
  if (mode() === 'verbose') {
    if (env.evidence?.busyIndicator) (out.evidence ??= {}).busyIndicator = env.evidence.busyIndicator;
    out.summary = env.summary;
    if (env.nextAction) out.nextAction = env.nextAction;
  }
  return out;
}

let pruned = false;
function prune() {
  if (pruned) return;
  pruned = true;
  const cutoff = Date.now() - KEEP_DAYS * 86_400_000;
  try {
    for (const file of fs.readdirSync(logDir())) {
      const day = Date.parse(file.slice(0, 10));
      if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(file) && day < cutoff) fs.unlinkSync(path.join(logDir(), file));
    }
  } catch { /* nothing to prune */ }
}

/**
 * @param {{ session: string, client: () => string }} who
 * @returns {{ write(entry: object): void, file(): string }}
 */
/**
 * One file call per entry (audit AU-21): the folder is created once per
 * process and per folder, and the day file's size is read once per day file
 * and then tracked in memory.
 */
let madeDir = null;
function createSessionLog({ session, client }) {
  let full = false;
  let current = { file: null, size: 0 };
  function write(entry) {
    if (mode() === 'off') return;
    try {
      const dir = logDir();
      if (madeDir !== dir) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        madeDir = dir;
      }
      prune();
      const file = dayFile();
      if (current.file !== file) {
        let size = 0;
        try {
          size = fs.statSync(file).size;
        } catch { /* a new day */ }
        current = { file, size };
        full = false;
      }
      if (current.size > MAX_DAY_BYTES) {
        if (!full) fs.appendFileSync(file, `${JSON.stringify({ ts: new Date().toISOString(), session, kind: 'log_full', note: 'Daily log limit reached; further entries today are dropped.' })}\n`);
        full = true;
        return;
      }
      const line = `${JSON.stringify({ ts: new Date().toISOString(), session, client: client(), ...entry })}\n`;
      fs.appendFileSync(file, line, { mode: 0o600 });
      current.size += Buffer.byteLength(line);
    } catch {
      // logging must never break a call; look at the folder again next time
      madeDir = null;
    }
  }
  return { write, file: () => dayFile() };
}

/** The last `limit` entries from the newest `days` daily files, optionally for one session. */
function readLog({ days = 2, limit = 50, session } = {}) {
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const file = dayFile(new Date(Date.now() - i * 86_400_000));
    let lines = [];
    try {
      lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    } catch {
      continue;
    }
    for (const line of lines) {
      try {
        const entry = JSON.parse(line);
        if (!session || entry.session === session) out.push(entry);
      } catch { /* skip a torn line */ }
    }
  }
  return out.slice(-limit);
}

/** The value at quantile q (0..1) of sorted numbers, nearest rank. */
function quantile(sorted, q) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}

/**
 * `npm run logs -- --timings`: p50 / p90 per tool of the total time (`ms`) and of every phase in `evidence.timings`,
 * from the given log entries. Rows are sorted by call count. Only numbers are read.
 * @returns {Array<{ tool: string, calls: number, withTimings: number, ms: { p50: number|null, p90: number|null },
 *   phases: Record<string, { p50: number|null, p90: number|null, n: number }> }>}
 */
function timingStats(entries) {
  /** @type {Map<string, { ms: number[], withTimings: number, phases: Map<string, number[]> }>} */
  const byTool = new Map();
  for (const e of entries) {
    if (!e || typeof e.tool !== 'string' || (e.kind !== 'tool' && e.kind !== 'workflow_step')) continue;
    const row = byTool.get(e.tool) ?? { ms: [], withTimings: 0, phases: new Map() };
    byTool.set(e.tool, row);
    if (typeof e.ms === 'number' && Number.isFinite(e.ms)) row.ms.push(e.ms);
    const timings = timingsOf(e.evidence?.timings);
    if (!timings) continue;
    row.withTimings += 1;
    for (const [key, value] of Object.entries(timings)) {
      if (!row.phases.has(key)) row.phases.set(key, []);
      row.phases.get(key).push(value);
    }
  }
  const stat = (values) => {
    const sorted = values.slice().sort((a, b) => a - b);
    return { p50: quantile(sorted, 0.5), p90: quantile(sorted, 0.9) };
  };
  return [...byTool.entries()]
    .map(([tool, row]) => ({
      tool,
      calls: row.ms.length,
      withTimings: row.withTimings,
      ms: stat(row.ms),
      phases: Object.fromEntries(TIMING_KEYS.filter((k) => row.phases.has(k)).map((k) => [k, { ...stat(row.phases.get(k)), n: row.phases.get(k).length }])),
    }))
    .sort((a, b) => b.calls - a.calls || a.tool.localeCompare(b.tool));
}

module.exports = {
  createSessionLog, readLog, describeArgs, describeResult, timingsOf, timingStats, safeUrl, logDir, dayFile, KEEP_DAYS, TIMING_KEYS,
};
