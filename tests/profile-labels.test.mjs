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
