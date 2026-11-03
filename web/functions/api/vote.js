// POST /api/vote — { id, on: boolean }. One vote per idea per visitor (salted IP hash); only public ideas.
import { json, readJson, sameSite, underLimit, voterId } from '../../server/api.js';

export async function onRequestPost({ request, env }) {
  if (!sameSite(request, env)) return json({ ok: false, error: 'forbidden' }, 403);
  const body = await readJson(request);
  const id = body?.id;
  if (!Number.isInteger(id) || id <= 0) return json({ ok: false, error: 'bad_request' }, 400);

  const idea = await env.DB.prepare("SELECT id FROM ideas WHERE id = ? AND status IN ('planned', 'approved')").bind(id).first();
  if (!idea) return json({ ok: false, error: 'not_found' }, 404);

  const voter = await voterId(request, env);
  if (!(await underLimit(env, voter, 'vote', 60, 3600))) return json({ ok: false, error: 'rate' }, 429);

  if (body.on === false) {
    await env.DB.prepare('DELETE FROM votes WHERE idea_id = ? AND voter = ?').bind(id, voter).run();
  } else {
    await env.DB.prepare('INSERT OR IGNORE INTO votes (idea_id, voter) VALUES (?, ?)').bind(id, voter).run();
  }
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM votes WHERE idea_id = ?').bind(id).first();
  return json({ ok: true, votes: row?.n ?? 0, mine: body.on !== false });
}

export function onRequest() {
  return json({ ok: false, error: 'method' }, 405);
}
