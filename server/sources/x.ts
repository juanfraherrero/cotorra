import { KEEP, RECHECK, xSource, type Source, type Store } from "../store.ts";
import type { Item } from "../types.ts";

// X charges for every post and user it returns. https://docs.x.com/x-api/getting-started/pricing
// In thousandths of a dollar, so the sums are exact.
const POST_COST = 5;
const USER_COST = 10;

const MINUTE = 60_000;
const CHECK_EVERY = 5 * MINUTE;
const PROFILE_KEEP = 30 * 24 * 60 * MINUTE;
/** New reads overlap the last one a little, because X's search can lag behind. */
const OVERLAP = 2 * MINUTE;
const MAX_QUERY = 512;

/** Saves posts from X in the store, never above a monthly budget in dollars. */
export class X {
  #token: string;
  #store: Store;
  #budget: number;
  #fetch: typeof fetch;
  #now: () => number;
  #queue: Promise<unknown> = Promise.resolve();
  #failures = new Map<string, { at: number; problem: string }>();

  constructor(options: { token: string; store: Store; budget: number; fetch?: typeof fetch; now?: () => number }) {
    this.#token = options.token;
    this.#store = options.store;
    this.#budget = options.budget;
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? Date.now;
  }

  /** In dollars, by our own count. X's console has the exact one, which can be lower. */
  get spending(): { spent: number; budget: number } {
    return { spent: this.#store.spent(this.#month()) / 1000, budget: this.#budget };
  }

  /**
   * Saves what's new from these accounts. Returns why it couldn't, or null.
   * One call at a time, so listeners arriving together can't pay twice or pass the budget.
   */
  refresh(handles: string[]): Promise<string | null> {
    const result = this.#queue.then(() => this.#refresh(handles));
    this.#queue = result.catch(() => {});
    return result;
  }

  async #refresh(handles: string[]): Promise<string | null> {
    const now = this.#now();
    const ago = (date: string | null) => (date ? now - Date.parse(date) : Infinity);
    const outdated = this.#store.sources("x", handles.map(xSource)).filter((s) => ago(s.checked_at) >= CHECK_EVERY);
    // After a failure, wait before trying the same accounts again.
    const resting = outdated.flatMap((s) => {
      const failure = this.#failures.get(s.id);
      return failure && now - failure.at < CHECK_EVERY ? [{ id: s.id, problem: failure.problem }] : [];
    });
    const due = outdated.filter((s) => !resting.some((r) => r.id === s.id));
    try {
      const isFull = (s: Source) => ago(s.full_at) >= RECHECK;
      await this.#readProfiles(due.filter((s) => isFull(s) && ago(s.profile_at) >= PROFILE_KEEP));
      // Accounts last read at the same time are asked for together, so none is read twice.
      const rounds = Map.groupBy(due, (s) => (isFull(s) ? "full" : s.checked_at!));
      for (const [last, sources] of rounds) {
        const full = last === "full";
        await this.#readPosts(sources.map((s) => s.id), full ? now - KEEP : Date.parse(last) - OVERLAP, full);
      }
      for (const { id } of due) this.#failures.delete(id);
      return resting[0]?.problem ?? null;
    } catch (error) {
      const problem = error instanceof BudgetSpent ? "X (monthly limit reached)" : "X";
      console.error("Could not read X:", error instanceof Error ? error.message : error);
      for (const { id } of due) this.#failures.set(id, { at: now, problem });
      return problem;
    }
  }

  async #readProfiles(sources: Source[]) {
    const names = sources.map((s) => s.id.slice("x:".length));
    for (let i = 0; i < names.length; i += 100) {
      const batch = names.slice(i, i + 100);
      this.#need(batch.length * USER_COST);
      const { data = [] } = await this.#get("users/by", { usernames: batch.join(",") });
      this.#store.spend(this.#month(), data.length * USER_COST);
      for (const user of data) this.#store.saveProfile(xSource(user.username), user, this.#now());
      const found = new Set(data.map((u: any) => u.username.toLowerCase()));
      const unknown = batch.filter((n) => !found.has(n));
      if (unknown.length) console.error(`Not found on X: ${unknown.join(", ")}`);
    }
  }

  async #readPosts(ids: string[], since: number, full: boolean) {
    const now = this.#now();
    const sources = this.#store.sources("x", ids);
    const known = new Map(sources.flatMap((s) => (s.x_handle ? [[s.x_handle, s]] : [])));
    for (const handles of batches([...known.keys()])) {
      const authors = new Map(handles.map((h) => [known.get(h)!.x_id, known.get(h)!]));
      this.#need(10 * POST_COST); // X's smallest page.
      const { data = [] } = await this.#get("tweets/search/recent", {
        query: searchFor(handles),
        start_time: new Date(since).toISOString(),
        max_results: String(Math.min(100, Math.floor(this.#left() / POST_COST))),
        "post.fields": "created_at,lang,author_id,note_post",
      });
      this.#store.spend(this.#month(), data.length * POST_COST);
      const found = data.flatMap((post: any) => {
        const author = authors.get(post.author_id);
        return author ? [{ source: author.id, item: toItem(post, author) }] : [];
      });
      this.#store.savePosts([...authors.values()].map((s) => s.id), found, now, { full });
    }
    // Accounts that don't exist are looked for again tomorrow.
    this.#store.savePosts(sources.filter((s) => !s.x_handle).map((s) => s.id), [], now, { full });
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
    return this.#budget * 1000 - this.#store.spent(this.#month());
  }

  #need(cost: number) {
    if (this.#left() < cost) throw new BudgetSpent("this month's budget is spent");
  }
}

class BudgetSpent extends Error {}

const HINTS: Record<number, string> = {
  401: " (check X_BEARER_TOKEN)",
  402: " (no credits left, or X's own spending limit was reached)",
  429: " (too many requests)",
};

/** Splits accounts into as few searches as possible, each within the length X accepts. */
export function batches(handles: string[]): string[][] {
  const result: string[][] = [];
  for (const handle of handles) {
    const last = result.at(-1);
    if (last && searchFor([...last, handle]).length <= MAX_QUERY) last.push(handle);
    else result.push([handle]);
  }
  return result;
}

export const searchFor = (handles: string[]) => `(${handles.map((h) => `from:${h}`).join(" OR ")}) -is:retweet -is:reply`;

function toItem(post: any, author: Source): Item {
  return {
    id: `x:${post.id}`,
    source: { kind: "x", name: "X" },
    author: { name: author.x_name!, handle: author.x_handle! },
    title: null,
    // Long posts come cut in "text" and complete in "note_post".
    text: unescape(post.note_post?.text ?? post.text),
    // X uses codes such as "und" or "art" when there's no clear language.
    lang: /^[a-z]{2}$/.test(post.lang ?? "") ? post.lang : "en",
    url: `https://x.com/${author.x_handle}/status/${post.id}`,
    postId: post.id,
    publishedAt: new Date(post.created_at).toISOString(),
    sample: false,
  };
}

/** X sends these three characters escaped. */
function unescape(text: string): string {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}
