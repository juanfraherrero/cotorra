import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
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

/** Keeps requests in one JSON file. Only one server may use the file at a time. */
export class Accounts {
  #file: string;
  #all: AccountRequest[];

  constructor(file: string, groups: Group[]) {
    this.#file = file;
    this.#all = read(file);
    // Accounts in groups.json start approved. They can still be removed later.
    for (const { id, accounts = [] } of groups) {
      for (const handle of accounts) {
        if (!this.#find(id, handle)) this.#all.push({ group: id, handle, status: "approved", requestedAt: now(), decidedAt: now() });
      }
    }
  }

  approved(group: string): string[] {
    return this.#all.filter((a) => a.group === group && a.status === "approved").map((a) => a.handle);
  }

  list(): AccountRequest[] {
    return this.#all;
  }

  /** Asking twice changes nothing. Returns "full" when too many are waiting. */
  request(group: string, handle: string): Status | "full" {
    const known = this.#find(group, handle);
    if (known) return known.status;
    if (this.#all.filter((a) => a.group === group && a.status === "pending").length >= MAX_PENDING) return "full";
    this.#save([...this.#all, { group, handle, status: "pending", requestedAt: now(), decidedAt: null }]);
    return "pending";
  }

  /** False if nobody asked for that account. */
  decide(group: string, handle: string, status: Exclude<Status, "pending">): boolean {
    const known = this.#find(group, handle);
    if (!known) return false;
    this.#save(this.#all.map((a) => (a === known ? { ...a, status, decidedAt: now() } : a)));
    return true;
  }

  #find(group: string, handle: string) {
    return this.#all.find((a) => a.group === group && a.handle.toLowerCase() === handle.toLowerCase());
  }

  /** Writes a new file and swaps it in, so a crash can't leave half a file. */
  #save(all: AccountRequest[]) {
    mkdirSync(dirname(this.#file), { recursive: true });
    writeFileSync(`${this.#file}.tmp`, JSON.stringify(all, null, 2));
    renameSync(`${this.#file}.tmp`, this.#file);
    this.#all = all;
  }
}

const now = () => new Date().toISOString();

function read(file: string): AccountRequest[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  // A damaged file stops the server here, instead of being overwritten.
  return JSON.parse(text);
}
