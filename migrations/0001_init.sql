-- Signpost schema, version 1. See docs/api.md for the decisions behind it.
--
-- Conventions
--   * Timestamps are ISO-8601 UTC strings in the fixed form YYYY-MM-DDTHH:MM:SS.sssZ
--     (what Date.prototype.toISOString() returns), so string comparison is time comparison.
--   * `day` is a YYYY-MM-DD string in the deployment's REPORT_TZ.
--   * Identities (created_by, updated_by) are "<kind>:<id>", for example "user:alice@example.com".
--   * D1 enforces foreign keys. Links are never hard deleted, so link_daily rows always keep a parent.

CREATE TABLE links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  host TEXT NOT NULL,
  path TEXT NOT NULL,
  target_url TEXT NOT NULL,
  utm_source TEXT,
  utm_medium TEXT,
  utm_campaign TEXT,
  utm_term TEXT,
  utm_content TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  expires_at TEXT,
  redirect_code INTEGER NOT NULL DEFAULT 302 CHECK (redirect_code IN (301, 302, 307, 308)),
  external_ref TEXT,
  tags TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags) AND json_type(tags) = 'array'),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  -- Applies to soft-deleted rows too: a deleted link keeps its path reserved.
  UNIQUE (host, path),
  -- NULLs are distinct in SQLite unique indexes, so links without a reference never collide.
  UNIQUE (external_ref)
);

-- Default list order and keyset pagination (created_at DESC, id DESC).
CREATE INDEX links_created_at ON links (created_at DESC, id DESC);
-- Campaign filter on the links list and campaign report grouping.
CREATE INDEX links_utm_campaign ON links (utm_campaign);
-- "Created by" table in settings; filter by creator.
CREATE INDEX links_created_by ON links (created_by);

CREATE TABLE link_daily (
  link_id INTEGER NOT NULL REFERENCES links (id),
  day TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  source TEXT NOT NULL CHECK (source IN ('ae', 'import')),
  -- Clicks by people. Crawlers and link previews are counted separately in bot_clicks.
  clicks INTEGER NOT NULL DEFAULT 0 CHECK (clicks >= 0),
  bot_clicks INTEGER NOT NULL DEFAULT 0 CHECK (bot_clicks >= 0),
  PRIMARY KEY (link_id, day, source)
) WITHOUT ROWID;

-- Totals and charts across all links for a day range (overview, campaign report).
CREATE INDEX link_daily_day ON link_daily (day);

CREATE TABLE utm_presets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- NOCASE: "Blog-X" and "blog-x" are the same preset, and lookups by name ignore ASCII case.
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  utm_source TEXT,
  utm_medium TEXT,
  utm_campaign TEXT,
  utm_term TEXT,
  utm_content TEXT,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Values are JSON text. Missing keys mean "use the default" (see src/contract/settings.ts).
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL CHECK (json_valid(value)),
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE rollup_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trigger TEXT NOT NULL CHECK (trigger IN ('cron', 'manual')),
  status TEXT NOT NULL CHECK (status IN ('running', 'ok', 'error')),
  -- The window of REPORT_TZ days that was recomputed, inclusive, YYYY-MM-DD.
  first_day TEXT NOT NULL,
  last_day TEXT NOT NULL,
  days INTEGER NOT NULL CHECK (days BETWEEN 1 AND 90),
  rows_written INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  started_by TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE INDEX rollup_runs_started_at ON rollup_runs (started_at DESC);
