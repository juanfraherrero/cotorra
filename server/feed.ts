import { fetchRss } from "./sources/rss.ts";
import { readSamples } from "./sources/samples.ts";
import type { Group, Item, SourceConfig } from "./types.ts";

const CACHE_MS = 5 * 60_000;
const MAX_AGE_MS = 3 * 24 * 60 * 60_000;
const MAX_ITEMS = 60;

// Adding a source means adding a line here and its type in types.ts.
function read(source: SourceConfig): Promise<Item[]> {
  switch (source.type) {
    case "rss":
      return fetchRss(source);
    case "samples":
      return readSamples(source);
  }
}

const cache = new Map<SourceConfig, { at: number; items: Promise<Item[]> }>();

// Every listener shares the same read, so more listeners don't mean more requests.
function readCached(source: SourceConfig): Promise<Item[]> {
  const hit = cache.get(source);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.items;
  const items = read(source);
  cache.set(source, { at: Date.now(), items });
  items.catch(() => cache.delete(source));
  return items;
}

/** Recent items of a group, oldest first, plus the sources that couldn't be read. */
export async function groupItems(group: Group): Promise<{ items: Item[]; failed: string[] }> {
  const results = await Promise.allSettled(group.sources.map(readCached));
  const failed: string[] = [];
  const found = results.flatMap((result, i) => {
    if (result.status === "fulfilled") return result.value;
    const name = group.sources[i]!.name;
    console.error(`${group.id}: could not read ${name}:`, result.reason?.message ?? result.reason);
    failed.push(name);
    return [];
  });
  return { items: arrange(found), failed };
}

/** Time order for now. A smarter ranking would replace this function. */
export function arrange(items: Item[], now = Date.now()): Item[] {
  const unique = new Map(items.map((item) => [item.id, item]));
  return [...unique.values()]
    .filter((item) => {
      const at = Date.parse(item.publishedAt);
      return at <= now && now - at <= MAX_AGE_MS;
    })
    .sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt))
    .slice(-MAX_ITEMS);
}
