import assert from "node:assert/strict";
import { test } from "node:test";
import { decide, isEcho } from "../public/commands.js";
import { actionUrl } from "../public/links.js";
import { Memory } from "../public/memory.js";
import { Player } from "../public/player.js";
import { script, sentences } from "../public/script.js";
import { arrange } from "../server/feed.ts";
import { parseFeed, readLimited } from "../server/sources/rss.ts";

const groups = [{ id: "ship-ba", name: "Ship BA", aliases: ["ship b a"] }, { id: "ai", name: "AI", aliases: [] }];
const post = (id, extra = {}) => ({
  id, source: { kind: "x", name: "X" }, author: { name: "Ada", handle: "ada_l" }, title: null, text: `Post ${id}.`,
  lang: "en", url: `https://x.com/ada_l/status/${id}`, postId: id, publishedAt: new Date().toISOString(), sample: false, ...extra,
});
const tick = () => new Promise((r) => setTimeout(r));

test("understands everyday ways of asking", () => {
  const cases = {
    "Next.": "next", "skip this one": "next", "Cotorra, stop!": "stop", "please continue": "continue", "Say that again": "repeat",
    "Who wrote this?": "who", "who’s that": "who", "like it": "like", "open the video": "open", "Save this post": "save",
    "what can I say": "help", "could you slow down please": "slower", "go back": "previous",
  };
  for (const [said, action] of Object.entries(cases)) assert.equal(decide(said, groups).action, action, said);
});

test("switches groups by name", () => {
  for (const said of ["Ship BA", "switch to ship b a", "open AI", "What's happening in AI?"]) assert.equal(decide(said, groups).action, "group", said);
});

test("switches to groups whose name looks like a command word", () => {
  const named = [{ id: "world-news", name: "World News", aliases: [] }, { id: "w", name: "The Open Radio", aliases: [] }];
  for (const said of ["World News", "play world news", "The Open Radio"]) assert.equal(decide(said, named).action, "group", said);
});

test("keeps dictated words as they were said", () => {
  assert.deepEqual(decide("Reply saying Great work, Ada!", groups), { action: "reply", text: "Great work, Ada", addressed: false });
  assert.equal(decide("quote it with Must read", groups).text, "Must read");
  assert.equal(decide("reply", groups).text, "");
});

test("ordinary talk is not a command", () => {
  for (const said of ["next week we launch", "I like this restaurant", "stop the war", "the next one is better"]) assert.equal(decide(said, groups).action, "unknown", said);
});

test("ignores its own voice, unless called by name", () => {
  assert.ok(isEcho("next", "What comes next, nobody knows."));
  assert.ok(!isEcho("next", "The context matters."));
  assert.ok(!isEcho("Cotorra, next", "What comes next, nobody knows."));
});

test("builds X's official links", () => {
  assert.equal(actionUrl("like", post("12")), "https://x.com/intent/like?tweet_id=12");
  assert.equal(actionUrl("reply", post("12"), "a & b"), "https://x.com/intent/tweet?in_reply_to=12&text=a%20%26%20b");
  assert.equal(actionUrl("like", post("12", { postId: null })), null);
});

test("reads posts word for word, credited to X, without links", () => {
  const lines = script(post("1", { text: "Version 2.5 is out! See https://t.co/abc", lang: "es" }));
  assert.match(lines[0].text, /^Ada, at ada l, on X, just now/);
  assert.deepEqual(lines.slice(1), [{ text: "Version 2.5 is out!", lang: "es" }, { text: "See", lang: "es" }]);
  assert.deepEqual(sentences("No final stop"), ["No final stop"]);
});

/** A voice that finishes a line only when told to. */
function fakeSpeech() {
  let finish = null;
  const said = [];
  return {
    said,
    speak: (text) => new Promise((resolve, reject) => { said.push(text); finish = { resolve, reject }; }),
    cancel() { finish?.resolve(); finish = null; },
    async end() { finish.resolve(); await tick(); },
    async fail() { finish.reject(new Error("no voice")); await tick(); },
  };
}

test("player: stop keeps the place, next and repeat move it", async () => {
  const speech = fakeSpeech();
  const heard = [];
  const player = new Player(speech, { onHeard: (i) => heard.push(i.id) });
  player.load([post("1"), post("2")]);
  player.play();
  await speech.end();
  assert.equal(speech.said.at(-1), "Post 1.");
  player.pause();
  await tick();
  assert.deepEqual([player.state, player.index, player.line], ["paused", 0, 1]);
  player.play();
  assert.equal(speech.said.at(-1), "Post 1.", "continues with the line it was on");
  player.next();
  assert.deepEqual([player.index, heard], [1, ["1"]]);
  await speech.end();
  await speech.end();
  assert.deepEqual([player.state, heard], ["done", ["1", "2"]]);
  player.repeat();
  assert.equal(player.current.id, "2");
});

test("player: an answer interrupts and then reading goes on", async () => {
  const speech = fakeSpeech();
  const player = new Player(speech);
  player.load([post("1")]);
  player.play();
  player.say("By Ada.", { resume: true });
  await tick();
  assert.equal(speech.said.at(-1), "By Ada.");
  await speech.end();
  assert.equal(player.state, "playing");
});

test("player: a broken voice stops, and nothing counts as heard", async () => {
  const speech = fakeSpeech();
  const heard = [];
  const errors = [];
  const player = new Player(speech, { onHeard: (i) => heard.push(i), onError: (e) => errors.push(e.message) });
  player.load([post("1"), post("2")]);
  player.play();
  await speech.fail();
  assert.deepEqual([player.state, heard, errors], ["paused", [], ["no voice"]]);
});

test("memory: first visit covers 24 hours, then only what's new", () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const now = Date.now();
  const at = (hours) => new Date(now - hours * 3_600_000).toISOString();
  const items = [post("old", { publishedAt: at(30) }), post("a", { publishedAt: at(5) }), post("b", { publishedAt: at(1) })];
  const first = new Memory(storage, "ai", now);
  assert.deepEqual(first.pending(items).map((i) => i.id), ["a", "b"]);
  first.add(items[1]);
  assert.deepEqual(new Memory(storage, "ai", now + 1000).pending(items).map((i) => i.id), ["b"]);
});

test("memory: two tabs don't erase each other, and blocked storage still works", () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const [one, two] = [new Memory(storage, "ai"), new Memory(storage, "ai")];
  one.add(post("a"));
  two.add(post("b"));
  one.add(post("c"));
  assert.deepEqual([...new Memory(storage, "ai").heard].sort(), ["a", "b", "c"]);

  const denied = () => { throw new Error("denied"); };
  const blocked = new Memory({ getItem: denied, setItem: denied }, "ai");
  blocked.add(post("a"));
  assert.deepEqual(blocked.pending([post("a"), post("b")]).map((i) => i.id), ["b"]);
});

const source = { name: "Feed", lang: "en" };

test("reads RSS and Atom, and drops what isn't safe to link", () => {
  const rss = parseFeed(
    `<rss><channel><item><title><![CDATA[Bits &amp; <b>pieces</b>]]></title><link>https://a.test/1?x=1&amp;y=2</link>
     <pubDate>Tue, 15 Dec 2026 10:00:00 +0000</pubDate><description>&lt;p&gt;It&amp;#8217;s &lt;i&gt;here&lt;/i&gt; [&amp;#8230;]&lt;/p&gt;</description></item>
     <item><title>Bad</title><link>javascript:alert(1)</link><pubDate>Tue, 15 Dec 2026 10:00:00 +0000</pubDate></item></channel></rss>`, source);
  assert.equal(rss.length, 1);
  assert.deepEqual([rss[0].title, rss[0].url, rss[0].text], ["Bits & pieces", "https://a.test/1?x=1&y=2", "It’s here…"]);
  const atom = parseFeed(
    `<feed><entry><title>Hi</title><author><name>Bo</name></author><link rel="self" href="https://a.test/self"/>
     <link rel="alternate" href="https://a.test/2"/><published>2026-12-15T10:00:00Z</published></entry></feed>`, source);
  assert.deepEqual([atom[0].url, atom[0].author.name], ["https://a.test/2", "Bo"]);
  assert.throws(() => parseFeed("<html></html>", source));
});

test("Atom: relative links and XHTML text", () => {
  const entry = (attrs, href) => `<entry ${attrs}><title type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">News <b>at</b> noon &amp; later</div></title>
    <summary type="xhtml"><div>One <i>two</i> three.</div></summary><link href="${href}"/><updated>2026-12-15T10:00:00Z</updated></entry>`;
  const read = (feed) => parseFeed(feed, source, "https://news.example/feed.xml").map((i) => i.url);
  const [item] = parseFeed(`<feed>${entry("", "/stories/42")}</feed>`, source, "https://news.example/feed.xml");
  assert.deepEqual([item.title, item.text, item.url], ["News at noon & later", "One two three.", "https://news.example/stories/42"]);
  assert.deepEqual(read(`<feed xml:base="https://b.example/x/">${entry("", "1")}${entry('xml:base="y/"', "2")}</feed>`), ["https://b.example/x/1", "https://b.example/x/y/2"]);
  assert.deepEqual(read(`<feed>${entry("", "")}${entry("", "javascript:alert(1)")}</feed>`), []);
});

test("RSS: relative links use the channel's base", () => {
  const item = "<item><title>A</title><link>release</link><pubDate>Tue, 15 Dec 2026 10:00:00 +0000</pubDate></item>";
  const [found] = parseFeed(`<rss><channel xml:base="https://a.test/articles/">${item}</channel></rss>`, source, "https://a.test/feeds/news.xml");
  assert.equal(found.url, "https://a.test/articles/release");
});

test("gives up on feeds that are too big", async () => {
  assert.equal(await readLimited(new Response("añb"), 4), "añb");
  await assert.rejects(readLimited(new Response("12345"), 4), /too big/);
});

test("arranges items in time order, without repeats, old or future ones", () => {
  const now = Date.now();
  const at = (id, hours) => post(id, { publishedAt: new Date(now - hours * 3_600_000).toISOString() });
  assert.deepEqual(arrange([at("b", 1), at("a", 5), at("b", 1), at("old", 100), at("future", -5)], now).map((i) => i.id), ["a", "b"]);
});
