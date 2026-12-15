// What the announcer says. Posts are read word for word; only links are left out.

export function ago(iso, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  const unit = (n, name) => `${n} ${name}${n === 1 ? "" : "s"} ago`;
  if (minutes < 1) return "just now";
  if (minutes < 60) return unit(minutes, "minute");
  if (minutes < 24 * 60) return unit(Math.round(minutes / 60), "hour");
  return unit(Math.round(minutes / 1440), "day");
}

/** X asks for posts and usernames to be attributed to X when read aloud. */
export function credit(item) {
  if (item.source.kind === "x") return `${item.author.name}, at ${item.author.handle.replace(/_/g, " ")}, on X`;
  return item.source.name;
}

/** Splits into sentences: long texts get cut off by some browser voices. */
export function sentences(text) {
  const spoken = text.replace(/https?:\/\/\S+/g, "").trim();
  return spoken.split(/(?<=[.!?…]["'”’)]*)\s+/).filter(Boolean);
}

/** @returns {{text: string, lang: string}[]} */
export function script(item, now) {
  const say = (text, lang) => ({ text, lang });
  return [
    say(`${credit(item)}, ${ago(item.publishedAt, now)}.`, "en"),
    ...(item.title ? [say(item.title, item.lang)] : []),
    ...sentences(item.text).map((s) => say(s, item.lang)),
  ];
}
