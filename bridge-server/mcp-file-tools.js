'use strict';

/**
 * BrowserZap — the tools that touch files on this computer: downloads, saved HARs and file_upload.
 *
 * What a click or Enter downloaded (and browser_downloads), the page_har result written next to the screenshots
 * instead of returned when it is too large (or `save: true`), and the checks every file_upload path passes before
 * anything reaches the browser. It was the "HAR files", "Downloads" and "File upload" sections of mcp-server.js and
 * moved here unchanged. The HAR and upload code is stateless and exported as plain functions; the downloads side
 * keeps a little state (the Downloads folder, a folder watcher, when this server started), one set per
 * `createDownloadTools` call.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const chromeLauncher = require('./chrome-launcher');
const downloads = require('./downloads');
const screenshots = require('./screenshots');
const { secretLooking, isInside } = require('./upload-guard');
const { configDir } = require('./secret');
const { errorEnvelope, okEnvelope } = require('./executor');
const { MAX_HAR_BYTES } = require('./limits');

// ─── HAR files (0.9.1, page_har) ─────────────────────────────────────────────

/**
 * The HAR 1.2 JSON inside a result, as text: the extension sends the JSON itself (a string, `payload.har`), and a
 * HAR object is accepted too. It is looked for in the payload, then under `data` / `evidence`. Null when the result
 * carries no HAR (an error, or a build that answers otherwise).
 */
function harJsonOf(env) {
  for (const candidate of [env?.har, env?.data?.har, env?.evidence?.har]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate;
    if (candidate && typeof candidate === 'object' && candidate.log && Array.isArray(candidate.log.entries)) {
      try {
        return JSON.stringify(candidate);
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** "12 KB" — a size a person reads, instead of a raw byte count. */
function describeBytes(bytes) {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * page_har { save }: write the tab's HAR into the screenshots folder (same folder, same 0700/0600 permissions as a
 * screenshot) and keep only its path in the result, so a report or a diff tool can read it later. Bounded by
 * MAX_HAR_BYTES before anything is written: a log that big is refused and omitted rather than returned inline. The HAR
 * holds URLs and headers of the person's own pages, so it never leaves this computer.
 *
 * The file name is generated here (`har-<time>-<random>.har`), never taken from an argument, and the joined path is
 * checked to be directly inside the folder, so a save can never write outside it.
 */
/** The largest HAR returned in a result; anything bigger is only saved. */
const MAX_INLINE_HAR_BYTES = 100_000;

async function saveHarFileAsync(env) {
  const json = harJsonOf(env);
  if (json === null) {
    env.nextAction = typeof env.nextAction === 'string' && env.nextAction
      ? env.nextAction
      : 'The result carried no HAR to save; check the page loaded, then call page_har again.';
    return;
  }
  const bytes = Buffer.byteLength(json, 'utf8');
  if (bytes > MAX_HAR_BYTES) {
    // Do not dump an oversized (> 4 MiB) HAR inline over stdio (SEC L-5).
    delete env.har;
    if (env.data) delete env.data.har;
    if (env.evidence) delete env.evidence.har;
    env.nextAction = `The HAR is ${describeBytes(bytes)} (the limit is ${describeBytes(MAX_HAR_BYTES)}) and was omitted: reload the tab and capture a shorter session.`;
    return;
  }
  const dir = screenshots.screenshotDir();
  const file = path.join(dir, `har-${Date.now()}-${crypto.randomUUID().slice(0, 8)}.har`);
  const inside = path.relative(path.resolve(dir), path.resolve(file));
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) {
    env.nextAction = `The HAR was not written: its path was outside ${dir}. Read the entries in the result instead.`;
    return;
  }
  try {
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
    await fs.promises.writeFile(file, json, { mode: 0o600 });
    env.harPath = file;
    if (typeof env.summary === 'string') env.summary = `${env.summary} Saved to ${file} (${describeBytes(bytes)}).`;
  } catch (err) {
    env.nextAction = `The HAR could not be written to ${dir}: ${err.message}. Read the entries in the result instead.`;
  }
}

function saveHarFile(env) {
  const json = harJsonOf(env);
  if (json === null) {
    env.nextAction = typeof env.nextAction === 'string' && env.nextAction
      ? env.nextAction
      : 'The result carried no HAR to save; check the page loaded, then call page_har again.';
    return;
  }
  const bytes = Buffer.byteLength(json, 'utf8');
  if (bytes > MAX_HAR_BYTES) {
    // Do not dump an oversized (> 4 MiB) HAR inline over stdio (SEC L-5).
    delete env.har;
    if (env.data) delete env.data.har;
    if (env.evidence) delete env.evidence.har;
    env.nextAction = `The HAR is ${describeBytes(bytes)} (the limit is ${describeBytes(MAX_HAR_BYTES)}) and was omitted: reload the tab and capture a shorter session.`;
    return;
  }
  const dir = screenshots.screenshotDir();
  const file = path.join(dir, `har-${Date.now()}-${crypto.randomUUID().slice(0, 8)}.har`);
  const inside = path.relative(path.resolve(dir), path.resolve(file));
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) {
    env.nextAction = `The HAR was not written: its path was outside ${dir}. Read the entries in the result instead.`;
    return;
  }
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, json, { mode: 0o600 });
    env.harPath = file;
    if (typeof env.summary === 'string') env.summary = `${env.summary} Saved to ${file} (${describeBytes(bytes)}).`;
  } catch (err) {
    env.nextAction = `The HAR could not be written to ${dir}: ${err.message}. Read the entries in the result instead.`;
  }
}

// ─── Downloads (ROADMAP 0.5.4) ───────────────────────────────────────────────

function createDownloadTools() {
  /** When this MCP server started: browser_downloads lists what arrived since then by default. */
  const SESSION_STARTED_AT = Date.now();
  let downloadDirCache = null;
  const downloadFolder = () => (downloadDirCache ??= downloads.downloadDir());

  /**
   * What a click or Enter downloaded (F17). The first one starts a watcher on the Downloads folder; with it, a call
   * reads only the names created during it. Without one (it could not be started, or it failed), the folder's names
   * are read before and after the call, as before. A failed start is retried at most once a minute.
   */
  const WATCH_RETRY_MS = 60_000;
  const downloadWatch = {
    watcher: null,
    triedAt: 0,
    before() {
      if (!this.watcher?.healthy() && Date.now() - this.triedAt >= WATCH_RETRY_MS) {
        this.triedAt = Date.now();
        this.watcher?.close();
        this.watcher = downloads.createArrivalWatcher(downloadFolder());
      }
      return this.watcher?.healthy() ? { since: Date.now() } : { names: downloads.names(downloadFolder()) };
    },
    arrived(before) {
      if (before.names) return downloads.arrived(before.names, downloadFolder());
      return this.watcher ? this.watcher.arrivedSince(before.since) : [];
    },
  };

  /** A file that appeared in the Downloads folder during a click is said in its result. */
  function noteDownloads(env, before) {
    const started = downloadWatch.arrived(before);
    if (started.length === 0) return;
    env.evidence = { ...(env.evidence ?? {}), downloads: started };
    if (typeof env.summary === 'string') {
      env.summary = `${env.summary} It started a download: ${started.map(downloads.describe).join(', ')}.`;
    }
    if (started.some((d) => d.state === 'in_progress') && !env.nextAction) {
      env.nextAction = 'Call browser_downloads with waitForMs to wait until the download finishes.';
    }
  }

  async function downloadsTool(traceId, args) {
    const dir = downloadFolder();
    let sinceMs = SESSION_STARTED_AT;
    if (typeof args.since === 'string') {
      const parsed = Date.parse(args.since);
      if (Number.isNaN(parsed)) return errorEnvelope(traceId, 'INVALID_ARGUMENT', 'since must be an ISO date and time, e.g. 2026-10-29T10:00:00Z.');
      sinceMs = parsed;
    }
    const waitMs = Number.isInteger(args.waitForMs) ? args.waitForMs : 0;
    const { entries, timedOut } = waitMs > 0
      ? await downloads.waitFor(dir, sinceMs, waitMs)
      : { entries: downloads.since(dir, sinceMs), timedOut: false };
    const running = entries.filter((e) => e.state === 'in_progress').length;
    let summary = entries.length === 0
      ? `No downloads in ${dir} since ${new Date(sinceMs).toISOString()}${timedOut ? ` (waited ${waitMs} ms)` : ''}.`
      : `${entries.length} download(s)${running ? `, ${running} still in progress` : ', all complete'}: ${entries.slice(-5).map(downloads.describe).join(', ')}.`;
    // Nothing arrived and Chrome asks where to save: the person is probably looking at a "Save as" dialog.
    const asks = entries.length === 0 ? downloads.asksWhereToSave({ dataDir: chromeLauncher.userDataDir() }) : null;
    if (asks) summary = `${summary} ${downloads.ASK_HINT}`;
    return okEnvelope(traceId, summary, { downloads: entries, folder: dir }, { timedOut, ...(asks ? { chromeAsksWhereToSave: true } : {}) });
  }

  return { downloadFolder, downloadWatch, noteDownloads, downloadsTool };
}

// ─── File upload (ROADMAP 0.5.4) ─────────────────────────────────────────────

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

/**
 * Check a file_upload path before anything reaches the browser: absolute, an
 * existing regular file, ≤ 50 MB, and inside BROWSERZAP_UPLOAD_DIR when that is
 * set. The extension gets the resolved path plus the name and size it shows in
 * the approval. The file's content is never read here.
 */
function checkUpload(traceId, args) {
  const raw = String(args.path ?? '');
  if (!path.isAbsolute(raw)) {
    return { error: errorEnvelope(traceId, 'INVALID_ARGUMENT', 'path must be an absolute path on this computer.') };
  }
  // Reject NTFS Alternate Data Stream syntax (`file.txt:stream`) on Windows (SEC L-1).
  if (process.platform === 'win32' && path.basename(raw).includes(':')) {
    return { error: errorEnvelope(traceId, 'POLICY_BLOCKED', 'Alternate data stream paths are not allowed for file_upload.') };
  }
  let real;
  let stat;
  try {
    real = fs.realpathSync.native(raw); // .native expands Windows 8.3 short names and drops NTFS stream suffixes
    stat = fs.statSync(real);
  } catch {
    return { error: errorEnvelope(traceId, 'INVALID_ARGUMENT', `No file at ${raw}.`) };
  }
  if (!stat.isFile()) return { error: errorEnvelope(traceId, 'INVALID_ARGUMENT', `${raw} is not a file.`) };
  // A page can try to talk the agent into uploading secrets (prompt injection).
  // The person approves every file, and these are refused even then.
  const secret = secretLooking(real, configDir());
  if (secret) {
    return { error: errorEnvelope(traceId, 'POLICY_BLOCKED', `${path.basename(real)} looks like ${secret}; file_upload never sends it.`, 'Choose the document the task needs, or ask the user to attach it themselves.') };
  }
  if (stat.size > MAX_UPLOAD_BYTES) {
    return { error: errorEnvelope(traceId, 'INVALID_ARGUMENT', `${path.basename(real)} is ${Math.round(stat.size / 1048576)} MB; file_upload takes files up to 50 MB.`) };
  }
  const dir = process.env.BROWSERZAP_UPLOAD_DIR;
  if (dir) {
    let allowed;
    try { allowed = fs.realpathSync.native(dir); } catch { allowed = path.resolve(dir); }
    if (!isInside(allowed, real)) {
      return { error: errorEnvelope(traceId, 'POLICY_BLOCKED', `Uploads are limited to ${allowed} (BROWSERZAP_UPLOAD_DIR).`) };
    }
  }
  return { args: { ...args, path: real, fileName: path.basename(real), sizeBytes: stat.size } };
}

module.exports = { createDownloadTools, harJsonOf, saveHarFile, saveHarFileAsync, MAX_INLINE_HAR_BYTES, checkUpload };
