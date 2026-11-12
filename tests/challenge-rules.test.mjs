/**
 * When a CAPTCHA widget is a challenge for the person (src/engine/challenge-rules.ts, 0.9 backlog E-7). Signed-in
 * Medium pages load an invisible reCAPTCHA; they must not be reported as a verification page.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { MIN_WIDGET_PX, widgetIsChallenge } from '../src/engine/challenge-rules.ts';

const widget = (over = {}) => ({ visible: true, width: 304, height: 78, src: '', challengeForm: false, ...over });

test('a visible reCAPTCHA checkbox or Turnstile widget is a challenge', () => {
  assert.equal(widgetIsChallenge(widget()), true);
  assert.equal(widgetIsChallenge(widget({ width: 300, height: 65, src: 'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/turnstile' })), true);
});

test('an invisible or hidden background widget is not (Medium, E-7)', () => {
  assert.equal(widgetIsChallenge(widget({ visible: false })), false, 'the hidden challenge frame');
  assert.equal(widgetIsChallenge(widget({ width: 256, height: 60, src: 'https://www.google.com/recaptcha/api2/anchor?k=x&size=invisible' })), false, 'the invisible-mode badge');
  assert.equal(widgetIsChallenge(widget({ width: 0, height: 0 })), false, 'an empty [data-sitekey] placeholder');
  assert.equal(widgetIsChallenge(widget({ width: 300, height: MIN_WIDGET_PX - 1 })), false);
});

test('Cloudflare\'s whole-page challenge form counts whatever its size, when visible', () => {
  assert.equal(widgetIsChallenge(widget({ challengeForm: true, width: 10, height: 10 })), true);
  assert.equal(widgetIsChallenge(widget({ challengeForm: true, visible: false })), false);
});
