/**
 * Popups without dialog markup (src/engine/popup-rules.ts, 0.9 backlog E-9): which layer is a popup over the page,
 * and which element closes it. Pure, so the thresholds stay the same every release.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { closeName, closeScore, isBlockingLayer } from '../src/engine/popup-rules.ts';

const layer = (over = {}) => ({
  pinned: true, visible: true, overlay: false, widthShare: 1, heightShare: 1,
  pointsHit: 9, pointsTotal: 9, controlsInside: 4, controlsOnPage: 40, ...over,
});

test('a fixed layer over the whole page that holds a few controls is a popup', () => {
  assert.equal(isBlockingLayer(layer()), true);
});

test('not a popup: not pinned, hidden, our own overlay, too small, or not on top', () => {
  assert.equal(isBlockingLayer(layer({ pinned: false })), false);
  assert.equal(isBlockingLayer(layer({ visible: false })), false);
  assert.equal(isBlockingLayer(layer({ overlay: true })), false);
  assert.equal(isBlockingLayer(layer({ widthShare: 0.5 })), false, 'a side drawer or a cookie bar');
  assert.equal(isBlockingLayer(layer({ heightShare: 0.2 })), false, 'a bottom banner');
  assert.equal(isBlockingLayer(layer({ pointsHit: 3 })), false, 'mostly click-through');
});

test('a full-screen app shell that holds most of the controls is the page, not a popup', () => {
  assert.equal(isBlockingLayer(layer({ controlsInside: 38, controlsOnPage: 40 })), false);
  assert.equal(isBlockingLayer(layer({ controlsInside: 20, controlsOnPage: 40 })), true, 'half is still a popup');
  assert.equal(isBlockingLayer(layer({ controlsInside: 0, controlsOnPage: 10, embeddedApp: true })), false, 'a full-screen embedded app iframe/canvas is not a popup');
});

test('the empty sheet a menu library lays over the page while a dropdown is open is not a popup', () => {
  assert.equal(isBlockingLayer(layer({ controlsInside: 0, bare: true })), false);
  assert.equal(isBlockingLayer(layer({ controlsInside: 0, bare: false })), true, 'a "Loading…" screen covers the page');
  assert.equal(isBlockingLayer(layer({ controlsInside: 1, bare: true })), true, 'a layer with a control in it is a popup');
});

const control = (over = {}) => ({ label: '×', hint: '', classAndId: '', clickable: true, visible: true, width: 26, height: 26, ...over });

test('close controls: a symbol, a close word in several languages, an aria-label, or a close class', () => {
  assert.equal(closeScore(control()), 4);
  assert.equal(closeScore(control({ label: '✕' })), 4);
  assert.equal(closeScore(control({ label: 'X' })), 4);
  for (const word of ['Close', 'Fermer', 'Cerrar', 'Schließen', 'No thanks', 'Non merci']) {
    assert.equal(closeScore(control({ label: word, width: 90 })), 3, word);
  }
  assert.equal(closeScore(control({ label: '', hint: 'Close dialog' })), 3);
  assert.equal(closeScore(control({ label: '', classAndId: 'closebtn _closebtn_rd7vi_1' })), 2);
  assert.equal(closeScore(control({ label: '', classAndId: 'modal-close' })), 2);
});

test('not close controls: hidden, not clickable, too big, or ordinary text', () => {
  assert.equal(closeScore(control({ visible: false })), 0);
  assert.equal(closeScore(control({ clickable: false })), 0);
  assert.equal(closeScore(control({ width: 600, height: 394, classAndId: 'closebtn' })), 0, 'the promo image itself');
  assert.equal(closeScore(control({ label: 'Book a test drive' })), 0);
  assert.equal(closeScore(control({ label: 'Closed on Sundays', classAndId: 'notice' })), 0);
  assert.equal(closeScore(control({ label: 'Opening hours', classAndId: 'enclosed' })), 0, '"close" inside another word');
});

test('the name shown for a symbol-only close control is "Close"', () => {
  assert.equal(closeName('×'), 'Close');
  assert.equal(closeName(''), 'Close');
  assert.equal(closeName('Non merci'), 'Non merci');
});

test('consent banners: the text that marks one, and which choice each button is', async () => {
  const { consentChoice, looksLikeConsent } = await import('../src/engine/popup-rules.ts');
  assert.equal(looksLikeConsent('We use cookies to improve your experience'), true);
  assert.equal(looksLikeConsent('Vos choix concernant les cookies'), true);
  assert.equal(looksLikeConsent('Wir verwenden Cookies. Datenschutz'), true);
  assert.equal(looksLikeConsent('Book a service for your car'), false);
  for (const label of ['Reject all', 'Refuse all', 'Decline', 'Only necessary cookies', 'Continuer sans accepter', 'Tout refuser', 'Alle ablehnen', 'Rechazar todo']) {
    assert.equal(consentChoice(label), 'reject', label);
  }
  for (const label of ['Accept all', 'Accept all cookies', 'I agree', 'Accepter et fermer', "J'accepte", 'Alle akzeptieren', 'Aceptar todo', 'OK']) {
    assert.equal(consentChoice(label), 'accept', label);
  }
  for (const label of ['Manage cookies', 'Cookie settings', 'Personnaliser', 'Einstellungen']) {
    assert.equal(consentChoice(label), 'settings', label);
  }
  for (const label of ['Accept the terms and place my order', 'Book a service', 'Close', '']) {
    assert.equal(consentChoice(label), null, label);
  }
});

// Documents the order closeControlOf relies on (cheap facts before the accessible name). It also passes on the old
// code, which read the label eagerly in closeControlOf rather than in closeScore.
test('perf 3b-1: closeScore reads the label only for a visible, clickable, small element', () => {
  let reads = 0;
  const facts = (over) => ({
    get label() { reads += 1; return 'x'; }, hint: '', classAndId: '', clickable: true, visible: true, width: 20, height: 20, ...over,
  });
  assert.equal(closeScore(facts({ visible: false })), 0);
  assert.equal(closeScore(facts({ clickable: false })), 0);
  assert.equal(closeScore(facts({ width: 300 })), 0);
  assert.equal(closeScore(facts({ height: 100 })), 0);
  assert.equal(reads, 0, 'the accessible name is not computed for an element the cheap tests already reject');
  assert.equal(closeScore(facts({})), 4);
  assert.equal(reads, 1);
});

// textStart: the first characters of a subtree's text without walking all of it.
register('./helpers/ts-hooks.mjs', import.meta.url);
globalThis.Node = { TEXT_NODE: 3, ELEMENT_NODE: 1 };
const { textOf, textStart, clean } = await import('../src/engine/dom.ts');

test('perf 3b-1: textStart gives exactly the first characters of clean(textOf(node)) and stops walking early', () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1664525 + 1013904223) % 4294967296; return Math.floor((seed / 4294967296) * n); };
  let visited = 0;
  const words = ['', ' ', '   ', 'a', 'Cookies', ' we use cookies ', '\n\t', 'x y', ' ', 'Accept all'];
  const display = ['inline', 'block', 'flex', 'contents'];
  const text = (value) => ({ nodeType: 3, get textContent() { visited += 1; return value; } });
  const el = (children, tag = 'DIV') => {
    const style = { display: display[rnd(display.length)] };
    return { nodeType: 1, tagName: tag, childNodes: children, getAttribute: () => 'alt text', ownerDocument: { defaultView: { getComputedStyle: () => style } } };
  };
  const tree = (depth) => {
    const kids = [];
    for (let i = rnd(5); i >= 0; i -= 1) {
      const pick = rnd(6);
      if (depth > 0 && pick < 2) kids.push(el(tree(depth - 1).childNodes));
      else if (pick === 2) kids.push(el([], 'IMG'));
      else if (pick === 3) kids.push(el([text('x')], 'SCRIPT'));
      else kids.push(text(words[rnd(words.length)]));
    }
    return el(kids);
  };
  for (let i = 0; i < 300; i += 1) {
    const root = tree(4);
    for (const max of [1, 3, 10, 40, 2000]) {
      assert.equal(textStart(root, max), clean(textOf(root)).slice(0, max), `tree ${i}, first ${max}`);
    }
  }
  // A large subtree: the walk stops once enough text has been read.
  const big = el(Array.from({ length: 5000 }, () => text('some words here ')));
  visited = 0;
  assert.equal(textStart(big, 100), clean(textOf(big)).slice(0, 100));
  const bounded = (visited = 0, textStart(big, 100), visited);
  assert.ok(bounded < 100, `walked ${bounded} of 5000 text nodes`);
});
