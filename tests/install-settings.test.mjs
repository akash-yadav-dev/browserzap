import test from 'node:test';
import assert from 'node:assert/strict';
import { readInstall } from '../src/utils/instance-id.ts';

function storage(t, values) {
  const reads = [];
  const local = {
    async get(keys) {
      reads.push(keys);
      return Object.fromEntries(keys.filter(key => Object.hasOwn(values, key)).map(key => [key, values[key]]));
    },
    async set(data) { Object.assign(values, data); },
    async remove(key) { delete values[key]; },
  };
  globalThis.chrome = { storage: { local } };
  t.after(() => { delete globalThis.chrome; });
  return reads;
}

test('one scoped read supplies startup settings and the existing identity', async t => {
  const reads = storage(t, { bz_instance_id: 'existing', obc_instance_id: 'old', bridgePort: 9334, unrelated: 42 });
  const { stored, instanceId } = await readInstall(['bridgePort', 'bz_dark_toolbar']);
  assert.equal(instanceId, 'existing');
  assert.equal(stored.bridgePort, 9334);
  assert.equal(Object.hasOwn(stored, 'unrelated'), false);
  assert.deepEqual(reads, [['bz_instance_id', 'obc_instance_id', 'bridgePort', 'bz_dark_toolbar']]);
});

test('an old install keeps its identity and migrates once', async t => {
  const data = { obc_instance_id: 'old' };
  storage(t, data);
  assert.equal((await readInstall([])).instanceId, 'old');
  assert.deepEqual(data, { bz_instance_id: 'old' });
});

test('a fresh install persists the new identity before returning it', async t => {
  const data = {};
  storage(t, data);
  const { instanceId } = await readInstall([]);
  assert.ok(instanceId);
  assert.equal(data.bz_instance_id, instanceId);
  assert.equal((await readInstall([])).instanceId, instanceId);
});
