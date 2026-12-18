import type { DatabaseSync } from "node:sqlite";
import { transaction } from "./db.ts";
import type { Item } from "./types.ts";

const DAY = 24 * 60 * 60_000;
/** How long posts are kept. */
export const KEEP = 3 * DAY;
/** X posts must be read again this often, so the ones deleted there disappear here. */
export const RECHECK = DAY;

export interface Source {
  id: string;
  kind: "news" | "x";
  x_id: string | null;
  x_name: string | null;
  x_handle: string | null;
  profile_at: string | null;
  checked_at: string | null;
  full_at: string | null;
}

export const xSource = (handle: string) => `x:${handle.toLowerCase()}`;
const iso = (ms: number) => new Date(ms).toISOString();

/** The saved posts, their sources, and which topics they're in. */
export class Store {
  #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  /** The sources with these ids, adding the ones that are new. */
  sources(kind: Source["kind"], ids: string[]): Source[] {
    const add = this.#db.prepare("INSERT INTO sources (id, kind) VALUES (?, ?) ON CONFLICT DO NOTHING");
    const get = this.#db.prepare("SELECT * FROM sources WHERE id = ?");
    return ids.map((id) => {
      const found = get.get(id);
      if (!found) add.run(id, kind);
      return (found ?? get.get(id)) as unknown as Source;
    });
  }

  saveProfile(id: string, user: { id: string; name: string; username: string }, now: number) {
    this.#db
      .prepare("UPDATE sources SET x_id = ?, x_name = ?, x_handle = ?, profile_at = ? WHERE id = ?")
      .run(user.id, user.name, user.username, iso(now), id);
  }

  /**
   * Saves what was just read from some sources. `full` means it's everything
   * they have, so saved posts that didn't come back were deleted there.
   */
  savePosts(sources: string[], found: { source: string; item: Item }[], now: number, { full = false } = {}) {
    const at = iso(now);
    const save = this.#db.prepare(`
      INSERT INTO posts (id, source_id, source_name, author_name, author_handle, title, text, lang, url, x_post_id, created_at, read_at, checked_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET
        author_name = excluded.author_name, author_handle = excluded.author_handle, title = excluded.title, text = excluded.text,
        lang = excluded.lang, url = excluded.url, created_at = excluded.created_at, checked_at = excluded.checked_at`);
    const forget = this.#db.prepare("DELETE FROM posts WHERE source_id = ? AND checked_at <> ?");
    const mark = this.#db.prepare("UPDATE sources SET checked_at = ?, full_at = iif(?, ?, full_at) WHERE id = ?");
    transaction(this.#db, () => {
      for (const { source, item } of found) {
        if (now - Date.parse(item.publishedAt) > KEEP) continue;
        save.run(
          item.id, source, item.source.name, item.author?.name ?? null, item.author?.handle ?? null, item.title, item.text,
          item.lang, item.url, item.postId, item.publishedAt, at, at,
        );
      }
      for (const id of sources) {
        if (full) forget.run(id, at);
        mark.run(at, Number(full), at, id);
      }
    });
  }

  /** The saved posts of a topic. Its posts are the ones from its current sources, so changes apply at once. */
  topicItems(topic: string, sources: string[], now: number): Item[] {
    this.prune(now);
    const ids = JSON.stringify(sources);
    return transaction(this.#db, () => {
      this.#db
        .prepare(`DELETE FROM topic_posts WHERE topic_id = ? AND post_id NOT IN
          (SELECT id FROM posts WHERE source_id IN (SELECT value FROM json_each(?)))`)
        .run(topic, ids);
      this.#db
        .prepare(`INSERT INTO topic_posts (topic_id, post_id, added_at)
          SELECT ?, id, ? FROM posts WHERE source_id IN (SELECT value FROM json_each(?)) ON CONFLICT DO NOTHING`)
        .run(topic, iso(now), ids);
      return this.#db
        .prepare(`SELECT p.*, s.kind FROM topic_posts t JOIN posts p ON p.id = t.post_id JOIN sources s ON s.id = p.source_id
          WHERE t.topic_id = ? ORDER BY p.created_at, p.id`)
        .all(topic)
        .map(toItem);
    });
  }

  /** Deletes what may no longer be kept: old posts, X posts not checked for a day, and those of removed accounts. */
  prune(now: number) {
    transaction(this.#db, () => {
      // Forgetting when they were read makes these accounts start over if they come back.
      this.#db.exec(`UPDATE sources SET checked_at = NULL, full_at = NULL WHERE kind = 'x' AND checked_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM topic_accounts a WHERE a.status = 'approved' AND 'x:' || lower(a.handle) = sources.id)`);
      this.#db
        .prepare(`DELETE FROM posts WHERE created_at < ? OR source_id IN
          (SELECT id FROM sources WHERE kind = 'x' AND (full_at IS NULL OR full_at <= ?))`)
        .run(iso(now - KEEP), iso(now - RECHECK));
    });
  }

  /** In thousandths of a dollar. */
  spent(month: string): number {
    return Number(this.#db.prepare("SELECT mills FROM spending WHERE month = ?").get(month)?.mills ?? 0);
  }

  spend(month: string, mills: number) {
    this.#db.prepare("INSERT INTO spending VALUES (?, ?) ON CONFLICT DO UPDATE SET mills = mills + excluded.mills").run(month, mills);
  }
}

function toItem(row: Record<string, any>): Item {
  return {
    id: row.id,
    source: { kind: row.kind, name: row.source_name },
    author: row.author_name ? { name: row.author_name, ...(row.author_handle && { handle: row.author_handle }) } : null,
    title: row.title,
    text: row.text,
    lang: row.lang,
    url: row.url,
    postId: row.x_post_id,
    publishedAt: row.created_at,
    sample: false,
  };
}
