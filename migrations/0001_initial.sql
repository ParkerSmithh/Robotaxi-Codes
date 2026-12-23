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

-- Referral listings. One per account while active or paused, one per normalized
-- link across accounts: enforced here, not only in code.
-- status: active | paused (owner) | deleted (owner) | removed (admin; link can't
--         be relisted) | disabled (admin; e.g. link stopped working)
CREATE TABLE referral_listings (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  link TEXT NOT NULL,
  link_norm TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'deleted', 'removed', 'disabled')),
  rank_key INTEGER NOT NULL,
  since_at TEXT NOT NULL,
  limit_month TEXT,                  -- 'YYYY-MM' when the owner marked the monthly limit reached
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT,
  confirmed_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT,
  ended_reason TEXT
);
CREATE UNIQUE INDEX idx_listing_one_per_user ON referral_listings(user_id) WHERE status IN ('active', 'paused');
CREATE UNIQUE INDEX idx_listing_unique_link ON referral_listings(link_norm) WHERE status IN ('active', 'paused');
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
  month TEXT NOT NULL,               -- 'YYYY-MM'
  rewards INTEGER NOT NULL DEFAULT 0 CHECK (rewards BETWEEN 0 AND 1000),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, month)
);

-- Seed: Tesla's announced program as shown in the Robotaxi app ("Take a Ride to
-- Share a Ride": $10 in ride credits per friend who takes a ride, max 15 per
-- month). Public submissions stay CLOSED: submissions_enabled and terms_verified
-- are false and no link allow-rule exists until Tesla's official referral link
-- format and Robotaxi terms are confirmed. Vehicle-referral formats are blocked.
INSERT INTO settings (key, value) VALUES
  ('program', '{"status":"live","reward_amount":10,"monthly_limit":15,"monthly_max":150,"new_rider_reward":"","offer_text":"You''ll get $10 in ride credits for every friend who takes a ride. Max 15 per month.","where_to_find":"In the Tesla Robotaxi app","submissions_enabled":false,"terms_verified":false,"terms_url":"","sources":[],"allowed_link_rules":[],"blocked_link_rules":["tesla.com/referral","tesla.com/*/referral","ts.la"],"stale_after_days":60,"announcement":"","last_verified":"2026-12-22"}');
