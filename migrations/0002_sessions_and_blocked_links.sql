-- Session revocation. Sessions live in KV (robotaxi-codes-sessions) keyed by the
-- token's hash, and KV can't list one account's sessions. Instead, every
-- request already re-reads the account row from D1, and a session created
-- before users.sessions_after (epoch milliseconds) is refused. "Sign out of all
-- devices" and suspensions set it to now.
ALTER TABLE users ADD COLUMN sessions_after INTEGER NOT NULL DEFAULT 0;

-- Links removed by moderation stay blocked after the account that posted them
-- is deleted. Only a SHA-256 of the normalized link is kept, nothing about the
-- account. (While the account exists, its removed listing row does this job.)
CREATE TABLE blocked_links (
  link_hash TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
