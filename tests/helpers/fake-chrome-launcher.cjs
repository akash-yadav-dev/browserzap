/**
 * Test-only preload (`node -r`): replaces bridge-server/chrome-launcher.js with
 * a fake, so MCP-level tests exercise auto-launch without starting this
 * machine's real Chrome. Production never loads this file.
 *
 * Behaviour comes from the child's environment:
 *   FAKE_CHROME_RUNNING=1       Chrome is already running (nothing is launched)
 *   FAKE_CHROME_FOUND=0         Chrome is not installed
 *   FAKE_CHROME_RECORD=<file>   one JSON line appended per launch attempt
 */
'use strict';

const Module = require('node:module');
const fs = require('node:fs');
const path = require('node:path');

const launcherPath = path.resolve(__dirname, '..', '..', 'bridge-server', 'chrome-launcher.js');

function record(entry) {
  const file = process.env.FAKE_CHROME_RECORD;
  if (!file) return;
  fs.appendFileSync(file, `${JSON.stringify(entry)}\n`);
}

const fake = {
  AUTO_LAUNCH_ENV: 'BROWSERZAP_AUTO_LAUNCH',
  PROFILE_ENV: 'BROWSERZAP_PROFILE',

  autoLaunchEnabled() {
    const raw = String(process.env.BROWSERZAP_AUTO_LAUNCH ?? '').trim().toLowerCase();
    return !['0', 'false', 'off', 'no'].includes(raw);
  },

  ensureChromeRunning({ profileDirectory } = {}) {
    if (!fake.autoLaunchEnabled()) {
      record({ status: 'disabled' });
      return { status: 'disabled', launched: false, path: null };
    }
    if (process.env.FAKE_CHROME_RUNNING === '1') {
      record({ status: 'already_running' });
      return { status: 'already_running', launched: false, path: null };
    }
    if (process.env.FAKE_CHROME_FOUND === '0') {
      record({ status: 'not_found' });
      return { status: 'not_found', launched: false, path: null };
    }
    record({ status: 'launched', profileDirectory: profileDirectory ?? null });
    return { status: 'launched', launched: true, path: 'C:\\Fake\\chrome.exe', pid: 4242 };
  },
};

const realLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  let resolved = request;
  try {
    resolved = Module._resolveFilename(request, parent, isMain);
  } catch {
    // a built-in or a module that does not resolve: let the real loader decide
  }
  if (resolved === launcherPath) return fake;
  return realLoad.apply(this, arguments);
};
