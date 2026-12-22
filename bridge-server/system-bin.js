'use strict';

const path = require('path');

/**
 * A Windows system program, by its full path. On Windows a bare `tasklist`, `taskkill`, `netstat` or `reg` is looked up in
 * the current directory before PATH unless the process was started with NoDefaultCurrentDirectoryInExePath, so a `reg.exe`
 * in a project folder would run with the agent's rights (security review of 0.9.3, S-1; SEC-H2 for the rest). Use the
 * system one. Elsewhere the bare name is right: these helpers are only run on Windows, and pgrep/lsof/ps have no such lookup.
 */
function systemExecutable(name, env = process.env, platform = process.platform) {
  if (platform !== 'win32') return name;
  return path.win32.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', `${name}.exe`);
}

/** The `reg` program. BROWSERZAP_REG_BIN stays a way for tests to point at a stub. */
function regExecutable(env = process.env, platform = process.platform) {
  if (env.BROWSERZAP_REG_BIN) return env.BROWSERZAP_REG_BIN;
  return systemExecutable('reg', env, platform);
}

/** The command interpreter for `cmd /c` lines: the one Windows names in ComSpec, else the system one. */
function cmdExecutable(env = process.env, platform = process.platform) {
  return env.ComSpec || systemExecutable('cmd', env, platform);
}

module.exports = { regExecutable, systemExecutable, cmdExecutable };
