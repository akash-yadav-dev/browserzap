-- browserzap.com early-access data (Cloudflare D1, database `browserzap-site`).
-- Read only by the owner, with `npm run data` (wrangler, the owner's Cloudflare login).
-- No IP address is stored: `voter` is a salted SHA-256 of the IP (salt = Pages secret VOTER_SALT).

CREATE TABLE IF NOT EXISTS signups (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  email      TEXT NOT NULL UNIQUE,
  features   TEXT NOT NULL DEFAULT '',   -- comma-separated idea ids the person cares about
  note       TEXT NOT NULL DEFAULT '',
  source     TEXT NOT NULL DEFAULT '',   -- the page the form was sent from
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- status: 'planned' (seeded by the owner, public), 'approved' (a suggestion the owner accepted, public),
-- 'pending' (a new suggestion, never shown until approved), 'rejected'.
CREATE TABLE IF NOT EXISTS ideas (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL,
  detail     TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('planned', 'approved', 'pending', 'rejected')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS votes (
  idea_id    INTEGER NOT NULL REFERENCES ideas(id),
  voter      TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (idea_id, voter)
);

-- Rate limiting: one row per write, pruned after a day.
CREATE TABLE IF NOT EXISTS hits (
  voter TEXT NOT NULL,
  kind  TEXT NOT NULL,
  at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS hits_voter_kind_at ON hits (voter, kind, at);
