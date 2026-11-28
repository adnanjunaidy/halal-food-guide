import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

export const TTL_MS = 30 * 24 * 60 * 60 * 1000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS places (
  id TEXT PRIMARY KEY,               -- 'osm:node/123' | 'google:<placeId>'
  source TEXT NOT NULL,              -- 'osm' | 'google' | 'osm+google'
  name TEXT NOT NULL,
  category TEXT NOT NULL,            -- 'restaurant' | 'store'
  kind TEXT,                         -- restaurant, fast_food, cafe, butcher, supermarket...
  cuisine TEXT,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  address TEXT,
  phone TEXT,
  website TEXT,
  osm_halal_tag TEXT,                -- raw diet:halal value
  google_place_id TEXT,
  google_maps_url TEXT,
  google_reviews_json TEXT,          -- review excerpts, only when a Google key is set
  evidence_json TEXT,                -- [{url, text}] snippets sent to the classifier
  label TEXT NOT NULL DEFAULT 'unclear',   -- fully_halal | halal_options | unclear | not_halal (phone report only)
  confidence REAL NOT NULL DEFAULT 0,
  evidence TEXT,
  source_url TEXT,
  certifier TEXT,
  classified_by TEXT,                -- osm_tag | claude | community | web_search | no_evidence | failed | user_report
  status TEXT NOT NULL DEFAULT 'deferred', -- deferred | pending | ready | retry | research | done
  priority REAL NOT NULL DEFAULT 0,  -- distance from the search centre; lower is sooner
  attempts INTEGER NOT NULL DEFAULT 0,
  next_retry_at INTEGER,
  last_error TEXT,
  fetched_at INTEGER NOT NULL,       -- when source data was pulled (30-day TTL)
  checked_at INTEGER,                -- when it was last classified
  community_checked_at INTEGER,      -- when Reddit/forums/reviews were last searched for it
  report_outcome TEXT,               -- the user's phone report: fully_halal | halal_options | not_halal | no_answer
  report_note TEXT,
  reported_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_places_geo ON places(lat, lon);
CREATE INDEX IF NOT EXISTS idx_places_status ON places(status, priority);

CREATE TABLE IF NOT EXISTS searches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  radius_m REAL NOT NULL,
  fetched_at INTEGER NOT NULL,
  place_count INTEGER NOT NULL DEFAULT 0,
  google_used INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS geocode_cache (
  query TEXT PRIMARY KEY,
  results_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS product_searches (
  query TEXT PRIMARY KEY,
  results_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);
`;

const g = globalThis as unknown as { __halalDb?: DatabaseSync };

export function db(): DatabaseSync {
  if (!g.__halalDb) {
    const dir = path.join(process.cwd(), "data");
    fs.mkdirSync(dir, { recursive: true });
    const d = new DatabaseSync(path.join(dir, "halal.db"));
    d.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    d.exec(SCHEMA);
    // Databases created by an earlier version lack the newer columns.
    const cols = d.prepare("PRAGMA table_info(places)").all() as { name: string }[];
    const added = {
      community_checked_at: "INTEGER",
      report_outcome: "TEXT",
      report_note: "TEXT",
      reported_at: "INTEGER",
    };
    for (const [name, type] of Object.entries(added)) {
      if (!cols.some((c) => c.name === name)) d.exec(`ALTER TABLE places ADD COLUMN ${name} ${type}`);
    }
    g.__halalDb = d;
  }
  return g.__halalDb;
}

/** Run fn inside a transaction. */
export function tx<T>(fn: () => T): T {
  const d = db();
  d.exec("BEGIN");
  try {
    const out = fn();
    d.exec("COMMIT");
    return out;
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  }
}
