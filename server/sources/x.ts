import { readJsonFile, writeJsonFile } from "../json-file.ts";
import type { Item } from "../types.ts";

// X charges for every post and user it returns. https://docs.x.com/x-api/getting-started/pricing
const POST_COST = 0.005;
const USER_COST = 0.01;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const CHECK_EVERY = 5 * MINUTE;
const KEEP = 3 * DAY;
const USER_KEEP = 30 * DAY;
/** New reads overlap the last one a little, because X's search can lag behind. */
const OVERLAP = 2 * MINUTE;
const MAX_QUERY = 512;
const FILTERS = " -is:retweet -is:reply";

interface User {
  id: string;
  name: string;
  username: string;
  readAt: number;
}

interface SavedGroup {
  accounts: string;
  /** When every post was last read again, which drops the ones deleted on X. */
  fullAt: number;
  checkedAt: number;
  items: Item[];
}

interface Saved {
  month: string;
  spent: number;
  users: Record<string, User>;
  groups: Record<string, SavedGroup>;
}

export interface XPosts {
  items: Item[];
  /** Why the latest posts couldn't be read, if they couldn't. */
  problem: string | null;
}

/** Reads posts from X, shared by all listeners and never above a monthly budget in dollars. */
export class X {
  #token: string;
  #file: string;
  #budget: number;
  #fetch: typeof fetch;
  #now: () => number;
  #saved: Saved;
  #queue: Promise<unknown> = Promise.resolve();
  #failures = new Map<string, { at: number; accounts: string; problem: string }>();

  constructor(options: { token: string; file: string; budget: number; fetch?: typeof fetch; now?: () => number }) {
    this.#token = options.token;
    this.#file = options.file;
    this.#budget = options.budget;
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? Date.now;
    this.#saved = readJsonFile<Saved>(this.#file) ?? { month: this.#month(), spent: 0, users: {}, groups: {} };
  }

  /** Our own count. X's console has the exact one, which can be lower. */
  get spending(): { spent: number; budget: number } {
    return { spent: this.#saved.month === this.#month() ? this.#saved.spent : 0, budget: this.#budget };
  }

  /** One call at a time, so listeners arriving together can't pay twice or pass the budget. */
  posts(group: string, handles: string[]): Promise<XPosts> {
    const result = this.#queue.then(() => this.#posts(group, handles));
    this.#queue = result.catch(() => {});
    return result;
  }

  async #posts(group: string, handles: string[]): Promise<XPosts> {
    const names = handles.map((h) => h.toLowerCase()).sort();
    const accounts = names.join(",");
    const now = this.#now();
    const saved = this.#saved.groups[group];
    if (!names.length) {
      if (saved) {
        delete this.#saved.groups[group];
        this.#save();
      }
      return { items: [], problem: null };
    }
    const same = saved?.accounts === accounts;
    if (same && now - saved.checkedAt < CHECK_EVERY) return { items: saved.items, problem: null };

    const failure = this.#failures.get(group);
    if (failure?.accounts === accounts && now - failure.at < CHECK_EVERY) return { items: this.#stillGood(group, names), problem: failure.problem };
    this.#failures.delete(group);

    try {
      const full = !same || now - saved.fullAt >= DAY;
      if (full) await this.#readUsers(names);
      const since = full ? now - KEEP : saved.checkedAt - OVERLAP;
      const found = await this.#search(names, since);
      const items = new Map([...(full ? [] : saved.items), ...found].map((item) => [item.id, item]));
      this.#saved.groups[group] = {
        accounts,
        fullAt: full ? now : saved.fullAt,
        checkedAt: now,
        items: [...items.values()].filter((item) => now - Date.parse(item.publishedAt) <= KEEP),
      };
      this.#save();
      return { items: this.#saved.groups[group].items, problem: null };
    } catch (error) {
      const problem = error instanceof BudgetSpent ? "X (monthly limit reached)" : "X";
      console.error(`${group}: could not read X:`, error instanceof Error ? error.message : error);
      this.#failures.set(group, { at: now, accounts, problem });
      return { items: this.#stillGood(group, names), problem };
    }
  }

  /** Saved posts that can be used while X can't be read: recently checked, and from current accounts. */
  #stillGood(group: string, names: string[]): Item[] {
    const saved = this.#saved.groups[group];
    if (!saved || this.#now() - saved.fullAt >= DAY) return [];
    return saved.items.filter((item) => names.includes(item.author!.handle!.toLowerCase()));
  }

  async #readUsers(names: string[]) {
    const missing = names.filter((n) => !(this.#now() - (this.#saved.users[n]?.readAt ?? 0) < USER_KEEP));
    for (let i = 0; i < missing.length; i += 100) {
      const batch = missing.slice(i, i + 100);
      this.#need(batch.length * USER_COST);
      const { data = [] } = await this.#get("users/by", { usernames: batch.join(",") });
      this.#spend(data.length * USER_COST);
      for (const { id, name, username } of data) this.#saved.users[username.toLowerCase()] = { id, name, username, readAt: this.#now() };
      this.#save();
      const unknown = batch.filter((n) => !this.#saved.users[n]);
      if (unknown.length) console.error(`Not found on X: ${unknown.join(", ")}`);
    }
  }

  async #search(names: string[], since: number): Promise<Item[]> {
    const users = names.flatMap((n) => this.#saved.users[n] ?? []);
    const byId = new Map(users.map((u) => [u.id, u]));
    const items: Item[] = [];
    for (const query of queries(users.map((u) => u.username))) {
      this.#need(10 * POST_COST); // X's smallest page.
      const { data = [] } = await this.#get("tweets/search/recent", {
        query,
        start_time: new Date(since).toISOString(),
        max_results: String(Math.min(100, Math.floor(this.#left() / POST_COST + 1e-6))),
        "post.fields": "created_at,lang,author_id,note_post",
      });
      this.#spend(data.length * POST_COST);
      for (const post of data) {
        const author = byId.get(post.author_id);
        if (author) items.push(toItem(post, author));
      }
    }
    return items;
  }

  async #get(path: string, params: Record<string, string>): Promise<any> {
    const res = await this.#fetch(`https://api.x.com/2/${path}?${new URLSearchParams(params)}`, {
      headers: { authorization: `Bearer ${this.#token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}${HINTS[res.status] ?? ""}`);
    return res.json();
  }

  #month() {
    return new Date(this.#now()).toISOString().slice(0, 7);
  }

  #left() {
    const { spent, budget } = this.spending;
    return budget - spent;
  }

  #need(cost: number) {
    if (this.#left() + 1e-9 < cost) throw new BudgetSpent("this month's budget is spent");
  }

  /** Saved at once, so a crash can't forget what was already paid. */
  #spend(cost: number) {
    this.#saved.spent = this.spending.spent + cost;
    this.#saved.month = this.#month();
    this.#save();
  }

  #save() {
    writeJsonFile(this.#file, this.#saved);
  }
}

class BudgetSpent extends Error {}

const HINTS: Record<number, string> = {
  401: " (check X_BEARER_TOKEN)",
  402: " (no credits left, or X's own spending limit was reached)",
  429: " (too many requests)",
};

/** As few searches as possible, each within the length X accepts. */
export function queries(usernames: string[]): string[] {
  const result: string[] = [];
  let names = "";
  for (const name of usernames) {
    const longer = names ? `${names} OR from:${name}` : `from:${name}`;
    if (longer.length + FILTERS.length + 2 <= MAX_QUERY) names = longer;
    else {
      result.push(`(${names})${FILTERS}`);
      names = `from:${name}`;
    }
  }
  return names ? [...result, `(${names})${FILTERS}`] : result;
}

function toItem(post: any, author: User): Item {
  return {
    id: `x:${post.id}`,
    source: { kind: "x", name: "X" },
    author: { name: author.name, handle: author.username },
    title: null,
    // Long posts come cut in "text" and complete in "note_post".
    text: unescape(post.note_post?.text ?? post.text),
    // X uses codes such as "und" or "art" when there's no clear language.
    lang: /^[a-z]{2}$/.test(post.lang ?? "") ? post.lang : "en",
    url: `https://x.com/${author.username}/status/${post.id}`,
    postId: post.id,
    publishedAt: new Date(post.created_at).toISOString(),
    sample: false,
  };
}

/** X sends these three characters escaped. */
function unescape(text: string): string {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}
