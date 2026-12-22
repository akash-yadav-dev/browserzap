'use strict';
/**
 * WSL detection: whether this process runs inside WSL, and whether this
 * Windows machine has it. index.js asks `insideWsl` on every start, so this file
 * requires no BrowserZap module, only fs and path (the command an agent inside WSL registers is
 * built in setup.js, which prints it).
 */

const fs = require('fs');
const path = require('path');

/**
 * WSL (ROADMAP 0.5.3, docs/WSL.md): an agent inside WSL starts BrowserZap's
 * Windows MCP server through interop (`cmd.exe /c …`), so the bridge stays on
 * Windows loopback and nothing is exposed to the WSL network. True when this
 * Windows machine has WSL.
 */
function hasWsl({ platform = process.platform, env = process.env, exists = fs.existsSync } = {}) {
  if (platform !== 'win32') return false;
  return exists(path.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', 'wsl.exe'));
}

/** True inside WSL (a Linux kernel built by Microsoft), where BrowserZap must run on the Windows side. */
function insideWsl({ platform = process.platform, env = process.env, readFile = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  if (platform !== 'linux') return false;
  if (env.WSL_DISTRO_NAME) return true;
  try {
    // WSL2: "…-microsoft-standard-WSL2"; WSL1: "…-Microsoft". Not an Azure VM's "-azure" kernel.
    return /microsoft-standard|wsl|-microsoft\b/i.test(readFile('/proc/version'));
  } catch {
    return false;
  }
}

module.exports = {
  hasWsl,
  insideWsl,
};
