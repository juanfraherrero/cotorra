import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { groupItems } from "../server/feed.ts";
import { X, queries } from "../server/sources/x.ts";

const HOUR = 3_600_000;
const START = Date.parse("2026-12-17T12:00:00Z");

/** A pretend X: `posts` are what exists there, and every call is written down. */
function fakeX({ budget = 10, file = join(mkdtempSync(join(tmpdir(), "cotorra-")), "x.json") } = {}) {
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
  const open = () => new X({ token: "secret", file, budget, fetch, now: () => world.now });
  return { world, open, x: open() };
}
const post = (id, hoursAgo = 1, extra = {}) => ({ id, by: "ada", text: `Post ${id}`, lang: "es", created_at: new Date(START - hoursAgo * HOUR).toISOString(), ...extra });
const ids = ({ items }) => items.map((i) => i.postId).sort();

test("X: turns posts into items, whole and as written", async () => {
  const { world, x } = fakeX();
  world.posts = [post("1", 1, { text: "Cut…", note_post: { text: "R&amp;D &lt;3 the whole text" }, lang: "art" })];
  const { items, problem } = await x.posts("g", ["Ada"]);
  assert.equal(problem, null);
  assert.deepEqual([items[0].text, items[0].lang, items[0].url, items[0].author], ["R&D <3 the whole text", "en", "https://x.com/ada/status/1", { name: "ADA", handle: "ada" }]);
});

test("X: listeners share reads, also after a restart, and only new posts are asked for", async () => {
  const { world, x, open } = fakeX();
  world.posts = [post("1")];
  await Promise.all([x.posts("g", ["ada"]), x.posts("g", ["ada"]), x.posts("g", ["ada"])]);
  assert.equal(world.calls.length, 2, "one for the user, one for the posts");
  assert.equal(x.spending.spent.toFixed(3), "0.015");

  const again = open();
  assert.deepEqual(ids(await again.posts("g", ["ada"])), ["1"]);
  assert.equal(world.calls.length, 2);
  world.now += HOUR;
  world.posts.push(post("2", -0.5));
  assert.deepEqual(ids(await again.posts("g", ["ada"])), ["1", "2"]);
  assert.equal(world.calls.length, 3);
  assert.equal(again.spending.spent.toFixed(3), "0.020");
});

test("X: deleted posts disappear within a day, and removed accounts at once", async () => {
  const { world, x } = fakeX();
  world.posts = [post("1"), post("2"), post("3", 1, { by: "bob" })];
  assert.deepEqual(ids(await x.posts("g", ["ada", "bob"])), ["1", "2", "3"]);
  assert.deepEqual(ids(await x.posts("g", ["ada"])), ["1", "2"]);
  world.status = 500;
  assert.deepEqual(ids(await x.posts("g", ["bob"])), [], "not even when X fails");
  world.status = 200;
  world.posts.shift();
  world.now += 24 * HOUR;
  assert.deepEqual(ids(await x.posts("g", ["ada"])), ["2"]);
  assert.deepEqual(await x.posts("g", []), { items: [], problem: null });
});

test("X: never passes the monthly budget, and starts again next month", async () => {
  const { world, x, open } = fakeX({ budget: 0.1 });
  world.posts = Array.from({ length: 50 }, (_, i) => post(String(i)));
  assert.equal((await x.posts("a", ["ada"])).items.length, 18, "what was left after paying for the user");
  assert.ok(x.spending.spent <= 0.1 + 1e-9);
  const calls = world.calls.length;
  assert.deepEqual(await open().posts("b", ["ada"]), { items: [], problem: "X (monthly limit reached)" });
  assert.equal(world.calls.length, calls, "no call is made, even after a restart");
  world.now = Date.parse("2027-01-01T00:10:00Z");
  world.posts = [post("new", -24 * 14)];
  assert.deepEqual(ids(await x.posts("a", ["ada"])), ["new"]);
});

test("X: when it fails, keeps today's posts and waits before trying again", async () => {
  const { world, x } = fakeX();
  world.posts = [post("1")];
  await x.posts("g", ["ada"]);
  world.status = 500;
  world.now += HOUR;
  const failed = await x.posts("g", ["ada"]);
  assert.deepEqual([ids(failed), failed.problem], [["1"], "X"]);
  const calls = world.calls.length;
  await x.posts("g", ["ada"]);
  assert.equal(world.calls.length, calls);
  world.now += 24 * HOUR;
  assert.deepEqual(ids(await x.posts("g", ["ada"])), [], "posts not checked for a day aren't played");
});

test("X: an account that doesn't exist doesn't stop the others", async () => {
  const { world, x } = fakeX();
  world.posts = [post("1")];
  assert.deepEqual(ids(await x.posts("g", ["ghost", "ada"])), ["1"]);
  assert.deepEqual(await x.posts("h", ["ghost"]), { items: [], problem: null });
});

test("X: splits searches that are too long", () => {
  const names = Array.from({ length: 60 }, (_, i) => `account_${i}`);
  const all = queries(names);
  assert.ok(all.length > 1 && all.every((q) => q.length <= 512));
  assert.deepEqual(all.flatMap((q) => [...q.matchAll(/from:(\w+)/g)].map((m) => m[1])), names);
  assert.deepEqual(queries([]), []);
});

test("samples leave once X is connected", async () => {
  const group = { id: "g", name: "G", aliases: [], sources: [{ type: "samples", name: "Samples", file: "samples/ship-ba.json" }] };
  assert.equal((await groupItems(group)).items.length, 5);
  assert.deepEqual(await groupItems(group, Promise.resolve({ items: [], problem: "X" })), { items: [], failed: ["X"] });
});
