/**
 * BrowserZap — the workflow store: <config dir>/workflows/<name>.json, written
 * atomically, 0600 (docs/WORKFLOWS.md, ADR-005).
 *
 * Every read goes back through normalise(), so a hand-edited file gets the same
 * checks as a new one; every name goes through checkName() before it becomes a
 * path (fileFor); a file larger than MAX_FILE_BYTES is neither written nor read.
 * Holds the one piece of state, the summary cache used by list().
 */

'use strict';

const fs = require('fs');
const path = require('path');

const { configDir } = require('./secret');
const { writeFileAtomic } = require('./fs-util');
const { SCHEMA_VERSION, NAME_PATTERN, WorkflowError, checkName, normalise } = require('./workflow-schema');

const MAX_FILE_BYTES = 512 * 1024;

// ─── Store ───────────────────────────────────────────────────────────────────

function workflowsDir() {
  return path.join(configDir(), 'workflows');
}

function fileFor(name) {
  checkName(name);
  return path.join(workflowsDir(), `${name}.json`);
}

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = `${JSON.stringify(data, null, 2)}\n`;
  if (Buffer.byteLength(body) > MAX_FILE_BYTES) {
    throw new WorkflowError('INVALID_ARGUMENT', `The workflow is larger than ${MAX_FILE_BYTES / 1024} KiB.`);
  }
  writeFileAtomic(file, body, { unique: true });
}

function readJson(file) {
  const stat = fs.statSync(file);
  if (stat.size > MAX_FILE_BYTES) throw new WorkflowError('INVALID_ARGUMENT', `${path.basename(file)} is too large to be a workflow.`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function exists(name) {
  return fs.existsSync(fileFor(name));
}

/** Load and re-validate a saved workflow; a hand-edited file gets the same checks as a new one. */
function load(name) {
  const file = fileFor(name);
  if (!fs.existsSync(file)) {
    throw new WorkflowError('WORKFLOW_NOT_FOUND', `No workflow named "${name}".`, 'Call workflow_list to see saved workflows.');
  }
  let data;
  try {
    data = readJson(file);
  } catch (err) {
    if (err instanceof WorkflowError) throw err;
    throw new WorkflowError('INVALID_ARGUMENT', `Workflow "${name}" is not valid JSON: ${err.message}`);
  }
  return normalise(data, { name });
}

/**
 * Parsed summaries by file, reused while the file's modification time and size
 * are unchanged; a hand-edited file is read again (audit AU-22).
 * @type {Map<string, { mtimeMs: number, size: number, summary: object }>}
 */
const listCache = new Map();

function list() {
  let entries = [];
  try {
    entries = fs.readdirSync(workflowsDir(), { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  const seen = new Set();
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const name = entry.name.slice(0, -5);
    if (!NAME_PATTERN.test(name)) continue;
    const file = path.join(workflowsDir(), entry.name);
    seen.add(file);
    let stat = null;
    try {
      stat = fs.statSync(file);
    } catch { /* removed meanwhile */ }
    const cached = listCache.get(file);
    if (stat && cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      out.push(cached.summary);
      continue;
    }
    let summary;
    try {
      summary = summaryOf(load(name));
    } catch (err) {
      summary = { name, broken: err.message };
    }
    if (stat) listCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, summary });
    out.push(summary);
  }
  for (const file of listCache.keys()) if (!seen.has(file)) listCache.delete(file);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function count() {
  return list().length;
}

function summaryOf(wf) {
  return {
    name: wf.name,
    description: wf.description,
    version: wf.version,
    steps: wf.steps.length,
    params: Object.keys(wf.params),
    origins: wf.origins,
    ...(wf.pace ? { pace: wf.pace } : {}),
    updatedAt: wf.updatedAt,
  };
}

/**
 * Save a workflow definition. Increments the version when the name exists
 * (which requires `overwrite`). Returns the stored workflow.
 */
function save(definition, { overwrite = false } = {}) {
  const now = new Date().toISOString();
  const wf = normalise({ ...definition, schema: SCHEMA_VERSION }, { name: definition.name });
  let previous = null;
  if (exists(wf.name)) {
    if (!overwrite) {
      throw new WorkflowError('INVALID_ARGUMENT', `A workflow named "${wf.name}" already exists.`,
        'Pass overwrite: true to save a new version, or choose another name.');
    }
    try {
      previous = load(wf.name);
    } catch {
      previous = null;
    }
  }
  wf.version = (previous?.version ?? 0) + 1;
  // Deletion leaves history intact. Recreating or restoring must never replace an old version.
  const history = path.join(workflowsDir(), '.history', wf.name);
  if (fs.existsSync(path.join(history, `v${wf.version}.json`))) {
    for (const entry of fs.readdirSync(history)) {
      const match = /^v(\d+)\.json$/.exec(entry);
      if (match && Number.isSafeInteger(Number(match[1]) + 1)) {
        wf.version = Math.max(wf.version, Number(match[1]) + 1);
      }
    }
  }
  wf.createdAt = previous?.createdAt ?? now;
  wf.updatedAt = now;
  writeAtomic(fileFor(wf.name), wf);
  listCache.delete(fileFor(wf.name));
  return wf;
}

function remove(name) {
  const file = fileFor(name);
  if (!fs.existsSync(file)) throw new WorkflowError('WORKFLOW_NOT_FOUND', `No workflow named "${name}".`);
  fs.unlinkSync(file);
  listCache.delete(file);
}

module.exports = {
  workflowsDir,
  writeAtomic,
  exists,
  load,
  list,
  count,
  summaryOf,
  save,
  remove,
};
