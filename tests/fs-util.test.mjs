/**
 * bridge-server/fs-util.js: the one atomic file write the bridge's own files go through.
 * File modes are mostly not observable on Windows, so the modes are checked on the arguments the helper hands to fs.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { writeFileAtomic } = require('../bridge-server/fs-util.js');

const sandboxes = [];
after(() => { for (const dir of sandboxes) fs.rmSync(dir, { recursive: true, force: true }); });

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bz-fsutil-'));
  sandboxes.push(dir);
  return dir;
}

/** The real fs call, recorded; `fake` replaces it when it returns something other than undefined. */
function spy(t, name, fake) {
  const real = fs[name];
  const calls = [];
  t.mock.method(fs, name, (...args) => {
    calls.push(args);
    const out = fake?.(...args);
    return out === undefined ? real(...args) : out;
  });
  return calls;
}

test('the content replaces the old file whole and no temporary file is left', () => {
  const dir = sandbox();
  const file = path.join(dir, 'state.json');
  fs.writeFileSync(file, 'x'.repeat(5000));
  writeFileAtomic(file, '{"a":1}\n');
  assert.equal(fs.readFileSync(file, 'utf8'), '{"a":1}\n');
  assert.deepEqual(fs.readdirSync(dir), ['state.json']);
  writeFileAtomic(path.join(dir, 'blob.bin'), Buffer.from([1, 2, 3]));
  assert.deepEqual([...fs.readFileSync(path.join(dir, 'blob.bin'))], [1, 2, 3]);
});

test('the content is written to a temporary file beside the target, then renamed over it', (t) => {
  const file = path.join(sandbox(), 'state.json');
  const writes = spy(t, 'writeFileSync');
  const renames = spy(t, 'renameSync');
  writeFileAtomic(file, 'data');
  assert.equal(writes.length, 1);
  assert.match(writes[0][0], new RegExp(`^${file.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}\\.${process.pid}\\.[0-9a-f]{12}\\.tmp$`));
  assert.equal(writes[0][2].flag, 'wx');
  assert.equal(renames.length, 1);
  assert.deepEqual(renames[0], [writes[0][0], file]);
});

test('a private file is private from the first byte: the temporary file is created with mode 0600 by default', (t) => {
  const file = path.join(sandbox(), 'secret.json');
  const writes = spy(t, 'writeFileSync');
  writeFileAtomic(file, 'data');
  assert.equal(writes[0][2].mode, 0o600);
  const explicit = spy(t, 'writeFileSync');
  writeFileAtomic(file, 'data', { mode: 0o700 });
  assert.equal(explicit.at(-1)[2].mode, 0o700);
});

test('keepMode gives the new file the mode the old one had, and the fallback mode when there is no old file', (t) => {
  const dir = sandbox();
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, 'old');
  const writes = spy(t, 'writeFileSync');
  spy(t, 'statSync', (p) => (p === file ? { mode: 0o100640 } : undefined));
  writeFileAtomic(file, 'new', { mode: 0o644, keepMode: true });
  assert.equal(writes.at(-1)[2].mode, 0o640, 'the old file mode wins over the fallback');
  assert.equal(fs.readFileSync(file, 'utf8'), 'new');

  const fresh = path.join(dir, 'fresh.json');
  writeFileAtomic(fresh, 'new', { mode: 0o644, keepMode: true });
  assert.equal(writes.at(-1)[2].mode, 0o644, 'no old file: the fallback');
  writeFileAtomic(path.join(dir, 'fresh2.json'), 'new', { keepMode: true });
  assert.equal(writes.at(-1)[2].mode, 0o600, 'no old file and no fallback: private');
});

test('without keepMode the old file mode is not read at all', (t) => {
  const file = path.join(sandbox(), 'plain.json');
  fs.writeFileSync(file, 'old');
  const stats = spy(t, 'statSync');
  const writes = spy(t, 'writeFileSync');
  writeFileAtomic(file, 'new', { mode: 0o600 });
  assert.equal(stats.filter((a) => a[0] === file).length, 0);
  assert.equal(writes[0][2].mode, 0o600);
});

test('the directory is created only when asked, with the mode asked for', (t) => {
  const dir = sandbox();
  const missing = path.join(dir, 'a', 'b', 'state.json');
  assert.throws(() => writeFileAtomic(missing, 'x'), { code: 'ENOENT' }, 'no directory option: the missing folder is an error');
  assert.equal(fs.existsSync(path.join(dir, 'a')), false);

  const mkdirs = spy(t, 'mkdirSync');
  writeFileAtomic(missing, 'x', { dir: true });
  assert.deepEqual(mkdirs.at(-1), [path.dirname(missing), { recursive: true }]);
  assert.equal(fs.readFileSync(missing, 'utf8'), 'x');

  const private1 = path.join(dir, 'p', 'state.json');
  writeFileAtomic(private1, 'x', { dir: 0o700 });
  assert.deepEqual(mkdirs.at(-1), [path.dirname(private1), { recursive: true, mode: 0o700 }]);

  const before = mkdirs.length;
  writeFileAtomic(path.join(dir, 'state2.json'), 'x');
  assert.equal(mkdirs.length, before, 'no directory option: mkdir is not called');
});

test('unique adds the time to the temporary name, so two writes of one file in one process do not share a temporary file', (t) => {
  const file = path.join(sandbox(), 'wf.json');
  const writes = spy(t, 'writeFileSync');
  writeFileAtomic(file, 'x', { unique: true });
  assert.match(writes[0][0], new RegExp(`^${file.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}\\.${process.pid}\\.[0-9a-f]{12}\\.tmp$`));
});

test('a write that fails leaves the old file as it was and throws', (t) => {
  const dir = sandbox();
  const file = path.join(dir, 'state.json');
  fs.writeFileSync(file, 'original');

  const failing = t.mock.method(fs, 'writeFileSync', () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); });
  const renames = spy(t, 'renameSync');
  assert.throws(() => writeFileAtomic(file, 'replacement'), { code: 'ENOSPC' });
  assert.equal(renames.length, 0, 'nothing is renamed over the file when the write failed');
  failing.mock.restore();
  assert.equal(fs.readFileSync(file, 'utf8'), 'original');

  t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); });
  assert.throws(() => writeFileAtomic(file, 'replacement'), { code: 'EBUSY' });
  t.mock.restoreAll();
  assert.equal(fs.readFileSync(file, 'utf8'), 'original', 'a failed rename does not touch the target either');
});

test('every caller keeps its own mode and folder rules: a private file never becomes readable, a client\'s config keeps its mode', () => {
  // What differs between the callers is exactly what sharing the helper could flatten without any other test noticing.
  const calls = {
    'agent-guide.js': ['writeFileAtomic(file, content, { mode: 0o644, keepMode: true, dir: true });'],
    'extension-id.js': ["writeFileAtomic(file, '{\"allowDevExtension\":true}\\n', { dir: 0o700 });"],
    'feedback.js': ['writeFileAtomic(file, content);'],
    'pairing.js': ['writeFileAtomic(pairedPath(), JSON.stringify(state, null, 2), { dir: true });'],
    'panel.js': ['writeFileAtomic(lastRunsPath(), JSON.stringify(runs, null, 2), { dir: true });'],
    'profile-find.js': ['writeFileAtomic(file, JSON.stringify(data, null, 2), { dir: 0o700 });'],
    'profile-labels.js': ['writeFileAtomic(file, JSON.stringify(entries, null, 2));'],
    'host-install.js': [
      'writeFileAtomic(launcher, launcherContents({ platform, nodePath }), 0o700);',
      "for (const target of manifests) writeFileAtomic(target, `${JSON.stringify(manifest, null, 2)}\\n`, 0o600);",
    ],
    'mcp-clients.js': [
      'writeFileAtomic(plan.file, `${content}${spacer}${codexBlock({ nodePath, serverPath })}`);',
      'writeFileAtomic(plan.file, `${JSON.stringify(config, null, 2)}\\n`);',
    ],
    'setup-write.js': [
      'atomicWrite(file, content, mode === undefined ? { keepMode: true, dir: 0o700 } : { mode, dir: 0o700 });',
    ],
    'workflow-archive.js': ['writeFileAtomic(file, body, { dir: 0o700, unique: true });'],
    'workflow-store.js': ['writeFileAtomic(file, body, { unique: true });'],
  };
  const folder = path.join(import.meta.dirname, '..', 'bridge-server');
  const users = fs.readdirSync(folder).filter((f) => f.endsWith('.js') && f !== 'fs-util.js'
    && /require\('\.\/(fs-util|setup-write)'\)/.test(fs.readFileSync(path.join(folder, f), 'utf8')));
  assert.deepEqual(users.sort(), Object.keys(calls).sort(), 'a new caller states its rules here');
  for (const [file, expected] of Object.entries(calls)) {
    const found = fs.readFileSync(path.join(folder, file), 'utf8').split(/\r?\n/).map((line) => line.trim())
      .filter((line) => /(?:writeFileAtomic|atomicWrite)\(/.test(line) && !line.startsWith('function '));
    assert.deepEqual(found, expected, file);
  }
});
