/** Closing a session's tabs when one of them is already gone (src/background/close-tabs.ts). */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';

register('./helpers/ts-hooks.mjs', import.meta.url);
const { closeTabs, ungroupTabs } = await import('../src/background/close-tabs.ts');

/** Chrome's own behaviour with a list: in order, and it rejects at the first id that is not a tab. */
function fakeTabs(open) {
  const each = (act) => async (ids) => {
    for (const id of [ids].flat()) {
      if (!open.has(id)) throw new Error(`No tab with id: ${id}.`);
      act(id);
    }
  };
  const ungrouped = [];
  globalThis.chrome = { tabs: { remove: each((id) => open.delete(id)), ungroup: each((id) => ungrouped.push(id)) } };
  return { open, ungrouped };
}

for (const [where, ids] of [['first', [99, 1, 2, 3]], ['in the middle', [1, 99, 2, 3]], ['last', [1, 2, 3, 99]]]) {
  test(`a tab that is already gone, ${where} in the list, does not keep the others open`, async () => {
    const { open } = fakeTabs(new Set([1, 2, 3, 7]));
    await closeTabs(ids);
    assert.deepEqual([...open], [7], 'every tab asked for is closed, no other is touched');
  });
}

test('a tab that is already gone does not keep the others in the group', async () => {
  const { ungrouped } = fakeTabs(new Set([1, 2]));
  await ungroupTabs([99, 1, 2]);
  assert.deepEqual(ungrouped.sort(), [1, 2]);
});

test('the service worker never closes or ungroups a list of tabs in one call', () => {
  // Every file of the worker, not only service-worker.ts: the code that closes tabs lives in several (phase 6f). close-tabs.ts is the helper itself.
  const dir = new URL('../src/background/', import.meta.url);
  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.ts') && name !== 'close-tabs.ts');
  assert.ok(files.includes('service-worker.ts') && files.includes('profile-probe.ts') && files.includes('session-tabs.ts'));
  const single = /^(?:tabId|tab\.id)$/;
  for (const file of files) {
    const source = fs.readFileSync(new URL(file, dir), 'utf8');
    const calls = [...source.matchAll(/chrome\.tabs\.(?:remove|ungroup)\(([^)]*)\)/g)].map((m) => m[1]);
    for (const arg of calls) assert.match(arg, single, `${file}: chrome.tabs.remove/ungroup(${arg}): use closeTabs / ungroupTabs for a list`);
  }
});
