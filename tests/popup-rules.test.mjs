/**
 * Popups without dialog markup (src/engine/popup-rules.ts, 0.9 backlog E-9): which layer is a popup over the page,
 * and which element closes it. Pure, so the thresholds stay the same every release.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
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
