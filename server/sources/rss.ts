import { XMLParser } from "fast-xml-parser";
import type { Item } from "../types.ts";

const MAX_TEXT = 420;
const MAX_BYTES = 10 * 1024 * 1024;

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
  return parseFeed(await readLimited(res), source, res.url || source.url);
}

/** Reads the body, giving up if it's too big to be a feed. */
export async function readLimited(res: Response, max = MAX_BYTES): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > max) throw new Error("feed is too big");
    chunks.push(chunk);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** Parses RSS 2.0 and Atom. Relative links are resolved against `feedUrl`. */
export function parseFeed(xml: string, source: { name: string; lang: string }, feedUrl?: string): Item[] {
  const doc = parser.parse(escapeXhtml(xml));
  const root = doc.feed ?? doc.rss;
  const base = resolve(root?.channel?.["@_xml:base"], resolve(root?.["@_xml:base"], feedUrl));
  const entries: any[] = doc.rss?.channel?.item ?? doc.feed?.entry;
  if (!entries) {
    if (doc.rss?.channel || doc.feed) return [];
    throw new Error("not an RSS or Atom feed");
  }
  return entries.flatMap((entry) => {
    const title = clean(text(entry.title));
    const url = link(entry, base);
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

/** Turns Atom's inline XHTML into escaped HTML, which clean() already handles. */
function escapeXhtml(xml: string): string {
  return xml.replace(
    /(<(title|summary)\b[^>]*\btype\s*=\s*["']xhtml["'][^>]*>)([\s\S]*?)(<\/\2\s*>)/g,
    (_, open, _tag, body, close) => open + body.replace(/&/g, "&amp;").replace(/</g, "&lt;") + close,
  );
}

function text(node: any): string {
  if (Array.isArray(node)) return text(node[0]);
  if (node && typeof node === "object") return text(node["#text"]);
  return node == null ? "" : String(node);
}

/** `href` as a full address, or `base` when there's no usable `href`. */
function resolve(href: string | undefined, base: string | undefined): string | undefined {
  return (href && URL.parse(decode(href).trim(), base)?.href) || base;
}

function link(entry: any, feedBase?: string): string | null {
  const links: any[] = entry.link ?? [];
  const alternate = links.find((l) => l?.["@_href"] && (l["@_rel"] ?? "alternate") === "alternate");
  const raw = decode(alternate?.["@_href"] ?? text(links)).trim();
  if (!raw) return null;
  const url = URL.parse(raw, resolve(alternate?.["@_xml:base"], resolve(entry["@_xml:base"], feedBase)));
  return url?.protocol === "https:" || url?.protocol === "http:" ? url.href : null;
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
