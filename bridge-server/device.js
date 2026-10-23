'use strict';
/**
 * The identity of this install.
 *
 * Created automatically the first time anything needs it — there is no step for
 * the user. It exists so a paid licence can be bound to one machine: a token
 * carrying a `device` claim only unlocks the install whose id matches, which
 * makes casual sharing fail without any network check.
 *
 * It is an identifier, not a secret: it is shown in the side panel so a buyer
 * can quote it when asking for a licence.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { configDir } = require('./secret');

const FILENAME = 'device.json';
const ID_PATTERN = /^[a-f0-9]{32}$/;

function devicePath() {
  return path.join(configDir(), FILENAME);
}

function readDevice() {
  try {
    const raw = JSON.parse(fs.readFileSync(devicePath(), 'utf8'));
    if (raw && typeof raw.id === 'string' && ID_PATTERN.test(raw.id)) return raw;
  } catch {
    // No file yet, or unreadable.
  }
  return null;
}

/** The install identity, created on first use. Never throws. */
function getDevice() {
  const existing = readDevice();
  if (existing) return existing;

  const record = { id: crypto.randomBytes(16).toString('hex'), createdAt: new Date().toISOString() };
  try {
    fs.mkdirSync(configDir(), { recursive: true });
    const tmp = `${devicePath()}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, devicePath());
  } catch {
    return record;
  }
  // Another process may have won the race; the file on disk is the truth.
  return readDevice() ?? record;
}

/** A short, quotable form for the side panel. Never the full id. */
function shortId(id) {
  return typeof id === 'string' && ID_PATTERN.test(id) ? `${id.slice(0, 4)}…${id.slice(-4)}` : '';
}

module.exports = { getDevice, devicePath, shortId, ID_PATTERN };
