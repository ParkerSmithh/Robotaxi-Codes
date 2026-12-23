-- Robotaxi Codes: initial schema for a NEW, EMPTY D1 database (robotaxi-codes-db).
-- Adapted from Cybercab Hunter's users/google_connections/referral tables
-- (0001, 0007, 0011, 0062) without any of its other features or data.

-- Accounts. Google is the only sign-in; google_sub is the identity.
-- role: 'admin' is granted at sign-in from the ADMIN_EMAILS secret (worker/auth.js)
-- or by another admin; nobody starts as admin from this migration.
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  google_name TEXT,
  display_name TEXT,                 -- public name; defaults to the Google name
  avatar_url TEXT,                   -- Google picture (https) or NULL for initials
  anonymous INTEGER NOT NULL DEFAULT 0 CHECK (anonymous IN (0, 1)),
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  suspended_reason TEXT,
  rank_key INTEGER NOT NULL,         -- fixed rotation slot (hash of id): editing never moves it
  first_listed_at TEXT,              -- first ever listing ("Newest"; reposting keeps it)
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT
);
CREATE INDEX idx_users_email ON users(email);
CREATE INDEX idx_users_role ON users(role) WHERE role = 'admin';

-- Referral listings. Monthly cycle: every listing belongs to the calendar month
-- (America/Chicago) it was published in, cycle_month 'YYYY-MM'. An account can
-- publish ONE listing per month; a normalized link can be listed once per month
-- across accounts. Both are enforced here, not only in code. Listings go live as
-- soon as they pass the automatic checks (no manual approval). The hourly cron
-- (worker/reset.js) deletes every listing from earlier months, except 'removed'
-- rows, which are kept so a moderated link can never be relisted.
-- status: active | paused (owner) | deleted (owner; still uses up the month) |
--         replaced (owner swapped it for a new link; the new row takes the month) |
--         removed (admin; link can't be relisted) | disabled (admin)
CREATE TABLE referral_listings (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  link TEXT NOT NULL,
  link_norm TEXT NOT NULL,
  cycle_month TEXT NOT NULL CHECK (cycle_month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'replaced', 'deleted', 'removed', 'disabled')),
  rank_key INTEGER NOT NULL,
  since_at TEXT NOT NULL,
  limit_month TEXT,                  -- 'YYYY-MM' when the owner marked the monthly limit reached
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT,
  confirmed_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT,
  ended_reason TEXT
);
CREATE UNIQUE INDEX idx_listing_one_per_month ON referral_listings(user_id, cycle_month) WHERE status <> 'replaced';
CREATE UNIQUE INDEX idx_listing_unique_link ON referral_listings(link_norm, cycle_month) WHERE status IN ('active', 'paused');
CREATE INDEX idx_listing_cycle ON referral_listings(cycle_month, status);
CREATE INDEX idx_listing_rotation ON referral_listings(status, rank_key);
CREATE INDEX idx_listing_newest ON referral_listings(status, since_at DESC, id DESC);
CREATE INDEX idx_listing_link_history ON referral_listings(link_norm, status);
CREATE INDEX idx_listing_user ON referral_listings(user_id, created_at DESC);

CREATE TABLE referral_reports (
  id TEXT PRIMARY KEY,
  listing_id TEXT NOT NULL REFERENCES referral_listings(id) ON DELETE CASCADE,
  reporter_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (reason IN ('not_working', 'not_robotaxi', 'suspicious', 'spam', 'duplicate', 'other')),
  details TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (listing_id, reporter_user_id)
);
CREATE INDEX idx_reports_open ON referral_reports(status, created_at DESC);
CREATE INDEX idx_reports_reporter ON referral_reports(reporter_user_id, created_at);

-- Program settings (one JSON row, 'program'). Directory counts are computed on
-- read (edge-cached), never stored, so they can't drift or be inflated.
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by TEXT
);

-- Every write by a user or admin: listing changes, moderation, suspensions,
-- role changes, settings. Private to admins.
CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT,
  subject_user_id TEXT,
  listing_id TEXT,
  action TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_audit_recent ON audit_log(created_at DESC);
CREATE INDEX idx_audit_subject ON audit_log(subject_user_id, action, created_at);
CREATE INDEX idx_audit_actor ON audit_log(actor_user_id, created_at);

-- Optional, SELF-REPORTED monthly reward tracking. Robotaxi Codes has no access
-- to Tesla's reward records.
CREATE TABLE reward_progress (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  month TEXT NOT NULL,               -- 'YYYY-MM' (America/Chicago); past months are cleared by the monthly reset
  rewards INTEGER NOT NULL DEFAULT 0 CHECK (rewards BETWEEN 0 AND 1000),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, month)
);

-- Seed: Tesla's announced program as shown in the Robotaxi app ("Take a Ride to
-- Share a Ride": $10 in ride credits per friend who takes a ride, max 15 per
-- month). Public publishing starts CLOSED (owner decision, 2026-12-23):
-- submissions_enabled and terms_verified are false until an admin has checked
-- Tesla's Robotaxi referral terms and switches them on in Admin > Settings.
-- Once open, a signed-in user's listing goes live after the automatic checks,
-- with no manual approval. Links must match referral_url_template, a TEMPORARY
-- format editable in Admin > Settings; a bare code is expanded into it. In
-- production, publishing also needs TURNSTILE_SECRET_KEY. Vehicle-referral
-- formats are always blocked.
INSERT INTO settings (key, value) VALUES
  ('program', '{"status":"live","reward_amount":10,"monthly_limit":15,"monthly_max":150,"new_rider_reward":"","offer_text":"You''ll get $10 in ride credits for every friend who takes a ride. Max 15 per month.","where_to_find":"In the Tesla Robotaxi app","submissions_enabled":false,"terms_verified":false,"referral_url_template":"https://tesla.com/robotaxi/{code}","terms_url":"","sources":[],"allowed_link_rules":[],"blocked_link_rules":["tesla.com/referral","tesla.com/*/referral","ts.la"],"stale_after_days":60,"announcement":"","last_verified":"2026-12-23"}');
