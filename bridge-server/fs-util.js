'use strict';
/**
 * One way to replace a file whole: written beside it under a temporary name and renamed over it, so a crash or a
 * reader never sees half a file (SEC-M12), and a failed write leaves the old file as it was.
 *
 * Callers keep what differs between them: JSON formatting, size limits and whether a failure matters (this throws;
 * a caller that treats the file as best effort wraps the call in its own try/catch).
 *
 * The temporary file is created with the file's final mode, so a private file is never readable by others, not even
 * for the moment before the rename.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/**
 * @param {string} file
 * @param {string | Buffer} content
 * @param {object} [options]
 * @param {number} [options.mode=0o600]  Mode of the new file.
 * @param {boolean} [options.keepMode]   When the file already exists, give the new one its mode (`mode` is then only for a new file).
 * @param {boolean | number} [options.dir]  Create the file's directory first: `true` with the default mode, a number with that mode.
 * @param {boolean} [options.unique]     Kept for backwards compatibility; every temp file now gets a random suffix.
 */
function writeFileAtomic(file, content, { mode = 0o600, keepMode = false, dir = false } = {}) {
  if (dir === true) fs.mkdirSync(path.dirname(file), { recursive: true });
  else if (typeof dir === 'number') fs.mkdirSync(path.dirname(file), { recursive: true, mode: dir });
  if (keepMode) {
    try { mode = fs.statSync(file).mode & 0o777; } catch { /* new file: `mode` stays */ }
  }
  const suffix = crypto.randomBytes(6).toString('hex');
  const tmp = `${file}.${process.pid}.${suffix}.tmp`;
  fs.writeFileSync(tmp, content, { mode, flag: 'wx' });
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* best-effort cleanup */ }
    throw err;
  }
}

module.exports = { writeFileAtomic };
