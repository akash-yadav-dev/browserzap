// Shared helpers for the early-access API (Cloudflare Pages Functions, D1 binding `DB`).
// Nothing here reads data back to a visitor except the public idea list and vote counts.

const ALLOWED_ORIGINS = new Set(['https://browserzap.com', 'https://www.browserzap.com']);
const MAX_BODY = 4096;

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/**
 * Same-site browsers only: a JSON POST from browserzap.com (or a pages.dev preview of this project).
 * `wrangler pages dev --binding ALLOW_LOCAL_ORIGIN=1` also accepts http://localhost and 127.0.0.1; production never sets it.
 */
export function sameSite(request, env = {}) {
  const origin = request.headers.get('origin') || '';
  if (ALLOWED_ORIGINS.has(origin)) return true;
  if (env.ALLOW_LOCAL_ORIGIN === '1' && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) return true;
  return /^https:\/\/([a-z0-9-]+\.)?browserzap\.pages\.dev$/.test(origin);
}

/** Parse a small JSON body, or null. */
export async function readJson(request) {
  if (!(request.headers.get('content-type') || '').startsWith('application/json')) return null;
  const length = Number(request.headers.get('content-length') || '0');
  if (length > MAX_BODY) return null;
  const text = await request.text();
  if (text.length > MAX_BODY) return null;
  try {
    const body = JSON.parse(text);
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

/** Trim, drop control characters, cap the length. */
export function clean(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

/** A salted hash of the caller's IP: votes and rate limits without storing an address. */
export async function voterId(request, env) {
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const salt = env.VOTER_SALT || 'browserzap-site';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}:${ip}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** True when this voter is under `limit` writes of `kind` in the last `windowSec`; records the write. */
export async function underLimit(env, voter, kind, limit, windowSec) {
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare('DELETE FROM hits WHERE at < ?').bind(now - 86400).run();
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM hits WHERE voter = ? AND kind = ? AND at >= ?')
    .bind(voter, kind, now - windowSec).first();
  if ((row?.n ?? 0) >= limit) return false;
  await env.DB.prepare('INSERT INTO hits (voter, kind, at) VALUES (?, ?, ?)').bind(voter, kind, now).run();
  return true;
}
