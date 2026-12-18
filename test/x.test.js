import assert from "node:assert/strict";
import { test } from "node:test";
import { Accounts } from "../server/accounts.ts";
import { openDb } from "../server/db.ts";
import { Feed } from "../server/feed.ts";
import { X, batches, searchFor } from "../server/sources/x.ts";
import { Store, xSource } from "../server/store.ts";

const HOUR = 3_600_000;
const START = Date.parse("2026-12-17T12:00:00Z");
const topics = ["g", "h"].map((id) => ({ id, name: id.toUpperCase(), aliases: [], sources: [] }));

/** A pretend X: `posts` are what exists there, and every call is written down. */
function setup({ budget = 10 } = {}) {
  const db = openDb(":memory:");
  const accounts = new Accounts(db, topics);
  const store = new Store(db);
  const world = { now: START, posts: [], calls: [], status: 200 };
  const fetch = async (address, { headers }) => {
    const url = new URL(address);
    assert.equal(headers.authorization, "Bearer secret");
    const q = Object.fromEntries(url.searchParams);
    world.calls.push({ path: url.pathname, ...q });
    if (world.status !== 200) return new Response("{}", { status: world.status });
    if (url.pathname === "/2/users/by") {
      const data = q.usernames.split(",").filter((n) => n !== "ghost").map((n) => ({ id: `id-${n}`, name: n.toUpperCase(), username: n }));
      return Response.json({ data });
    }
    const data = world.posts
      .filter((p) => q.query.includes(`from:${p.by}`) && Date.parse(p.created_at) >= Date.parse(q.start_time))
      .slice(0, Number(q.max_results))
      .map(({ by, ...p }) => ({ ...p, author_id: `id-${by}` }));
    return Response.json(data.length ? { data } : { meta: { result_count: 0 } });
  };
  const restart = () => new X({ token: "secret", store, budget, fetch, now: () => world.now });
  let x = restart();
  return {
    db, world, store,
    get x() { return x; },
    restart: () => (x = restart()),
    approve: (topic, ...handles) => handles.forEach((h) => { accounts.request(topic, h); accounts.decide(topic, h, "approved"); }),
    remove: (topic, handle) => accounts.decide(topic, handle, "rejected"),
    /** What a listener of the topic gets: [post ids, problem]. */
    async open(topic) {
      const problem = await x.refresh(accounts.approved(topic));
      const items = store.topicItems(topic, accounts.approved(topic).map(xSource), world.now);
      return [items.map((i) => i.postId), problem];
    },
  };
}
const post = (id, hoursAgo = 1, extra = {}) => ({ id, by: "ada", text: `Post ${id}`, lang: "es", created_at: new Date(START - hoursAgo * HOUR).toISOString(), ...extra });

test("X: turns posts into items, whole and as written", async () => {
  const { world, x, store, approve } = setup();
  approve("g", "Ada");
  world.posts = [post("1", 1, { text: "Cut…", note_post: { text: "R&amp;D &lt;3 the whole text" }, lang: "art" })];
  assert.equal(await x.refresh(["Ada"]), null);
  assert.deepEqual(store.topicItems("g", ["x:ada"], world.now), [{
    id: "x:1", source: { kind: "x", name: "X" }, author: { name: "ADA", handle: "ada" }, title: null, text: "R&D <3 the whole text",
    lang: "en", url: "https://x.com/ada/status/1", postId: "1", publishedAt: "2026-12-17T11:00:00.000Z", sample: false,
  }]);
});

test("X: listeners share reads, also after a restart, and only new posts are asked for", async () => {
  const s = setup();
  s.approve("g", "ada");
  s.world.posts = [post("1")];
  await Promise.all([s.open("g"), s.open("g"), s.open("g")]);
  assert.equal(s.world.calls.length, 2, "one for the user, one for the posts");
  assert.equal(s.x.spending.spent, 0.015);

  s.restart();
  assert.deepEqual(await s.open("g"), [["1"], null]);
  assert.equal(s.world.calls.length, 2);
  s.world.now += HOUR;
  s.world.posts.push(post("2", -0.5));
  assert.deepEqual(await s.open("g"), [["1", "2"], null]);
  assert.equal(s.world.calls.length, 3);
  assert.equal(s.x.spending.spent, 0.02);
});

test("X: an account in two topics is read once, and its posts are in both", async () => {
  const s = setup();
  s.approve("g", "ada");
  s.approve("h", "ADA", "bob");
  s.world.posts = [post("1", 2), post("2", 1, { by: "bob" })];
  assert.deepEqual(await s.open("g"), [["1"], null]);
  assert.deepEqual(await s.open("h"), [["1", "2"], null]);
  assert.deepEqual(s.world.calls.filter((c) => c.query).map((c) => c.query), [searchFor(["ada"]), searchFor(["bob"])]);
  assert.equal(s.x.spending.spent, 0.03);
});

test("database: keeps when a post was published, first read, last checked and added to a topic", async () => {
  const s = setup();
  s.approve("g", "ada");
  s.world.posts = [post("1")];
  await s.open("g");
  s.world.now += 25 * HOUR;
  await s.open("g");
  const row = s.db.prepare("SELECT created_at, read_at, checked_at, added_at FROM posts JOIN topic_posts ON post_id = id").get();
  assert.deepEqual({ ...row }, {
    created_at: "2026-12-17T11:00:00.000Z", read_at: "2026-12-17T12:00:00.000Z", checked_at: "2026-12-18T13:00:00.000Z", added_at: "2026-12-17T12:00:00.000Z",
  });
});

test("X: deleted posts disappear within a day, and removed accounts at once", async () => {
  const s = setup();
  s.approve("g", "ada", "bob");
  s.world.posts = [post("1", 3), post("2", 2), post("3", 1, { by: "bob" })];
  assert.deepEqual(await s.open("g"), [["1", "2", "3"], null]);
  s.remove("g", "bob");
  s.world.status = 500;
  assert.deepEqual((await s.open("g"))[0], ["1", "2"], "even when X fails");
  assert.equal(s.db.prepare("SELECT count(*) AS n FROM posts").get().n, 2, "nothing is kept from removed accounts");
  s.world.status = 200;
  s.approve("g", "bob");
  assert.deepEqual((await s.open("g"))[0], ["1", "2", "3"], "an account that comes back is read from the start");
  s.world.posts.shift();
  s.world.now += 24 * HOUR;
  assert.deepEqual(await s.open("g"), [["2", "3"], null]);
  s.world.now += 48 * HOUR;
  s.store.prune(s.world.now);
  assert.equal(s.db.prepare("SELECT count(*) AS n FROM posts").get().n, 0, "old posts are deleted even if nobody listens");
});

test("X: never passes the monthly budget, and starts again next month", async () => {
  const s = setup({ budget: 0.1 });
  s.approve("g", "ada");
  s.approve("h", "bob");
  s.world.posts = Array.from({ length: 50 }, (_, i) => post(String(i)));
  assert.equal((await s.open("g"))[0].length, 18, "what was left after paying for the user");
  assert.equal(s.x.spending.spent, 0.1);
  const calls = s.world.calls.length;
  s.restart();
  assert.deepEqual(await s.open("h"), [[], "X (monthly limit reached)"]);
  assert.equal(s.world.calls.length, calls, "no call is made, even after a restart");
  s.world.now = Date.parse("2027-01-01T00:10:00Z");
  s.world.posts = [post("new", -24 * 14)];
  assert.deepEqual(await s.open("g"), [["new"], null]);
});

test("X: when it fails, keeps today's posts and waits before trying again", async () => {
  const s = setup();
  s.approve("g", "ada");
  s.world.posts = [post("1")];
  await s.open("g");
  s.world.status = 500;
  s.world.now += HOUR;
  assert.deepEqual(await s.open("g"), [["1"], "X"]);
  const calls = s.world.calls.length;
  assert.deepEqual(await s.open("g"), [["1"], "X"]);
  assert.equal(s.world.calls.length, calls);
  s.world.now += 24 * HOUR;
  assert.deepEqual((await s.open("g"))[0], [], "posts not checked for a day aren't played");
});

test("X: an account that doesn't exist doesn't stop the others, or get asked for all the time", async () => {
  const s = setup();
  s.approve("g", "ghost", "ada");
  s.approve("h", "ghost");
  s.world.posts = [post("1")];
  assert.deepEqual(await s.open("g"), [["1"], null]);
  s.world.now += HOUR;
  const calls = s.world.calls.length;
  assert.deepEqual(await s.open("h"), [[], null]);
  assert.equal(s.world.calls.length, calls);
});

test("X: splits searches that are too long", () => {
  const names = Array.from({ length: 60 }, (_, i) => `account_${i}`);
  const all = batches(names);
  assert.ok(all.length > 1 && all.every((b) => searchFor(b).length <= 512));
  assert.deepEqual(all.flat(), names);
  assert.deepEqual(batches([]), []);
});

test("samples leave once X is connected", async () => {
  const { store, x } = setup();
  const group = { ...topics[0], sources: [{ type: "samples", name: "Samples", file: "samples/ship-ba.json" }] };
  assert.equal((await new Feed(store).items(group, [])).items.length, 5);
  assert.deepEqual(await new Feed(store, x).items(group, []), { items: [], failed: [] });
});

test("news: read once for everyone, saved, and still there when the feed fails", async (t) => {
  const { store, db } = setup();
  let calls = 0;
  let status = 200;
  const published = new Date(Date.now() - HOUR).toUTCString();
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return new Response(`<rss><channel><item><title>Hi</title><link>https://n.test/1</link><pubDate>${published}</pubDate></item></channel></rss>`, { status });
  });
  const source = { type: "rss", name: "News", url: "https://n.test/feed", lang: "en" };
  const groups = topics.map((g) => ({ ...g, sources: [source] }));
  const feed = new Feed(store);
  const results = await Promise.all([feed.items(groups[0], []), feed.items(groups[0], []), feed.items(groups[1], [])]);
  assert.equal(calls, 1);
  for (const { items, failed } of results) assert.deepEqual([items.map((i) => i.title), items[0].source, items[0].author, failed], [["Hi"], { kind: "news", name: "News" }, null, []]);

  db.exec("UPDATE sources SET checked_at = '2020-01-01T00:00:00.000Z'");
  status = 500;
  const later = await new Feed(store).items(groups[0], []);
  assert.deepEqual([later.items.length, later.failed], [1, ["News"]]);
});
