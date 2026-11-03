#!/usr/bin/env node
// The owner's view of the early-access data in D1. There is no admin page on the site: every read and
// every moderation step goes through wrangler, which needs the owner's Cloudflare login.
//
//   npm run data                 summary: sign-ups, ideas by votes, pending suggestions
//   npm run data -- signups      every sign-up (email, features, note, date)
//   npm run data -- pending      suggestions waiting for review
//   npm run data -- approve 12   show suggestion 12 on /ideas
//   npm run data -- reject 12    hide it for good
//   npm run data -- schema       create the tables (safe to repeat)
//   npm run data -- seed         add the planned Pro features (safe to repeat)
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DB = 'browserzap-site';
const webDir = fileURLToPath(new URL('..', import.meta.url));
const [command = 'summary', arg] = process.argv.slice(2);

// wrangler's own entry run by this Node, without a shell, so a query needs no quoting on any platform.
function wranglerEntry() {
  const local = join(webDir, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  if (existsSync(local)) return local;
  const root = spawnSync('npm', ['root', '-g'], { encoding: 'utf8', shell: process.platform === 'win32' }).stdout.trim();
  const global = join(root, 'wrangler', 'bin', 'wrangler.js');
  if (existsSync(global)) return global;
  console.error('wrangler not found: npm install -g wrangler, then wrangler login');
  process.exit(1);
}
function wrangler(args) {
  const result = spawnSync(process.execPath, [wranglerEntry(), 'd1', 'execute', DB, '--remote', '--json', ...args], {
    cwd: webDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
  });
  if (result.status !== 0) { process.stdout.write(result.stdout ?? ''); process.exit(result.status ?? 1); }
  try {
    for (const block of JSON.parse(result.stdout)) {
      if (block.results?.length) console.table(block.results);
      else console.log(`ok (${block.meta?.changes ?? 0} changed)`);
    }
  } catch {
    process.stdout.write(result.stdout);
  }
}
const sql = (query) => wrangler(['--command', query]);

function id() {
  if (!/^\d+$/.test(arg ?? '')) { console.error('Give the idea id as a number, e.g. npm run data -- approve 12'); process.exit(2); }
  return Number(arg);
}

const IDEAS_BY_VOTES = `SELECT i.id, i.status, (SELECT COUNT(*) FROM votes v WHERE v.idea_id = i.id) AS votes,
  (SELECT COUNT(*) FROM signups s WHERE ',' || s.features || ',' LIKE '%,' || i.id || ',%') AS wanted_by_signups, i.title
  FROM ideas i WHERE i.status IN ('planned','approved') ORDER BY votes DESC`;

switch (command) {
  case 'summary':
    sql(`SELECT (SELECT COUNT(*) FROM signups) AS signups, (SELECT COUNT(*) FROM signups WHERE created_at >= datetime('now','-7 days')) AS signups_7d,
      (SELECT COUNT(*) FROM votes) AS votes, (SELECT COUNT(*) FROM ideas WHERE status='pending') AS pending_ideas`);
    sql(IDEAS_BY_VOTES);
    break;
  case 'signups': sql('SELECT id, email, features, note, source, created_at FROM signups ORDER BY id DESC'); break;
  case 'ideas': sql(IDEAS_BY_VOTES); break;
  case 'pending': sql("SELECT id, title, detail, created_at FROM ideas WHERE status='pending' ORDER BY id"); break;
  case 'approve': sql(`UPDATE ideas SET status='approved' WHERE id=${id()} AND status='pending'`); break;
  case 'reject': sql(`UPDATE ideas SET status='rejected' WHERE id=${id()} AND status IN ('pending','approved')`); break;
  case 'schema': wrangler(['--file', 'db/schema.sql']); break;
  case 'seed': wrangler(['--file', 'db/seed.sql']); break;
  default: console.error(`Unknown command: ${command}`); process.exit(2);
}
