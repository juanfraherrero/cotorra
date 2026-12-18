import type { DatabaseSync } from "node:sqlite";
import type { Group } from "./types.ts";

export type Status = "pending" | "approved" | "rejected";

/** An X account that someone asked to hear in a group. */
export interface AccountRequest {
  group: string;
  handle: string;
  status: Status;
  requestedAt: string;
  decidedAt: string | null;
}

const MAX_PENDING = 200;
/** First part of x.com addresses that aren't accounts. */
const NOT_ACCOUNTS = new Set(["home", "explore", "search", "i", "intent", "settings", "messages", "notifications", "hashtag", "share", "login", "compose"]);

/** Accepts "@name", "name" or a link to a profile or post. Null if it isn't an account. */
export function parseHandle(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const link = input.trim().match(/^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/@?(\w{1,15})(?:[/?#].*)?$/i);
  if (link) return NOT_ACCOUNTS.has(link[1]!.toLowerCase()) ? null : link[1]!;
  return input.trim().match(/^@?(\w{1,15})$/)?.[1] ?? null;
}

/** Which X accounts each group has, and which ones are waiting. */
export class Accounts {
  #db: DatabaseSync;

  constructor(db: DatabaseSync, groups: Group[]) {
    this.#db = db;
    const topic = db.prepare("INSERT INTO topics VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name");
    // Accounts in groups.json start approved. They can still be removed later.
    const account = db.prepare("INSERT INTO topic_accounts VALUES (?, ?, 'approved', ?, ?) ON CONFLICT DO NOTHING");
    for (const { id, name, accounts = [] } of groups) {
      topic.run(id, name);
      for (const handle of accounts) account.run(id, handle, now(), now());
    }
  }

  approved(group: string): string[] {
    return this.#db
      .prepare("SELECT handle FROM topic_accounts WHERE topic_id = ? AND status = 'approved' ORDER BY decided_at, rowid")
      .all(group)
      .map((row) => String(row.handle));
  }

  list(): AccountRequest[] {
    return this.#db
      .prepare(`SELECT topic_id AS "group", handle, status, requested_at AS requestedAt, decided_at AS decidedAt
        FROM topic_accounts ORDER BY requested_at, rowid`)
      .all() as unknown as AccountRequest[];
  }

  /** Asking twice changes nothing. Returns "full" when too many are waiting. */
  request(group: string, handle: string): Status | "full" {
    const known = this.#db.prepare("SELECT status FROM topic_accounts WHERE topic_id = ? AND handle = ?").get(group, handle);
    if (known) return known.status as Status;
    const waiting = this.#db.prepare("SELECT count(*) AS n FROM topic_accounts WHERE topic_id = ? AND status = 'pending'").get(group);
    if (Number(waiting!.n) >= MAX_PENDING) return "full";
    this.#db.prepare("INSERT INTO topic_accounts VALUES (?, ?, 'pending', ?, NULL)").run(group, handle, now());
    return "pending";
  }

  /** False if nobody asked for that account. */
  decide(group: string, handle: string, status: Exclude<Status, "pending">): boolean {
    const { changes } = this.#db
      .prepare("UPDATE topic_accounts SET status = ?, decided_at = ? WHERE topic_id = ? AND handle = ?")
      .run(status, now(), group, handle);
    return changes > 0;
  }
}

const now = () => new Date().toISOString();
