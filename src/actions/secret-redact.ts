/**
 * Credential redaction for the network debugging tools (0.9.1): `page_network`,
 * `page_request`, `page_stream` and `page_har` hand an agent headers, URLs,
 * response bodies and live frames, and any of them can carry a token. This
 * module replaces credential-shaped values with "[redacted]" before anything
 * is stored, so no ring buffer, result or HAR export holds one.
 *
 * What counts as a credential:
 *   - a header, query parameter, form field or JSON key whose name says so
 *     (authorization, cookie, *token, *secret, password, api key, session id,
 *     signature, csrf, otp, cvv, …);
 *   - in a query string only, also `code`, `key` and `sig` (OAuth codes, API
 *     keys, signed URLs) — as JSON keys those are usually error codes and ids;
 *   - anywhere in a header value or a body: a JWT, and a Bearer/Basic/Token
 *     credential.
 *
 * It is text-based on purpose: a body cut at 64 KB is no longer valid JSON, and
 * reformatting a body would change the evidence. The rest of the text is left
 * exactly as the page sent it. Pure: no Chrome APIs, unit-tested in
 * tests/secret-redact.test.mjs.
 */

export const REDACTED = '[redacted]';

/** Names that are credentials wherever they appear (normalised: lower case, letters and digits only). */
const SECRET_NAMES = new Set([
  'authorization', 'proxyauthorization', 'cookie', 'setcookie', 'auth',
  'password', 'passwd', 'pwd', 'passphrase', 'secret', 'clientsecret',
  'token', 'apikey', 'xapikey', 'xgoogapikey', 'csrf', 'xsrf',
  'sessionid', 'sessid', 'jsessionid', 'phpsessid', 'sid',
  'otp', 'totp', 'mfacode', 'cvv', 'cvc', 'cardnumber', 'privatekey',
  'signature', 'credential', 'credentials', 'xamzsecuritytoken', 'xamzsignature', 'xamzcredential',
  // Cloudflare, Azure API Management, and the *Key names APIs pick for a secret (0.9.1 review).
  'xauthkey', 'ocpapimsubscriptionkey', 'xsecretkey', 'secretkey', 'authkey', 'sessionkey', 'xcsrf',
  'samlresponse', 'authcode', 'accesscode',
]);

/** Extra names that are credentials in a URL query (an OAuth code, a ?key= API key, a signed URL). */
const QUERY_ONLY_NAMES = new Set(['code', 'key', 'sig', 'accesskey', 'xamzsignature', 'ticket', 'samlrequest']);

function normalise(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Whether a header, field or JSON key name holds a credential. */
export function isSecretName(name: string): boolean {
  const n = normalise(name);
  if (!n) return false;
  if (SECRET_NAMES.has(n)) return true;
  return n.endsWith('token') || n.endsWith('secret') || n.includes('password')
    || n.endsWith('apikey') || n.endsWith('sessionid') || n.endsWith('signature')
    || n.endsWith('accesskey') || n.endsWith('privatekey') || n.endsWith('secretkey')
    || n.endsWith('authkey') || n.endsWith('sessionkey') || n.endsWith('subscriptionkey')
    || n.startsWith('xcsrf') || n.startsWith('xxsrf');
}

/** Whether a URL query parameter name holds a credential. */
export function isSecretQueryName(name: string): boolean {
  return isSecretName(name) || QUERY_ONLY_NAMES.has(normalise(name));
}

const JWT = /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g;
const SCHEME_CREDENTIAL = /\b(Bearer|Basic|Token|Digest)\s+[A-Za-z0-9._~+/=-]{8,}/gi;

/** A counter the callers share, so a result can say how many values it hid. */
export interface RedactCount { count: number }

function bump(counter: RedactCount | undefined, by = 1): void {
  if (counter) counter.count += by;
}

/** JWTs and scheme credentials anywhere in free text. */
function redactPatterns(text: string, counter?: RedactCount): string {
  let out = text.replace(JWT, () => { bump(counter); return REDACTED; });
  out = out.replace(SCHEME_CREDENTIAL, (_m, scheme: string) => { bump(counter); return `${scheme} ${REDACTED}`; });
  return out;
}

/** Headers whose value is a URL: an OAuth redirect carries its code or token there. */
const URL_HEADERS = new Set(['location', 'contentlocation', 'referer', 'refresh']);

/**
 * One header value: the whole value when the name is a credential, the URL's
 * credential parameters when the header holds a URL (Location, Referer),
 * otherwise only credential patterns in it.
 */
export function redactHeaderValue(name: string, value: string, counter?: RedactCount): string {
  if (isSecretName(name)) {
    if (value) bump(counter);
    return REDACTED;
  }
  if (URL_HEADERS.has(normalise(name))) return redactUrl(value, counter);
  // Kubernetes and others pass a bearer token as a WebSocket subprotocol.
  if (normalise(name) === 'secwebsocketprotocol') {
    value = value.replace(/(base64url\.bearer\.authorization\.k8s\.io\.)[A-Za-z0-9_=-]+/g, (_m, head: string) => { bump(counter); return `${head}${REDACTED}`; });
  }
  return redactPatterns(value, counter);
}

/** name=value&… with the values of credential names replaced; every other pair exactly as sent. */
function redactPairs(text: string, counter?: RedactCount): string {
  return text.split('&').map((pair) => {
    const eq = pair.indexOf('=');
    if (eq < 0) return pair;
    let name = pair.slice(0, eq);
    try { name = decodeURIComponent(name.replace(/\+/g, ' ')); } catch { /* keep as sent */ }
    if (!isSecretQueryName(name) || eq === pair.length - 1) return pair;
    bump(counter);
    return `${pair.slice(0, eq)}=${encodeURIComponent(REDACTED)}`;
  }).join('&');
}

/**
 * A URL with the values of credential query and fragment parameters replaced
 * (OAuth's implicit flow puts `#access_token=…` in the fragment). The URL is
 * otherwise unchanged (no re-encoding of the parts that stay).
 */
export function redactUrl(url: string, counter?: RedactCount): string {
  const hash = url.indexOf('#');
  const beforeHash = hash < 0 ? url : url.slice(0, hash);
  const q = beforeHash.indexOf('?');
  // user:password@ in the authority is a credential like any other.
  const base = (q < 0 ? beforeHash : beforeHash.slice(0, q))
    .replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#@]*@/i, (_m, scheme: string) => { bump(counter); return `${scheme}${REDACTED}@`; });
  const query = q < 0 ? '' : `?${redactPairs(beforeHash.slice(q + 1), counter)}`;
  const fragment = hash < 0 ? '' : `#${redactPairs(url.slice(hash + 1), counter)}`;
  return redactPatterns(`${base}${query}${fragment}`, counter);
}

/**
 * "key": value pairs in JSON-like text, the value a string, number, boolean or
 * null. A body cut at its size limit can end inside a string, so an unclosed
 * string at the very end counts as a value too.
 */
const JSON_PAIR = /("([^"\\]{1,80})"\s*:\s*)("(?:[^"\\]|\\.)*(?:"|\\?$)|-?\d[\d.eE+-]*|true|false|null)/g;
/** name=value pairs in form-encoded text (a body, an SSE line, a query inside a frame). */
const FORM_PAIR = /(^|[?#&\s;,])([A-Za-z0-9_.\-[\]]{1,80})=([^&\s;,"']+)/g;
/** JSON inside a JSON string ("identifier":"{\"token\":\"…\"}", ActionCable and friends). */
const ESCAPED_JSON_PAIR = /(\\"([^"\\]{1,80})\\"\s*:\s*)\\"((?:[^"\\]|\\[^"])*)\\"/g;
/** JavaScript object literals: an unquoted or single-quoted key, a quoted string value. */
const JS_PAIR = /([{,\s](?:'([^'\\]{1,80})'|([A-Za-z_$][\w$]{0,79}))\s*:\s*)('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/g;
/** An <input> or <meta> tag: its value / content goes when its name says credential (Rails, Django CSRF tokens). */
const HTML_TAG = /<(?:input|meta)\b[^>]{0,2000}>/gi;
const HTML_NAME = /\b(?:name|id|property)\s*=\s*(["'])([^"']{1,80})\1/i;
const HTML_VALUE = /(\b(?:value|content)\s*=\s*)(["'])([^"']*)\2/gi;

/**
 * A response body, WebSocket frame or SSE message: credential JSON keys, form
 * fields and query parameters lose their values; JWTs and Bearer credentials
 * go wherever they are. Everything else is returned exactly as it was.
 */
export function redactText(text: string, counter?: RedactCount): string {
  if (!text) return text;
  let out = text.replace(JSON_PAIR, (match, head: string, name: string, value: string) => {
    if (!isSecretName(name) || value === 'null' || value === '""') return match;
    bump(counter);
    return `${head}"${REDACTED}"`;
  });
  out = out.replace(ESCAPED_JSON_PAIR, (match, head: string, name: string, value: string) => {
    if (!isSecretName(name) || !value) return match;
    bump(counter);
    return `${head}\\"${REDACTED}\\"`;
  });
  out = out.replace(JS_PAIR, (match, head: string, single: string | undefined, bare: string | undefined, value: string) => {
    if (!isSecretName(single ?? bare ?? '') || value.length <= 2) return match;
    bump(counter);
    return `${head}${value[0]}${REDACTED}${value[0]}`;
  });
  out = out.replace(HTML_TAG, (tag) => {
    const name = HTML_NAME.exec(tag)?.[2];
    if (!name || !isSecretName(name)) return tag;
    return tag.replace(HTML_VALUE, (match, head: string, quote: string, value: string) => {
      if (!value) return match;
      bump(counter);
      return `${head}${quote}${REDACTED}${quote}`;
    });
  });
  out = out.replace(FORM_PAIR, (match, lead: string, name: string) => {
    if (!isSecretQueryName(name)) return match;
    bump(counter);
    return `${lead}${name}=${REDACTED}`;
  });
  return redactPatterns(out, counter);
}
