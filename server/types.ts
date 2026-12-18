/** One piece of content, in the same shape whatever source it comes from. */
export interface Item {
  id: string;
  source: { kind: "x" | "news"; name: string };
  author: { name: string; handle?: string } | null;
  /** Headline, for news. Posts don't have one. */
  title: string | null;
  /** Read exactly as written: X doesn't allow editing posts. */
  text: string;
  lang: string;
  /** Link to the original. Null only for sample posts, which don't exist anywhere. */
  url: string | null;
  /** X post id, used to build the official like/reply links. */
  postId: string | null;
  publishedAt: string;
  sample: boolean;
}

export type NewsSource = { type: "rss"; name: string; url: string; lang: string };

export type SourceConfig =
  | NewsSource
  | { type: "samples"; name: string; file: string };

export interface Group {
  id: string;
  name: string;
  aliases: string[];
  sources: SourceConfig[];
  /** X accounts that are in the group from the start, without "@". */
  accounts?: string[];
}
