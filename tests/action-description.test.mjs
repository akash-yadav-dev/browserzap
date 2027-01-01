import test from 'node:test';
import assert from 'node:assert/strict';
import { describe } from '../src/sidepanel/action-description.ts';

test('Chat uses display-safe action labels and leaves field values out', () => {
  assert.equal(describe('inspect', 'target=Other'), 'Read the page');
  assert.equal(describe('fill', 'target=Name value=<12 chars>'), 'Typed into “Name”');
  assert.equal(describe('drag', 'target=Item onto=Box within=List'), 'Dragged “Item” onto “Box”');
  assert.equal(describe('navigate', 'https://example.com/help'), 'Opened example.com/help');
  assert.equal(describe('press_key', 'text=<12 chars>'), 'Typed text at the cursor');
  assert.equal(describe('press_key', 'Enter target=Editor'), 'Pressed Enter');
  assert.equal(describe('click'), 'Clicked');
  assert.equal(describe('Needs approval'), 'Asked for your approval');
});

test('unknown log actions never resolve inherited properties', () => {
  assert.equal(describe('new_action'), 'new action');
  assert.equal(describe('constructor'), 'constructor');
  assert.equal(describe('__proto__'), '  proto  ');
});
