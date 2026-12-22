'use strict';
/**
 * How setup writes a file it owns: host manifest, launcher and the MCP client
 * configuration files. The one place that names the modes (0600 for a manifest,
 * 0700 for the launcher and for folders it creates, the file's own mode for a
 * client's config). host-install.js and mcp-clients.js both write through it.
 */

const { writeFileAtomic: atomicWrite } = require('./fs-util');

/**
 * Replaced whole, never truncated in place (a client writing the same file meanwhile never sees half of it).
 * Without a `mode` the file keeps the mode it had (0600 when new).
 */
function writeFileAtomic(file, content, mode) {
  atomicWrite(file, content, mode === undefined ? { keepMode: true, dir: 0o700 } : { mode, dir: 0o700 });
}

module.exports = { writeFileAtomic };
