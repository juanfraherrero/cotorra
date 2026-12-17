import { readFile } from "node:fs/promises";
import type { Item } from "../types.ts";

interface Sample {
  id: string;
  minutesAgo: number;
  lang: string;
  author: { name: string; handle: string };
  text: string;
}

const root = new URL("../../", import.meta.url);

/** Invented posts that stand in for X until the real connector exists. */
export async function readSamples(source: { file: string }): Promise<Item[]> {
  const samples: Sample[] = JSON.parse(await readFile(new URL(source.file, root), "utf8"));
  return samples.map((s) => ({
    id: `sample:${source.file}:${s.id}`,
    source: { kind: "x", name: "X" },
    author: s.author,
    title: null,
    text: s.text,
    lang: s.lang,
    url: null,
    postId: null,
    publishedAt: new Date(Date.now() - s.minutesAgo * 60_000).toISOString(),
    sample: true,
  }));
}
