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

// ─── 0.9.3 audit phase 2b (SEC-H6): what the first pass missed ───────────────

import { register } from 'node:module';
import { redactCssUrls } from '../src/actions/secret-redact.ts';

register('./helpers/ts-hooks.mjs', import.meta.url);
// devlog.ts registers chrome event listeners when it loads: a stand-in that accepts everything.
const anything = () => new Proxy(function () {}, { get: () => anything(), apply: () => undefined });
globalThis.chrome = anything();
const { requestUrl } = await import('../src/actions/devlog.ts');

const JWE = 'eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2R0NNIn0..Yw8nT4pQ1o0aKq7z.dGhlIGNpcGhlcnRleHQgYm9keSBoZXJl.c2lnbmF0dXJlLXRhZy0xMjM0';

test('SEC-H6: a five-part JWE token is redacted whole, in a header and in a body', () => {
  const full = 'eyJhbGciOiJSU0EtT0FFUCIsImVuYyI6IkEyNTZHQ00ifQ.OKOawDo13gRp2ojaHV7LFpZcgV7T6DVZKTyKOMTYUmKoTCVJRgckCL9kiMT03JGeipsEdY3mx_etLbbWSrFr05kLzcSr4qKAq7YN7e9jwQRb23nfa6c9d-StnImGyFDbSv04uVuxIp5Zms1gNxKKK2Da14B8S4rzVRltdYwam_lDp5XnZAYpQdb76FdIKLaVmqgfwX7XWRxv2322i-vDxRfqNzo_tETKzpVLzfiwQyeyPGLBIO56YJ7eObdv0je81860ppamavo35UgoRdbYaBcoh9QcfylQr66oc6vFWXRcZ_ZT2LawVCWTIy3brGPi6UklfCpIMfIjf7iGdXKHzg.48V1_ALb6US04U3b.5eym8TW_c8SuK0ltJ3rpYIzOeDQz7TALvtu6UG9oMo4vpzs9tX_EFShS8iB7j6jiSdiwkIr3ajwQzaBtQD_A.XFBoMYUZodetZdvTiFvSkQ';
  assert.equal(redactHeaderValue('X-Debug', `token ${full}`), `token ${REDACTED}`, 'no part of the JWE is left');
  assert.equal(redactText(`{"note":"${full}"}`), `{"note":"${REDACTED}"}`);
  assert.ok(!redactText(JWE).includes('dGhlIGNpcGhlcnRleHQ'), 'a JWE with an empty key part too');
});

test('SEC-H6: Link and Refresh headers lose the credentials inside the URLs they embed', () => {
  const link = redactHeaderValue('Link', '<https://api.test/page2?access_token=abc123secret&page=2>; rel="next"');
  assert.ok(!link.includes('abc123secret'), link);
  assert.ok(link.includes('page=2') && link.includes('rel="next"'), 'the rest of the header stays');
  const refresh = redactHeaderValue('Refresh', '0; url=https://app.test/cb?code=oneTimeCode987&state=xyz');
  assert.ok(!refresh.includes('oneTimeCode987'), refresh);
  assert.ok(refresh.includes('state=xyz'));
  assert.equal(redactHeaderValue('Link', '<https://api.test/page2>; rel="next"'), '<https://api.test/page2>; rel="next"', 'a plain link stays');
});

test('SEC-H6: a quoted name="value" pair with a credential name loses its value (header parameters, attributes, text)', () => {
  const out = redactText(`Set it with password="hunter2hunter2" and color="red"`);
  assert.ok(!out.includes('hunter2hunter2'), out);
  assert.ok(out.includes('color="red"'), 'other pairs stay');
  assert.ok(!redactHeaderValue('WWW-Authenticate', `Digest realm="api", nonce="abc", access_token='zzz999yyy'`).includes('zzz999yyy'));
  assert.equal(redactText(`name="email" value="a@b.c"`), `name="email" value="a@b.c"`);
});

test('SEC-H6: plural names are redacted only when the value is a string; counts and limits stay readable', () => {
  assert.ok(!redactText('{"secrets": "s3cr3tvalue"}').includes('s3cr3tvalue'));
  assert.ok(!redactText('{"passwords": "pa55w0rdvalue"}').includes('pa55w0rdvalue'));
  assert.ok(!redactText('{"refreshTokens": "r3fr3shvalue"}').includes('r3fr3shvalue'));
  // No blanket plural-token rule: these are numbers and settings, and the tools must keep showing them.
  assert.equal(redactText('{"max_tokens": 1024}'), '{"max_tokens": 1024}');
  assert.equal(redactText('{"total_tokens": 5120, "prompt_tokens": 80}'), '{"total_tokens": 5120, "prompt_tokens": 80}');
  assert.equal(redactText('{"tokens": 123}'), '{"tokens": 123}');
  assert.equal(redactText('{"tokens": [1,2,3]}'), '{"tokens": [1,2,3]}');
});

test('SEC-H6: url(...) in a CSS value is cleaned like any other URL', () => {
  assert.equal(redactCssUrls('url(https://cdn.test/a.png)'), 'url(https://cdn.test/a.png)', 'a plain image stays');
  const quoted = redactCssUrls('url("https://cdn.test/a.png?sig=abc999secret&w=10")');
  assert.ok(!quoted.includes('abc999secret') && quoted.startsWith('url("') && quoted.endsWith('")'), quoted);
  assert.ok(quoted.includes('w=10'));
  const bare = redactCssUrls('image-set(url(https://u:pw12345@cdn.test/a.png) 1x)');
  assert.ok(!bare.includes('pw12345'), bare);
  assert.ok(!redactCssUrls("url('https://x.test/f?access_token=tok55tok55')").includes('tok55tok55'));
});

test('SEC-H6: a cross-origin request keeps its path but a token in that path is redacted', () => {
  const url = requestUrl(`https://auth.other.test/verify/${JWT}?token=abc`, 'https://app.test/');
  assert.ok(!url.includes(JWT.slice(0, 20)), url);
  assert.ok(!url.includes('token=abc'), 'the query was already dropped off the page origin');
  assert.ok(url.startsWith('https://auth.other.test/verify/'));
  assert.equal(requestUrl('https://cdn.other.test/lib/app.js?v=3', 'https://app.test/'), 'https://cdn.other.test/lib/app.js');
});

test('SEC-H6: a long css value that never closes its url( is read in bounded time and nothing past the cap is passed on', () => {
  const hostile = 'url('.repeat(60000);
  const t0 = Date.now();
  redactCssUrls(hostile);
  assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`);
  const late = `${'a'.repeat(5000)} url("https://cdn.test/a.png?sig=latesecret123")`;
  assert.ok(!redactCssUrls(late).includes('latesecret123'));
});

test('SEC-H6: hostile long tokens are scanned in linear time', () => {
  const t0 = Date.now();
  const long = '-eyJ'.repeat(25000);
  redactText(long);
  redactHeaderValue('Link', long);
  redactUrl(`https://x.test/${long}`);
  assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0} ms`);
  assert.ok(!redactText(`x ${JWT}`).includes(JWT.slice(0, 20)), 'a normal JWT is still found');
});

test('SEC-H6: Link and Refresh targets are redacted when relative, and the first form field inside JSON goes too', () => {
  assert.ok(!redactHeaderValue('Link', '</next?token=SECRETVAL1>; rel="next"').includes('SECRETVAL1'));
  assert.ok(!redactHeaderValue('Refresh', '5;URL=/x?token=SECRETVAL2').includes('SECRETVAL2'));
  assert.ok(!redactHeaderValue('Link', '<../n?access_token=SECRETVAL3>; rel=next').includes('SECRETVAL3'));
  assert.ok(redactHeaderValue('Link', '<https://a.test/p?page=2>; rel="next"').includes('page=2'), 'a page number stays');
  assert.ok(!redactText('{"body":"token=SECRETVAL4&x=1"}').includes('SECRETVAL4'));
  assert.ok(redactText('{"body":"x=1"}').includes('x=1'));
});

test('SEC-H6: a list of strings under a credential name goes whole, and other lists are left alone', () => {
  assert.ok(!redactText('{"Set-Cookie":["sid=SECRETVAL5","b=2"]}').includes('SECRETVAL5'));
  assert.ok(!redactText('{"secrets": [ "SECRETVAL6" , "x" ]}').includes('SECRETVAL6'));
  assert.equal(redactText('{"items":["a","b"]}'), '{"items":["a","b"]}');
  assert.ok(!redactText('{"data":[{"password":"SECRETVAL7"}]}').includes('SECRETVAL7'), 'an object inside a list is still read');
});

test('SEC M-4: large SAML inputs, provider tokens, percent-encoded Bearer and extra secret names are redacted', () => {
  const saml = 'A'.repeat(4000);
  const html = `<input type="hidden" name="SAMLResponse" value="${saml}">`;
  assert.ok(!redactText(html).includes(saml), '4 KB SAMLResponse input redacted');
  assert.ok(!redactText('token=ghp_1234567890abcdefghij1234567890abcd').includes('ghp_1234'));
  assert.ok(!redactText('aws AKIAIOSFODNN7EXAMPLE here').includes('AKIAIOSFODNN7EXAMPLE'));
  assert.ok(!redactText('stripe sk_live_51H7abcDEF1234567890').includes('sk_live_51H7'));
  assert.ok(!redactUrl('https://app.test/?auth=Bearer%20secretTokenValue123').includes('secretTokenValue123'));
  assert.equal(isSecretName('jwt'), true);
  assert.equal(isSecretName('iban'), true);
});
