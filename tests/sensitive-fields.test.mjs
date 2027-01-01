/**
 * What bypass mode may type and what it never may (src/types/sensitive.ts, D-0.10-5), how payments are recognised in
 * other languages (src/engine/vocabulary.ts), and that a password typed in bypass mode never reaches a saved workflow.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { bypassTypesInto } from '../src/types/sensitive.ts';
import { approvalReason, approvalText } from '../src/types/approval-text.ts';
import { register } from 'node:module';

register('./helpers/ts-hooks.mjs', import.meta.url);
const { DESTRUCTIVE_RE, FINANCIAL_RE, SIDE_EFFECT_RE } = await import('../src/engine/vocabulary.ts');
const { Recorder } = createRequire(import.meta.url)('../bridge-server/workflows.js');

test('bypass mode types passwords, codes and ids, and never a card or bank field', () => {
  for (const kind of ['password field', 'autocomplete=current-password', 'autocomplete=one-time-code', 'looks like "pin"', 'looks like "verification code"', 'looks like "passport"']) {
    assert.equal(bypassTypesInto(kind), true, kind);
  }
  for (const kind of ['autocomplete=cc-number', 'autocomplete=cc-csc', 'looks like "cvv"', 'looks like "card number"', 'looks like "card pin"', 'looks like "security code"',
    'looks like "iban"', 'looks like "sort code"', 'looks like "bsb"', 'looks like "ifsc"', 'looks like "name on card"', 'looks like "kartennummer"', 'card details', 'looks like "account number"', 'hosted payment or login frame', 'hosted frame looks like "card number"']) {
    assert.equal(bypassTypesInto(kind), false, kind);
  }
});

test('a payment is a payment in the main other languages too', () => {
  for (const name of ['Pay now', 'Buy with PayPal', 'Pre-order', 'Place your bid', 'Add funds', 'Withdraw', 'Jetzt bezahlen', 'Zahlungspflichtig bestellen', 'Payer 20 €', 'Valider ma commande', "S'abonner",
    'Pagar ahora', 'Finalizar compra', 'Acquista ora', 'Finalizar pedido', 'Betalen', 'Kup teraz', 'Order', 'Place an order', 'Place a bid', 'Start my subscription', 'Book now', 'Reserve now', 'Complete booking', 'Confirm order', 'Cash out', 'Issue refund',
    'ชำระเงิน', 'สั่งซื้อ', 'ادفع الآن', 'Thanh toán', 'Mua ngay', 'Bayar sekarang', 'Beli', 'לתשלום', 'Köp nu', 'Zaplatit', 'Сплатити', 'Satın al', 'Оплатить', 'अभी भुगतान करें', 'खरीदें', '立即支付', '購入する', '결제하기']) {
    assert.match(name, FINANCIAL_RE);
  }
  // Whole words only, in every alphabet, and the ordinary words around them.
  for (const name of ['Payload', 'Add to cart $89.00', 'Bekaufen', 'Zahlen und Fakten', 'Commander decks', 'Withdraw my application', 'Переоплатить', 'Continue', 'Weiter', 'Next', 'Order history', 'Sort by order', 'Refund policy', 'Start free trial', 'Booking details']) {
    assert.doesNotMatch(name, FINANCIAL_RE);
  }
  assert.match('Konto löschen', DESTRUCTIVE_RE);
  assert.match('हटाएं', DESTRUCTIVE_RE);
  assert.match('ลบ', DESTRUCTIVE_RE);
  assert.match('Start free trial', SIDE_EFFECT_RE);
  assert.match('Nachricht senden', SIDE_EFFECT_RE);
  assert.doesNotMatch('Wissen', DESTRUCTIVE_RE);
});

test('a password typed in bypass mode is never kept in a recording, whatever is asked', () => {
  const rec = new Recorder({ name: 'login' });
  const page = { url: 'http://localhost:3000/login' };
  const done = (evidence) => ({ ok: true, page, evidence });
  rec.observe('field_fill', { target: { label: 'E-Mail' }, value: 'ana@example.test' }, done({ length: 16 }));
  // "Passwort" is on no word list: the extension's own word for the field decides.
  rec.observe('field_fill', { target: { label: 'Passwort' }, value: 'hunter2-secret' }, done({ length: 14, sensitive: 'password field' }));
  rec.observe('browser_press_key', { text: '246810' }, done({ typedChars: 6, sensitive: 'autocomplete=one-time-code' }));
  const kept = rec.definition({ keepValues: true });
  assert.equal(kept.params.e_mail.default, 'ana@example.test');
  assert.deepEqual(Object.keys(kept.params), ['e_mail', 'passwort', 'typed_text']);
  assert.equal(Object.hasOwn(kept.params.passwort, 'default'), false);
  assert.doesNotMatch(JSON.stringify(kept) + JSON.stringify(rec.values) + JSON.stringify(rec.status()), /hunter2|246810/);
});

test('the card says what is pressed first and where it is second, and leaves every other sentence alone', () => {
  assert.deepEqual(approvalText('Click button "Place order" in "Your cart"'), { title: 'Click “Place order”', place: 'in “Your cart”' });
  assert.deepEqual(approvalText('Click button "Delete order"'), { title: 'Click “Delete order”', place: '' });
  assert.deepEqual(approvalText('Click button "Remove "A" in "B"" in "List"'), { title: 'Click “Remove "A" in "B"”', place: 'in “List”' });
  for (const sentence of ['Press Enter, which submits button "Save"', 'Attach file "cv.pdf" (12 KB) to button "Upload"', 'Accept the confirm "Delete it?"']) {
    assert.deepEqual(approvalText(sentence), { title: sentence, place: '' });
  }
});

test('approval reasons describe possible effects and distinguish uploads from submissions', () => {
  assert.match(approvalReason('financial'), /payment/);
  assert.match(approvalReason('destructive'), /delete/);
  assert.match(approvalReason('external_side_effect', 'upload'), /file/);
  assert.match(approvalReason('external_side_effect'), /submit/);
  assert.equal(approvalReason('unknown'), 'Needs your approval');
});
