'use strict';

const path = require('path');

/**
 * The `reg` program to run. On Windows a bare `reg` is looked up in the current directory before PATH unless the
 * process was started with NoDefaultCurrentDirectoryInExePath, so a `reg.exe` in a project folder would run with the
 * agent's rights (security review of 0.9.3, S-1). Use the system one by its full path. BROWSERZAP_REG_BIN stays a way
 * for tests to point at a stub.
 */
function regExecutable(env = process.env, platform = process.platform) {
  if (env.BROWSERZAP_REG_BIN) return env.BROWSERZAP_REG_BIN;
  if (platform !== 'win32') return 'reg';
  return path.win32.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', 'reg.exe');
}

module.exports = { regExecutable };
