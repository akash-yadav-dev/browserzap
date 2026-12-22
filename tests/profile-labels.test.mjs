import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createProfileLabels } = require('../bridge-server/profile-labels.js');

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bz-labels-'));
  return path.join(dir, 'profiles.json');
}

test('an unnamed install keeps its number across a bridge restart, whatever order profiles reconnect in', () => {
  const file = tempFile();
  const first = createProfileLabels(file);
  assert.equal(first.connect('install-a'), 'Profile 1');
  assert.equal(first.connect('install-b'), 'Profile 2');

  const restarted = createProfileLabels(file);
  assert.equal(restarted.connect('install-b'), 'Profile 2');
  assert.equal(restarted.connect('install-a'), 'Profile 1');
  assert.equal(restarted.connect('install-c'), 'Profile 3');
});

test('renaming one profile never changes another', () => {
  const labels = createProfileLabels(tempFile());
  labels.connect('install-a');
  labels.connect('install-b');
  assert.equal(labels.rename('install-a', 'Work'), 'Work');
  assert.equal(labels.get('install-a'), 'Work');
  assert.equal(labels.get('install-b'), 'Profile 2');
});

test('a named profile takes no number; clearing its name gives it the next one, and an unnamed one keeps its own', () => {
  const labels = createProfileLabels(tempFile());
  assert.equal(labels.connect('install-named', 'Work'), 'Work');
  assert.equal(labels.connect('install-a'), 'Profile 1', 'the only unnamed profile is Profile 1');
  assert.equal(labels.reset('install-named'), 'Profile 2');
  assert.equal(labels.reset('install-a'), 'Profile 1');
});

test('a name the extension sends wins, and is remembered for the next connect without one', () => {
  const file = tempFile();
  const labels = createProfileLabels(file);
  assert.equal(labels.connect('install-a', 'Work'), 'Work');
  assert.equal(createProfileLabels(file).connect('install-a'), 'Work');
});

test('an unreadable file starts empty instead of failing', () => {
  const file = tempFile();
  fs.writeFileSync(file, 'not json');
  assert.equal(createProfileLabels(file).connect('install-a'), 'Profile 1');
});

test('SEC-M2: an install id that is an Object.prototype name is an ordinary key, before and after a file load', () => {
  const file = tempFile();
  const labels = createProfileLabels(file);
  ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf'].forEach((id, i) => {
    assert.equal(labels.connect(id), `Profile ${i + 1}`, id);
  });
  assert.equal(labels.known().length, 5);
  assert.equal(labels.connect('__proto__', 'Work'), 'Work');
  assert.equal(labels.get('__proto__'), 'Work');
  assert.equal(labels.get('never-seen'), null);
  assert.equal(labels.get('constructor'), 'Profile 2', 'not the Object function');
  assert.deepEqual(labels.setAliases('__proto__', ['office']), ['office']);
  assert.deepEqual(labels.setAliases('toString', ['x']), ['x']);
  assert.equal(Object.getPrototypeOf({}).seen, undefined, 'Object.prototype was not written to');
  assert.equal(typeof Object.prototype.toString, 'function');
  assert.equal(Object.prototype.toString.seen, undefined, 'the built-in toString was not touched');

  // The same names loaded from the file (JSON.parse makes "__proto__" an own key).
  const reloaded = createProfileLabels(file);
  assert.equal(reloaded.get('__proto__'), 'Work');
  assert.equal(reloaded.connect('hasOwnProperty'), 'Profile 4');
  fs.writeFileSync(file, '{"__proto__":{"label":"Evil","custom":true,"seen":1},"constructor":"junk","ok":{"label":"Fine","custom":true,"seen":2}}');
  const hostile = createProfileLabels(file);
  assert.equal(hostile.get('__proto__'), 'Evil');
  assert.equal(hostile.get('constructor'), null, 'an entry that is not an object with a label is dropped');
  assert.equal(hostile.get('ok'), 'Fine');
  assert.equal(({}).label, undefined, 'loading never changed the prototype of ordinary objects');
});

test('SEC-M12: names are written beside the file and renamed over it, never into it', () => {
  const file = tempFile();
  const writes = [];
  const realWrite = fs.writeFileSync;
  fs.writeFileSync = (target, ...rest) => { writes.push(String(target)); return realWrite.call(fs, target, ...rest); };
  try {
    const labels = createProfileLabels(file);
    labels.connect('install-a', 'Work');
  } finally {
    fs.writeFileSync = realWrite;
  }
  assert.ok(writes.length >= 1);
  assert.ok(!writes.includes(file), 'the live file is never opened for writing');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['profiles.json'], 'no temporary file is left behind');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))['install-a'].label, 'Work');
});
