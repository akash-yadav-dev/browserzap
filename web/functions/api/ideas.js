// GET  /api/ideas — the public list: planned and approved ideas with vote counts, and which ones this visitor voted for.
// POST /api/ideas — suggest an idea: { title, detail?, company? (honeypot) }. Stored as 'pending'; never shown until
//                   the owner approves it (npm run data -- approve <id>).
import { clean, json, readJson, sameSite, underLimit, voterId } from '../../server/api.js';

export async function onRequestGet({ request, env }) {
  const voter = await voterId(request, env);
  const { results } = await env.DB.prepare(
    `SELECT i.id, i.title, i.detail, i.status,
            (SELECT COUNT(*) FROM votes v WHERE v.idea_id = i.id) AS votes,
            EXISTS (SELECT 1 FROM votes v WHERE v.idea_id = i.id AND v.voter = ?) AS mine
       FROM ideas i
      WHERE i.status IN ('planned', 'approved')
      ORDER BY votes DESC, i.id ASC
      LIMIT 200`,
  ).bind(voter).all();
  return json({ ok: true, ideas: results.map((r) => ({ ...r, mine: Boolean(r.mine) })) });
}

export async function onRequestPost({ request, env }) {
  if (!sameSite(request, env)) return json({ ok: false, error: 'forbidden' }, 403);
  const body = await readJson(request);
  if (!body) return json({ ok: false, error: 'bad_request' }, 400);
  if (clean(body.company, 100)) return json({ ok: true });

  const title = clean(body.title, 120);
  const detail = clean(body.detail, 1000);
  if (title.length < 4) return json({ ok: false, error: 'title' }, 400);

  const voter = await voterId(request, env);
  if (!(await underLimit(env, voter, 'idea', 5, 86400))) return json({ ok: false, error: 'rate' }, 429);
  const pending = await env.DB.prepare("SELECT COUNT(*) AS n FROM ideas WHERE status = 'pending'").first();
  if ((pending?.n ?? 0) >= 500) return json({ ok: false, error: 'busy' }, 503);

  await env.DB.prepare("INSERT INTO ideas (title, detail, status) VALUES (?, ?, 'pending')").bind(title, detail).run();
  return json({ ok: true });
}

export function onRequest() {
  return json({ ok: false, error: 'method' }, 405);
}
