import { XMLParser } from "fast-xml-parser";
import type { Item } from "../types.ts";

const MAX_TEXT = 420;

// Entities are decoded by decode() below, so a hostile feed can't define its own.
const parser = new XMLParser({
  ignoreAttributes: false,
  processEntities: false,
  parseTagValue: false,
  isArray: (name) => name === "item" || name === "entry" || name === "link",
});

export async function fetchRss(source: { name: string; url: string; lang: string }): Promise<Item[]> {
  const res = await fetch(source.url, {
    headers: { "user-agent": "Mozilla/5.0 (compatible; RSS reader)" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return parseFeed(await res.text(), source);
}

/** Parses RSS 2.0 and Atom. */
export function parseFeed(xml: string, source: { name: string; lang: string }): Item[] {
  const doc = parser.parse(xml);
  const entries: any[] = doc.rss?.channel?.item ?? doc.feed?.entry;
  if (!entries) {
    if (doc.rss?.channel || doc.feed) return [];
    throw new Error("not an RSS or Atom feed");
  }
  return entries.flatMap((entry) => {
    const title = clean(text(entry.title));
    const url = link(entry);
    const published = new Date(text(entry.pubDate) || text(entry.published) || text(entry.updated));
    if (!title || !url || Number.isNaN(published.getTime())) return [];
    const author = clean(text(entry["dc:creator"]) || text(entry.author?.name ?? entry.author));
    return [
      {
        id: `news:${url}`,
        source: { kind: "news" as const, name: source.name },
        author: author ? { name: author } : null,
        title,
        text: shorten(clean(text(entry.description) || text(entry.summary))),
        lang: source.lang,
        url,
        postId: null,
        publishedAt: published.toISOString(),
        sample: false,
      },
    ];
  });
}

function text(node: any): string {
  if (Array.isArray(node)) return text(node[0]);
  if (node && typeof node === "object") return text(node["#text"]);
  return node == null ? "" : String(node);
}

function link(entry: any): string | null {
  const links: any[] = entry.link ?? [];
  const alternate = links.find((l) => l?.["@_href"] && (l["@_rel"] ?? "alternate") === "alternate");
  const raw = decode(alternate?.["@_href"] ?? text(links)).trim();
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…",
  mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
};

function decode(s: string): string {
  return s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (all, hex, dec, name) => {
    if (name) return NAMED[name.toLowerCase()] ?? all;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

/** Plain text: feeds often carry HTML, sometimes escaped once more. */
function clean(s: string): string {
  return decode(decode(s).replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

/** Keeps whole sentences, so the announcer never stops mid-phrase. */
function shorten(s: string): string {
  const body = s.replace(/\s*\[(?:…|\.\.\.)\]$/, "…");
  if (body.length <= MAX_TEXT) return body;
  const cut = body.slice(0, MAX_TEXT);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
  return end > 80 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(" "))}…`;
}
