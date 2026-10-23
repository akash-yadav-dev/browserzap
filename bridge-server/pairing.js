'use strict';
/**
 * Automatic pairing for the browser extension.
 *
 * The problem: the extension cannot read files, so the install secret has no
 * way to reach it except being pasted in by hand. That is the only manual step
 * in the whole setup, and it is the one users get wrong.
 *
 * The rule here is deliberately narrow. A profile may pair without the token
 * when either:
 *
 *   1. this exact profile has paired before, or
 *   2. no profile has ever paired on this install (first run), or
 *   3. someone opened a pairing window with `--pair` (adds another profile).
 *
 * Once one profile has paired, the door closes and only the install token
 * reopens it. That bounds the trust-on-first-use window to a fresh install
 * rather than leaving it open forever, which would let any local page script
 * claim the bridge.
 */

const fs = require('fs');
const path = require('path');
const { configDir } = require('./secret');

const FILENAME = 'paired.json';
/** How long `--pair` keeps the door open. */
const PAIR_WINDOW_MS = 5 * 60_000;

function pairedPath() {
  return path.join(configDir(), FILENAME);
}

function read() {
  try {
    const raw = JSON.parse(fs.readFileSync(pairedPath(), 'utf8'));
    if (raw && typeof raw === 'object' && raw.instances && typeof raw.instances === 'object') {
      return { instances: raw.instances, windowUntil: Number(raw.windowUntil) || 0 };
    }
  } catch {
    // No file, or a corrupt one: treat as a fresh install.
  }
  return { instances: {}, windowUntil: 0 };
}

function write(state) {
  try {
    fs.mkdirSync(configDir(), { recursive: true });
    const tmp = `${pairedPath()}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, pairedPath());
  } catch {
    // Read-only home: pairing still works for this process, it just is not remembered.
  }
}

function anyPaired(state) {
  return Object.keys(state.instances).length > 0;
}

/** May this browser profile pair without presenting the install token? */
function canAutoPair(instanceId, now = Date.now()) {
  const state = read();
  if (instanceId && Object.hasOwn(state.instances, instanceId)) return true;
  if (now < state.windowUntil) return true;
  return !anyPaired(state);
}

function recordPairing(instanceId) {
  const state = read();
  // Already recorded: no need to touch the disk on every reconnect.
  if (instanceId && Object.hasOwn(state.instances, instanceId)) return state;
  if (instanceId) state.instances[instanceId] = { pairedAt: new Date().toISOString() };
  write(state);
  return state;
}

/** Open the door for another Chrome profile (`--pair`). */
function openWindow(ms = PAIR_WINDOW_MS) {
  const state = read();
  state.windowUntil = Date.now() + ms;
  write(state);
  return state.windowUntil;
}

/** Forget every paired profile; the next one to connect pairs again. */
function clear() {
  write({ instances: {}, windowUntil: 0 });
}

module.exports = { pairedPath, read, canAutoPair, recordPairing, openWindow, clear, PAIR_WINDOW_MS };
