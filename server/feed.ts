import { fetchRss } from "./sources/rss.ts";
import { readSamples } from "./sources/samples.ts";
import type { X } from "./sources/x.ts";
import { KEEP, xSource, type Store } from "./store.ts";
import type { Group, Item, NewsSource } from "./types.ts";

const CHECK_EVERY = 5 * 60_000;
const MAX_ITEMS = 60;

/**
 * What each group plays. New posts are saved in the database first, and
 * everyone is served from there, so more listeners don't mean more reads.
 */
export class Feed {
  readonly x: X | undefined;
  #store: Store;
  #reading = new Map<string, Promise<string | null>>();

  /** Without `x`, groups play only news and sample posts. */
  constructor(store: Store, x?: X) {
    this.#store = store;
    this.x = x;
  }

  /** Recent items of a group, oldest first, plus the sources that couldn't be read. */
  async items(group: Group, handles: string[]): Promise<{ items: Item[]; failed: string[] }> {
    const news = group.sources.filter((s) => s.type === "rss");
    const problems = await Promise.all([...news.map((s) => this.#readNews(s)), this.x?.refresh(handles)]);
    const ids = [...news.map((s) => s.url), ...(this.x ? handles.map(xSource) : [])];
    const items = this.#store.topicItems(group.id, ids, Date.now());
    if (!this.x) {
      // Invented posts stand in for X. They aren't saved.
      for (const source of group.sources) if (source.type === "samples") items.push(...(await readSamples(source)));
    }
    return { items: arrange(items), failed: problems.filter((p) => p != null) };
  }

  /** Saves what's new in a news feed. Returns its name if it couldn't be read. */
  #readNews(source: NewsSource): Promise<string | null> {
    const [saved] = this.#store.sources("news", [source.url]);
    if (saved!.checked_at && Date.now() - Date.parse(saved!.checked_at) < CHECK_EVERY) return Promise.resolve(null);
    const reading = this.#reading.get(source.url);
    if (reading) return reading;
    const read = fetchRss(source)
      .then((items) => {
        this.#store.savePosts([source.url], items.map((item) => ({ source: source.url, item })), Date.now());
        return null;
      })
      .catch((error) => {
        console.error(`Could not read ${source.name}:`, error?.message ?? error);
        return source.name;
      })
      .finally(() => this.#reading.delete(source.url));
    this.#reading.set(source.url, read);
    return read;
  }
}

/** Time order for now. A smarter ranking would replace this function. */
export function arrange(items: Item[], now = Date.now()): Item[] {
  const unique = new Map(items.map((item) => [item.id, item]));
  return [...unique.values()]
    .filter((item) => {
      const at = Date.parse(item.publishedAt);
      return at <= now && now - at <= KEEP;
    })
    .sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt))
    .slice(-MAX_ITEMS);
}
