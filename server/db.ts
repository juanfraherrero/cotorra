import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Dates are ISO texts in UTC, so they sort correctly and are easy to read.
// To change the tables later, add a step at the end. Never edit an old one.
const STEPS = [
  `
  CREATE TABLE topics (
    id   TEXT PRIMARY KEY,
    name TEXT NOT NULL
  ) STRICT;

  -- X accounts people asked to hear in a topic.
  CREATE TABLE topic_accounts (
    topic_id     TEXT NOT NULL REFERENCES topics(id),
    handle       TEXT NOT NULL COLLATE NOCASE,
    status       TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
    requested_at TEXT NOT NULL,
    decided_at   TEXT,
    PRIMARY KEY (topic_id, handle)
  ) STRICT;

  -- Where posts come from: a news feed (its address) or an X account ("x:name").
  CREATE TABLE sources (
    id         TEXT PRIMARY KEY,
    kind       TEXT NOT NULL CHECK (kind IN ('news', 'x')),
    x_id       TEXT,
    x_name     TEXT,
    x_handle   TEXT,
    profile_at TEXT, -- when the X name was read
    checked_at TEXT, -- when new posts were last asked for
    full_at    TEXT  -- X: when every post was last read again, to notice deleted ones
  ) STRICT;

  CREATE TABLE posts (
    id            TEXT PRIMARY KEY,
    source_id     TEXT NOT NULL REFERENCES sources(id),
    source_name   TEXT NOT NULL,
    author_name   TEXT,
    author_handle TEXT,
    title         TEXT,
    text          TEXT NOT NULL,
    lang          TEXT NOT NULL,
    url           TEXT NOT NULL,
    x_post_id     TEXT,
    created_at    TEXT NOT NULL, -- published by its author
    read_at       TEXT NOT NULL, -- first read by Cotorra
    checked_at    TEXT NOT NULL  -- last seen at its source
  ) STRICT;
  CREATE INDEX posts_by_source ON posts (source_id);
  CREATE INDEX posts_by_date ON posts (created_at);

  CREATE TABLE topic_posts (
    topic_id TEXT NOT NULL REFERENCES topics(id),
    post_id  TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    added_at TEXT NOT NULL,
    PRIMARY KEY (topic_id, post_id)
  ) STRICT;
  CREATE INDEX topic_posts_by_post ON topic_posts (post_id);

  -- What reading X cost each month, in thousandths of a dollar.
  CREATE TABLE spending (
    month TEXT PRIMARY KEY,
    mills INTEGER NOT NULL
  ) STRICT;
  `,
];

/** Opens the database, creating or updating its tables. Use ":memory:" for a temporary one. */
export function openDb(file: string): DatabaseSync {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  transaction(db, () => {
    const { user_version: version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (version > STEPS.length) throw new Error("This database was made by a newer version of Cotorra.");
    for (const step of STEPS.slice(version)) db.exec(step);
    db.exec(`PRAGMA user_version = ${STEPS.length}`);
  });
  return db;
}

/** All or nothing: if `work` fails, none of its changes are kept. */
export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
