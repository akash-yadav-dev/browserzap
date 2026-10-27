/**
 * BrowserZap — parameter sets for a batch, from a CSV or JSON text
 * (docs/WORKFLOWS.md §4.9). Used by the side panel's "Run for many" box and by
 * `browserzap run --params <file>`.
 *
 * CSV: the first row names the workflow's parameters; each later row is one
 * set. RFC 4180 quoting ("a, b", "say ""hi"""), a UTF-8 BOM, CRLF and blank
 * lines are accepted. A workflow with one parameter may also be given a plain
 * list, one value per line, with no header.
 *
 * JSON: an array of { param: "value" } objects.
 *
 * The values are returned to the caller and never stored or logged here.
 */

'use strict';

/** The most sets one batch takes (workflow_run's paramSets limit). */
const MAX_SETS = 50;
const MAX_TEXT_BYTES = 1024 * 1024;

class ParamSetError extends Error {
  constructor(message) {
    super(message);
    this.code = 'INVALID_ARGUMENT';
  }
}

/** RFC 4180 rows. Quoted fields may hold commas, quotes ("") and line breaks. */
function csvRows(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      field += c;
      i += 1;
      continue;
    }
    if (c === '"' && field === '') {
      quoted = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      if (c === '\r' && text[i + 1] === '\n') i += 1;
    } else {
      field += c;
    }
    i += 1;
  }
  if (quoted) throw new ParamSetError('The CSV has a quote that is never closed.');
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  // Blank lines are not sets.
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ''));
}

/**
 * Parse `text` into parameter sets for a workflow with the given parameter
 * names. Every column must be a parameter; every parameter without a default
 * must have a column (defaults fill the rest when the workflow is run).
 *
 * @param {string} text
 * @param {{ params: Record<string, { default?: string }> }} wf
 * @returns {{ paramSets: Array<Record<string, string>>, labels: string[] }}
 */
function parseParamSets(text, wf) {
  if (typeof text !== 'string') throw new ParamSetError('Paste a CSV with a header row, or a JSON array of sets.');
  if (Buffer.byteLength(text) > MAX_TEXT_BYTES) throw new ParamSetError('The list is larger than 1 MiB.');
  const body = text.replace(/^﻿/, '');
  const names = Object.keys(wf.params ?? {});
  const required = names.filter((n) => wf.params[n].default === undefined);

  let sets;
  if (/^\s*\[/.test(body)) {
    let data;
    try {
      data = JSON.parse(body);
    } catch (err) {
      throw new ParamSetError(`The JSON is not valid: ${err.message}`);
    }
    if (!Array.isArray(data) || data.some((s) => !s || typeof s !== 'object' || Array.isArray(s))) {
      throw new ParamSetError('JSON parameter sets must be an array of objects.');
    }
    sets = data.map((set, i) => {
      const out = {};
      for (const [key, value] of Object.entries(set)) {
        if (!names.includes(key)) throw new ParamSetError(`Set ${i + 1}: "${key}" is not a parameter (the workflow has: ${names.join(', ') || 'none'}).`);
        if (typeof value !== 'string') throw new ParamSetError(`Set ${i + 1}: ${key} must be a string.`);
        out[key] = value;
      }
      return out;
    });
  } else {
    const rows = csvRows(body);
    if (rows.length === 0) throw new ParamSetError('The list is empty.');
    const header = rows[0].map((h) => h.trim());
    const isHeader = header.every((h) => names.includes(h));
    let columns;
    let data;
    if (isHeader) {
      columns = header;
      data = rows.slice(1);
    } else if (names.length === 1 && rows.every((r) => r.length === 1)) {
      // One parameter: a plain list of values, one per line.
      columns = names;
      data = rows;
    } else {
      const unknown = header.filter((h) => !names.includes(h));
      throw new ParamSetError(`The first row must name the parameters (${names.join(', ')}); ` +
        `${unknown.map((h) => `"${h}"`).join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not one.`);
    }
    if (new Set(columns).size !== columns.length) throw new ParamSetError('A parameter is named twice in the header row.');
    const missing = required.filter((n) => !columns.includes(n));
    if (missing.length) throw new ParamSetError(`The list has no column for ${missing.join(', ')}.`);
    sets = data.map((row, i) => {
      if (row.length !== columns.length) {
        throw new ParamSetError(`Row ${i + (isHeader ? 2 : 1)} has ${row.length} value(s); the header has ${columns.length}.`);
      }
      const out = {};
      columns.forEach((name, j) => { out[name] = row[j]; });
      return out;
    });
  }
  if (sets.length === 0) throw new ParamSetError('The list has a header but no rows.');
  if (sets.length > MAX_SETS) throw new ParamSetError(`One batch runs at most ${MAX_SETS} sets; this list has ${sets.length}.`);
  // Report labels are positions, never values: a value may be private.
  return { paramSets: sets, labels: sets.map((_, i) => `row ${i + 1}`) };
}

module.exports = { parseParamSets, csvRows, ParamSetError, MAX_SETS };
