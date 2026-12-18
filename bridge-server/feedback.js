/**
 * BrowserZap — Comment mode batches kept on this device (docs/COMMENT_MODE.md).
 *
 * The person's comments arrive from the side panel in one `feedback_submit`
 * panel request and are written here for the agent's `feedback_get`:
 *
 *   <config dir>/feedback/<batch id>/batch.json   comments, element details, component, page
 *   <config dir>/feedback/<batch id>/c<n>.png      the element screenshot (sensitive fields covered)
 *   <config dir>/feedback/<batch id>/c<n>-a<k>.*   images the person attached
 *
 * Folders are 0700 and files 0600. Nothing is uploaded anywhere. A batch is
 * kept BROWSERZAP_FEEDBACK_DAYS days (default 7) and at most MAX_BATCHES
 * batches; the oldest go first. Comments never contain form values: the
 * extension sends labels and element details only.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { configDir } = require('./secret');

const DEFAULT_KEEP_DAYS = 7;
const MAX_BATCHES = 50;
const MAX_COMMENTS = 30;
const MAX_ATTACHMENTS = 3;
const MAX_IMAGE_CHARS = 6 * 1024 * 1024;
const ID_RE = /^fb-\d{14}-[0-9a-f]{6}$/;
const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
/** The only file names saveBatch writes into a batch folder: c<n>.png and c<n>-a<k>.<ext>. */
const STORED_FILE_RE = /^c\d{1,3}(?:-a\d{1,2})?\.(?:png|jpg|webp|gif)$/;

class FeedbackError extends Error {
  constructor(message) {
    super(message);
    this.code = 'INVALID_ARGUMENT';
  }
}

const feedbackDir = () => path.join(configDir(), 'feedback');

function keepDays() {
  const raw = process.env.BROWSERZAP_FEEDBACK_DAYS;
  if (raw === undefined || raw === '') return DEFAULT_KEEP_DAYS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 365 ? n : DEFAULT_KEEP_DAYS;
}

const str = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max) : null);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);

function rectOf(r) {
  if (!r || typeof r !== 'object') return null;
  return { x: num(r.x), y: num(r.y), width: num(r.width), height: num(r.height) };
}

/** Plain JSON of bounded size: target objects are small; anything deeper or larger is dropped. */
function smallJson(value, maxChars = 2000) {
  try {
    const text = JSON.stringify(value);
    return text && text.length <= maxChars ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

function elementOf(info) {
  const i = info && typeof info === 'object' ? info : {};
  return {
    role: str(i.role, 60),
    name: str(i.name, 300),
    target: smallJson(i.target),
    targetUnique: i.targetUnique === true,
    tag: str(i.tag, 40),
    id: str(i.id, 200),
    testId: str(i.testId, 200),
    classes: Array.isArray(i.classes) ? i.classes.map((c) => str(c, 100)).filter(Boolean).slice(0, 6) : [],
    domPath: str(i.domPath, 600),
    text: str(i.text, 200),
    sensitive: i.sensitive === true ? true : undefined,
    rect: rectOf(i.rect),
  };
}

function componentOf(c) {
  if (!c || typeof c !== 'object') return null;
  const source = c.source && typeof c.source === 'object' && typeof c.source.file === 'string'
    ? { file: str(c.source.file, 400), line: num(c.source.line), column: num(c.source.column) }
    : null;
  return {
    framework: str(c.framework, 20),
    component: str(c.component, 100),
    chain: Array.isArray(c.chain) ? c.chain.map((n) => str(n, 100)).filter(Boolean).slice(0, 5) : [],
    source,
  };
}

function pageOf(p, { optional = false } = {}) {
  const page = p && typeof p === 'object' ? p : {};
  const url = str(page.url, 2000);
  if (!url || !/^https?:\/\//i.test(url)) {
    // A message typed in the side panel may come from a tab with no web page (chrome://, a new tab).
    if (optional) return null;
    throw new FeedbackError('Every comment needs the http(s) page it was made on.');
  }
  return {
    url: redactPageUrl(url),
    title: str(page.title, 200),
    viewport: page.viewport && typeof page.viewport === 'object' ? { width: num(page.viewport.width), height: num(page.viewport.height) } : null,
  };
}

function imageData(data, what) {
  if (typeof data !== 'string' || !data) return null;
  if (data.length > MAX_IMAGE_CHARS) throw new FeedbackError(`${what} is too large.`);
  if (!BASE64_RE.test(data)) throw new FeedbackError(`${what} is not a valid image.`);
  return Buffer.from(data, 'base64');
}

function newId(now = new Date()) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `fb-${stamp}-${crypto.randomBytes(3).toString('hex')}`;
}

/** Written beside the file and renamed over it, so a crash or a reader never sees half a file (SEC-M12). */
function writePrivate(file, content) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Query or fragment names that carry a credential (OAuth and API tokens, sessions, signatures, passwords). */
const CREDENTIAL_PARAM_RE = /(^|[-_.])(access[-_]?token|id[-_]?token|refresh[-_]?token|token|secret|client[-_]?secret|password|passwd|pwd|pass|api[-_]?key|apikey|key|auth|authorization|bearer|jwt|session|sessionid|sid|sig|signature|credential|credentials|otp)($|[-_.])/i;
const JWT_RE = /^eyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*$/;

/** The value of a query or fragment parameter, or the whole parameter when it is not credential-looking. */
function redactParams(text) {
  return text.split('&').map((pair) => {
    const eq = pair.indexOf('=');
    if (eq < 0) return pair;
    const name = pair.slice(0, eq);
    let value = pair.slice(eq + 1);
    try { value = decodeURIComponent(value); } catch { /* keep it as sent */ }
    // `code` is a credential only in the long single-use form OAuth sends; a short one is a promo or a country code.
    const secret = (CREDENTIAL_PARAM_RE.test(name.replace(/([a-z])([A-Z])/g, '$1_$2')) && !/token[-_]?type/i.test(name)) || JWT_RE.test(value) || (/^code$/i.test(name) && value.length >= 20);
    return secret ? `${name}=%5Bredacted%5D` : pair;
  }).join('&');
}

/**
 * A page URL as it is stored: no `user:password@`, and no credential in the query or the fragment (a comment batch stays
 * on disk for days). Ordinary queries stay, because the agent opens the page again with them.
 */
function redactPageUrl(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return url.split(/[?#]/)[0]; }
  parsed.username = '';
  parsed.password = '';
  const query = parsed.search.slice(1);
  parsed.search = query ? redactParams(query) : '';
  const fragment = parsed.hash.slice(1);
  // A fragment such as #access_token=... is a parameter list; a plain anchor (#pricing) is kept.
  parsed.hash = fragment.includes('=') ? redactParams(fragment) : fragment;
  return parsed.href;
}

/** Check and store one batch. Returns { id, dir, count }. Throws FeedbackError on bad input. */
function saveBatch(batch, { now = new Date() } = {}) {
  const comments = batch && Array.isArray(batch.comments) ? batch.comments : null;
  if (!comments || comments.length === 0) throw new FeedbackError('The batch has no comments.');
  if (comments.length > MAX_COMMENTS) throw new FeedbackError(`A batch holds at most ${MAX_COMMENTS} comments.`);

  const id = newId(now);
  const dir = path.join(feedbackDir(), id);
  const files = [];
  const stored = comments.map((c, index) => {
    if (!c || typeof c !== 'object') throw new FeedbackError(`Comment ${index + 1} is not an object.`);
    const text = str(c.text, 2000)?.trim();
    if (!text) throw new FeedbackError(`Comment ${index + 1} has no text.`);
    const n = Number.isInteger(c.n) && c.n > 0 && c.n < 1000 ? c.n : index + 1;
    const shot = imageData(c.screenshot, `The screenshot of comment ${n}`);
    const attachments = Array.isArray(c.attachments) ? c.attachments.slice(0, MAX_ATTACHMENTS) : [];
    // kind "message": typed in the side panel's message box, not pinned to an element.
    const message = c.kind === 'message';
    const entry = {
      n,
      kind: message ? 'message' : 'comment',
      text,
      page: pageOf(c.page, { optional: message }),
      element: message ? null : elementOf(c.info),
      component: componentOf(c.component),
      screenshot: null,
      attachments: [],
      createdAt: num(c.createdAt),
    };
    if (shot) {
      entry.screenshot = `c${n}.png`;
      files.push([entry.screenshot, shot]);
    }
    attachments.forEach((a, k) => {
      const ext = a && IMAGE_TYPES[a.mimeType];
      const data = ext ? imageData(a.data, `Image ${k + 1} of comment ${n}`) : null;
      if (!data) return;
      const name = `c${n}-a${k + 1}.${ext}`;
      entry.attachments.push(name);
      files.push([name, data]);
    });
    return entry;
  });

  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const [name, data] of files) writePrivate(path.join(dir, name), data);
  // The agent session this batch is for (the owner of the panel's tab); null means any agent may read it.
  const session = typeof batch.session === 'string' && /^[\w-]{1,64}$/.test(batch.session) ? batch.session : null;
  // The tab the person wrote from: whoever reads the batch answers there, even when no agent owned the tab.
  const tabId = Number.isInteger(batch.tabId) && batch.tabId >= 0 ? batch.tabId : null;
  const record = { id, createdAt: now.toISOString(), session, tabId, delivered: false, deliveredAt: null, comments: stored };
  writePrivate(path.join(dir, 'batch.json'), JSON.stringify(record, null, 2));
  prune({ now: now.getTime() });
  return { id, dir, count: stored.length };
}

function readBatch(id) {
  if (!ID_RE.test(id)) return null;
  try {
    const batch = JSON.parse(fs.readFileSync(path.join(feedbackDir(), id, 'batch.json'), 'utf8'));
    // A hand-edited file may hold anything where the comments should be.
    if (batch && typeof batch === 'object') batch.comments = Array.isArray(batch.comments) ? batch.comments.filter((c) => c && typeof c === 'object') : [];
    return batch;
  } catch {
    return null;
  }
}

function batchIds() {
  try {
    return fs.readdirSync(feedbackDir()).filter((d) => ID_RE.test(d)).sort();
  } catch {
    return [];
  }
}

/** A batch addressed to another agent session is not this session's to read. */
function forSession(batch, session) {
  return !session || !batch.session || batch.session === session;
}

/** Newest first (oldest first with `oldest`): { id, createdAt, count, pages, delivered, session }. */
function list({ includeDelivered = false, session = null, oldest = false } = {}) {
  const ids = batchIds();
  return (oldest ? ids : ids.reverse())
    .map((id) => readBatch(id))
    .filter((b) => b && (includeDelivered || !b.delivered) && forSession(b, session))
    .map((b) => ({
      id: b.id,
      createdAt: b.createdAt,
      count: Array.isArray(b.comments) ? b.comments.length : 0,
      pages: [...new Set((Array.isArray(b.comments) ? b.comments : []).map((c) => c.page?.url).filter(Boolean))].slice(0, 5),
      delivered: b.delivered,
      session: b.session ?? null,
    }));
}

/** One batch with absolute file paths, or the newest (`oldest`: oldest) one not yet delivered to this session. */
function get(id, { session = null, oldest = false } = {}) {
  const chosen = id ?? list({ session, oldest })[0]?.id;
  const batch = chosen ? readBatch(chosen) : null;
  if (!batch || !forSession(batch, session)) return null;
  // The folder is the one that was asked for, never what batch.json says its id is, and a file name from batch.json is
  // only taken when it is one this module writes: a name such as "..\\..\\x" would otherwise be read and sent inline (SEC-M5).
  const dir = path.join(feedbackDir(), chosen);
  const inside = (name) => (typeof name === 'string' && STORED_FILE_RE.test(name) ? path.join(dir, name) : null);
  return {
    ...batch,
    id: chosen,
    dir,
    comments: (Array.isArray(batch.comments) ? batch.comments : []).map((c) => ({
      ...c,
      screenshot: inside(c.screenshot),
      attachments: (Array.isArray(c.attachments) ? c.attachments : []).map(inside).filter(Boolean),
    })),
  };
}

/**
 * A message addressed to an agent that has gone must not stay unreadable. Every
 * undelivered batch stamped with a session that is not live loses the stamp
 * (null = any agent may read it). Called when an agent session ends, and once at
 * bridge start, which sweeps whatever a killed bridge left behind.
 */
function releaseOrphans({ session = null, liveSessionIds = new Set() } = {}) {
  let released = 0;
  for (const id of batchIds()) {
    const batch = readBatch(id);
    if (!batch || batch.delivered || !batch.session) continue;
    if (session && batch.session !== session) continue;
    if (liveSessionIds.has(batch.session)) continue;
    batch.session = null;
    writePrivate(path.join(feedbackDir(), id, 'batch.json'), JSON.stringify(batch, null, 2));
    released++;
  }
  return released;
}

function markDelivered(id, { now = new Date() } = {}) {
  const batch = readBatch(id);
  if (!batch || batch.delivered) return false;
  batch.delivered = true;
  batch.deliveredAt = now.toISOString();
  writePrivate(path.join(feedbackDir(), id, 'batch.json'), JSON.stringify(batch, null, 2));
  return true;
}

function pendingCount({ session = null } = {}) {
  return list({ session }).length;
}

/** Delete batches older than the retention, and the oldest beyond MAX_BATCHES. Never throws. */
function prune({ now = Date.now(), days = keepDays() } = {}) {
  const cutoff = now - days * 86_400_000;
  const ids = batchIds();
  let removed = 0;
  ids.forEach((id, index) => {
    const batch = readBatch(id);
    const created = batch ? Date.parse(batch.createdAt) : 0;
    if (created < cutoff || index < ids.length - MAX_BATCHES) {
      try {
        fs.rmSync(path.join(feedbackDir(), id), { recursive: true, force: true });
        removed++;
      } catch { /* in use: next time */ }
    }
  });
  return removed;
}

/**
 * A pause of at most `ms` that ends early when `wake()` is called (feedback_wait's poll interval). Waking clears the
 * timer, so an early wake leaves no timer behind that holds the process for the rest of the interval.
 */
function wakeableDelay(ms) {
  let timer;
  let wake;
  const promise = new Promise((resolve) => {
    timer = setTimeout(resolve, ms);
    wake = () => {
      clearTimeout(timer);
      resolve();
    };
  });
  return { promise, wake };
}

module.exports = { saveBatch, list, get, markDelivered, pendingCount, releaseOrphans, prune, feedbackDir, wakeableDelay, FeedbackError, MAX_COMMENTS };
