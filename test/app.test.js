import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decide, isEcho } from "../public/commands.js";
import { actionUrl } from "../public/links.js";
import { Memory } from "../public/memory.js";
import { Player } from "../public/player.js";
import { script, sentences } from "../public/script.js";
import { Accounts, parseHandle } from "../server/accounts.ts";
import { createApp } from "../server/app.ts";
import { openDb } from "../server/db.ts";
import { arrange, Feed } from "../server/feed.ts";
import { parseFeed, readLimited } from "../server/sources/rss.ts";
import { Store } from "../server/store.ts";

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
  const items = [post("old", { publishedAt: at(30) }), ...["c", "d", "e"].map((id) => post(id, { publishedAt: at(6) })), post("a", { publishedAt: at(5) }), post("b", { publishedAt: at(1) })];
  const first = new Memory(storage, "ai", now);
  assert.deepEqual(first.pending(items).map((i) => i.id), ["c", "d", "e", "a", "b"]);
  for (const item of items.slice(1, 5)) first.add(item);
  assert.deepEqual(new Memory(storage, "ai", now + 1000).pending(items).map((i) => i.id), ["b"]);
});

test("memory: a quiet group still starts with something", () => {
  const items = [post("a", { publishedAt: new Date(Date.now() - 60 * 3_600_000).toISOString() })];
  const storage = { getItem: () => null, setItem() {} };
  const memory = new Memory(storage, "quiet");
  assert.deepEqual([memory.pending([]).length, memory.pending(items).length, memory.pending(items).length], [0, 1, 1]);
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

test("suggesting an account needs an @ or the word account", () => {
  assert.deepEqual(decide("Cotorra, add @Ada_L to Ship BA.", groups), { action: "suggest", text: "Ada_L", group: "ship-ba", addressed: true });
  assert.equal(decide("suggest an account", groups).action, "suggest");
  for (const said of ["add milk to the list", "add @ada to the moon"]) assert.equal(decide(said, groups).action, "unknown", said);
});

test("understands handles and links, and nothing else", () => {
  for (const ok of ["@ada_l", " ada_l ", "https://x.com/ada_l", "twitter.com/ada_l/status/12?s=20", "https://www.x.com/@ada_l/"]) assert.equal(parseHandle(ok), "ada_l", ok);
  for (const bad of ["", "two words", "a_name_that_is_too_long", "https://x.com/home", "https://evil.test/ada_l", "https://x.com.evil.test/ada", "<b>", null, 5]) assert.equal(parseHandle(bad), null, String(bad));
});

const shipBa = [{ id: "ship-ba", name: "Ship BA", aliases: [], accounts: ["Seed"], sources: [] }, { id: "ai", name: "AI", aliases: [], sources: [] }];
const tempFile = () => join(mkdtempSync(join(tmpdir(), "cotorra-")), "data", "cotorra.db");

test("accounts: requests survive a restart, and decisions stick", () => {
  const file = tempFile();
  const db = openDb(file);
  const first = new Accounts(db, shipBa);
  assert.equal(first.request("ship-ba", "ada_l"), "pending");
  assert.equal(first.request("ship-ba", "ADA_L"), "pending");
  assert.deepEqual(first.approved("ship-ba"), ["Seed"]);
  assert.ok(first.decide("ship-ba", "Ada_l", "approved"));
  assert.ok(first.decide("ship-ba", "seed", "rejected"));
  assert.ok(!first.decide("ai", "ada_l", "approved"), "each group is separate");
  db.close();
  const second = new Accounts(openDb(file), shipBa);
  assert.deepEqual(second.approved("ship-ba"), ["ada_l"], "a removed starting account stays removed");
  assert.equal(second.request("ship-ba", "seed"), "rejected");
});

test("database: a damaged file is never overwritten", () => {
  const file = join(mkdtempSync(join(tmpdir(), "cotorra-")), "cotorra.db");
  const damaged = "not a database ".repeat(100);
  writeFileSync(file, damaged);
  assert.throws(() => openDb(file));
  assert.equal(readFileSync(file, "utf8"), damaged);
});

async function serve(t, ownerKey) {
  const db = openDb(":memory:");
  const server = createApp({ groups: shipBa, accounts: new Accounts(db, shipBa), feed: new Feed(new Store(db)), ownerKey });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  return async (path, body, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...(body !== undefined && { "content-type": "application/json" }), ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    return [res.status, await res.json()];
  };
}

test("API: anyone can ask, only the owner decides", async (t) => {
  const call = await serve(t, "a-long-owner-key-for-tests");
  const owner = { authorization: "Bearer a-long-owner-key-for-tests" };
  const path = "/api/groups/ship-ba/accounts";
  assert.deepEqual(await call(path, { handle: "@ada_l" }), [200, { handle: "ada_l", approved: false }]);
  assert.deepEqual(await call(path), [200, { accounts: ["Seed"], playing: false }], "waiting requests aren't public");

  const approve = { group: "ship-ba", handle: "ada_l", status: "approved" };
  for (const headers of [{}, { authorization: "Bearer wrong" }]) {
    assert.equal((await call("/api/requests", undefined, headers))[0], 401);
    assert.equal((await call("/api/requests", approve, headers))[0], 401);
  }
  assert.deepEqual((await call(path))[1].accounts, ["Seed"]);
  assert.equal((await call("/api/requests", approve, owner))[0], 200);
  assert.deepEqual((await call(path))[1].accounts, ["Seed", "ada_l"]);

  await call("/api/requests", { ...approve, status: "rejected" }, owner);
  assert.deepEqual(await call(path, { handle: "ada_l" }), [200, { handle: "ada_l", approved: false }], "a rejection isn't announced");
});

test("API: refuses bad input and floods, and reviewing is off without a key", async (t) => {
  const call = await serve(t);
  const path = "/api/groups/ship-ba/accounts";
  assert.equal((await call(path, { handle: "not a handle" }))[0], 400);
  assert.equal((await call(path, "{"))[0], 400);
  assert.equal((await call(path, "null"))[0], 400);
  assert.equal((await call(path, { handle: "a".repeat(5000) }))[0], 413);
  assert.equal((await call(path, '{"handle":"ada"}', { "content-type": "text/plain" }))[0], 415);
  assert.equal((await call("/api/groups/nope/accounts", { handle: "ada" }))[0], 404);
  assert.equal((await call("/api/requests", undefined, { authorization: "Bearer " }))[0], 503);
  const statuses = [];
  for (let i = 0; i < 21; i++) statuses.push((await call(path, { handle: `user_${i}` }))[0]);
  assert.deepEqual([statuses[19], statuses[20]], [200, 429]);
});
