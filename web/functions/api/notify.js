// POST /api/notify — join the Pro early-access list.
// Body: { email, features?: number[], note?, source?, company? (honeypot, must be empty) }.
// The reply never says whether the email was already on the list.
import { clean, json, readJson, sameSite, underLimit, voterId } from '../../server/api.js';

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;

export async function onRequestPost({ request, env }) {
  if (!sameSite(request, env)) return json({ ok: false, error: 'forbidden' }, 403);
  const body = await readJson(request);
  if (!body) return json({ ok: false, error: 'bad_request' }, 400);
  if (clean(body.company, 100)) return json({ ok: true }); // honeypot: pretend it worked

  const email = clean(body.email, 254).toLowerCase();
  if (!EMAIL.test(email)) return json({ ok: false, error: 'email' }, 400);
  const features = Array.isArray(body.features)
    ? [...new Set(body.features.filter((id) => Number.isInteger(id) && id > 0 && id < 100000))].slice(0, 20).join(',')
    : '';
  const note = clean(body.note, 500);
  const source = clean(body.source, 100);

  const voter = await voterId(request, env);
  if (!(await underLimit(env, voter, 'notify', 5, 3600))) return json({ ok: false, error: 'rate' }, 429);

  await env.DB.prepare(
    `INSERT INTO signups (email, features, note, source) VALUES (?, ?, ?, ?)
     ON CONFLICT(email) DO UPDATE SET features = excluded.features,
       note = CASE WHEN excluded.note = '' THEN signups.note ELSE excluded.note END`,
  ).bind(email, features, note, source).run();
  return json({ ok: true });
}

export function onRequest() {
  return json({ ok: false, error: 'method' }, 405);
}
