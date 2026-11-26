/**
 * Credential redaction for the network debugging tools (src/actions/secret-redact.ts).
 *
 * page_request returns response bodies, page_stream returns WebSocket and SSE
 * text, page_har returns query strings: each can carry a token. These pin what
 * is hidden and, just as important, what is left alone so the tools stay useful.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REDACTED, isSecretName, isSecretQueryName, redactHeaderValue, redactText, redactUrl,
} from '../src/actions/secret-redact.ts';

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';

test('credential header names lose their whole value', () => {
  for (const name of ['Authorization', 'Cookie', 'Set-Cookie', 'X-Api-Key', 'x-csrf-token', 'X-XSRF-TOKEN', 'X-Auth-Token', 'x-amz-security-token', 'X-Goog-Api-Key']) {
    assert.equal(redactHeaderValue(name, 'abc123secretvalue'), REDACTED, name);
  }
});

test('ordinary headers are kept, except a token inside them', () => {
  assert.equal(redactHeaderValue('Content-Type', 'application/json'), 'application/json');
  assert.equal(redactHeaderValue('Cache-Control', 'no-store'), 'no-store');
  assert.equal(redactHeaderValue('X-Forwarded-Auth', `Bearer ${JWT}`), `Bearer ${REDACTED}`);
  assert.equal(redactHeaderValue('X-Debug', `user ${JWT}`), `user ${REDACTED}`);
});

test('names: credentials yes, look-alikes that are evidence no', () => {
  for (const name of ['access_token', 'refreshToken', 'id_token', 'client_secret', 'password', 'newPassword', 'api_key', 'apiKey', 'sessionId', 'csrf', 'otp', 'cvv']) {
    assert.equal(isSecretName(name), true, name);
  }
  for (const name of ['code', 'key', 'status', 'error', 'id', 'name', 'email', 'token_type', 'expires_in', 'max_tokens']) {
    assert.equal(isSecretName(name), false, name);
  }
  assert.equal(isSecretQueryName('code'), true);
  assert.equal(isSecretQueryName('key'), true);
  assert.equal(isSecretQueryName('page'), false);
});

test('URL: credential query values go, names and other parameters stay', () => {
  const counter = { count: 0 };
  const out = redactUrl('https://app.test/cb?code=4/0AbcD&state=xyz&page=2&access_token=t0k3n#frag', counter);
  assert.equal(out, `https://app.test/cb?code=${encodeURIComponent(REDACTED)}&state=xyz&page=2&access_token=${encodeURIComponent(REDACTED)}#frag`);
  assert.equal(counter.count, 2);
  assert.equal(redactUrl('https://app.test/a/b'), 'https://app.test/a/b');
  assert.equal(redactUrl('https://app.test/a?q=shoes'), 'https://app.test/a?q=shoes');
});

test('JSON body: credential keys lose their values, the rest is byte-for-byte the same', () => {
  const body = '{\n  "access_token": "ya29.a0AfH6SM",\n  "token_type": "Bearer",\n  "expires_in": 3599,\n  "user": {"id": 7, "password": "hunter2", "pin_code": 1234},\n  "code": "NOT_FOUND"\n}';
  const counter = { count: 0 };
  const out = redactText(body, counter);
  assert.equal(out, `{\n  "access_token": "${REDACTED}",\n  "token_type": "Bearer",\n  "expires_in": 3599,\n  "user": {"id": 7, "password": "${REDACTED}", "pin_code": 1234},\n  "code": "NOT_FOUND"\n}`);
  assert.equal(counter.count, 2);
});

test('a body cut at the size cap still redacts what it holds', () => {
  const cut = '{"items":[1,2,3],"refresh_token":"1//0gAbC","next":"';
  assert.equal(redactText(cut), `{"items":[1,2,3],"refresh_token":"${REDACTED}","next":"`);
});

test('form bodies, frames and SSE lines', () => {
  assert.equal(redactText('grant_type=refresh_token&refresh_token=abc&client_id=web'), `grant_type=refresh_token&refresh_token=${REDACTED}&client_id=web`);
  assert.equal(redactText(`42["auth",{"token":"${JWT}"}]`), `42["auth",{"token":"${REDACTED}"}]`);
  assert.equal(redactText(`data: hello ${JWT}`), `data: hello ${REDACTED}`);
  assert.equal(redactText('Authorization: Bearer abcdefghijklmnop'), `Authorization: Bearer ${REDACTED}`);
});

test('nothing to hide: text is returned unchanged and nothing is counted', () => {
  const counter = { count: 0 };
  const text = '{"items":[{"id":1,"name":"Shoes","key":"sku-1"}],"total":1}';
  assert.equal(redactText(text, counter), text);
  assert.equal(counter.count, 0);
  assert.equal(redactText(''), '');
});

test('null and empty credential values are left as they are (they say "not set")', () => {
  assert.equal(redactText('{"token":null,"password":""}'), '{"token":null,"password":""}');
});

test('a body cut in the middle of a credential still hides the part it holds', () => {
  const cut = '{"user":"pat","access_token":"ya29.a0AfB_byC3';
  assert.equal(redactText(cut), `{"user":"pat","access_token":"${REDACTED}"`);
});

test('URL headers (an OAuth redirect) lose their credential parameters, fragment included', () => {
  assert.equal(
    redactHeaderValue('Location', 'https://app.test/callback?code=4%2F0Ab&state=xyz'),
    `https://app.test/callback?code=${encodeURIComponent(REDACTED)}&state=xyz`,
  );
  assert.equal(
    redactHeaderValue('Referer', 'https://app.test/cb#access_token=abc&token_type=bearer&expires_in=3600'),
    `https://app.test/cb#access_token=${encodeURIComponent(REDACTED)}&token_type=bearer&expires_in=3600`,
  );
  assert.equal(redactUrl('https://app.test/docs#section-2'), 'https://app.test/docs#section-2', 'a plain anchor stays');
});

test('cloud key names are credentials', () => {
  assert.equal(isSecretName('secretAccessKey'), true);
  assert.equal(isSecretName('private_key'), true);
});

test('0.9.1 review: credential shapes in bodies and the names APIs use', () => {
  const html = '<meta name="csrf-token" content="abc123def456"><input type="hidden" name="authenticity_token" value="tok987654321">';
  const out = redactText(html);
  assert.ok(!out.includes('abc123def456') && !out.includes('tok987654321'), out);
  assert.ok(out.includes('name="csrf-token"'), 'the tag otherwise stays');
  assert.ok(!redactText("{access_token:'s3cr3tvalue99'}").includes('s3cr3tvalue99'));
  assert.ok(!redactText('{"identifier":"{\\"token\\":\\"abcdef123456\\"}"}').includes('abcdef123456'));
  assert.ok(!redactText('see #access_token=zzzyyyxxx111').includes('zzzyyyxxx111'));
  for (const name of ['X-Auth-Key', 'Ocp-Apim-Subscription-Key', 'X-Secret-Key', 'X-CSRF', 'secretKey', 'authKey', 'sessionKey']) {
    assert.equal(isSecretName(name), true, name);
  }
  for (const name of ['SAMLResponse', 'ticket', 'auth_code', 'access_code']) assert.equal(isSecretQueryName(name), true, name);
  assert.ok(!redactUrl('https://bob:hunter2@example.com/a').includes('hunter2'));
  assert.ok(!redactHeaderValue('Sec-WebSocket-Protocol', 'base64url.bearer.authorization.k8s.io.ZXlKaGJHY2lP, base64.binary.k8s.io').includes('ZXlKaGJHY2lP'));
  // Left alone: ordinary keys and values.
  assert.equal(redactText("{color:'red', size: \"10px\"}"), "{color:'red', size: \"10px\"}");
  assert.equal(redactText('<input name="email" value="a@b.c">'), '<input name="email" value="a@b.c">');
});
