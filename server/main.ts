import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Accounts } from "./accounts.ts";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { Feed } from "./feed.ts";
import { X } from "./sources/x.ts";
import { Store } from "./store.ts";
import type { Group } from "./types.ts";

const root = new URL("../", import.meta.url);
const groups: Group[] = JSON.parse(await readFile(new URL("groups.json", root), "utf8"));
const db = openDb(fileURLToPath(new URL("data/cotorra.db", root)));
const accounts = new Accounts(db, groups);
const store = new Store(db);
const port = Number(process.env.PORT ?? 4321);
// Local only by default. Phones need HTTPS for the microphone anyway.
const host = process.env.HOST ?? "127.0.0.1";
const ownerKey = process.env.OWNER_KEY;
if (ownerKey && ownerKey.length < 20) throw new Error("OWNER_KEY is too short to be safe: use at least 20 characters.");

const token = process.env.X_BEARER_TOKEN;
const budget = Number(process.env.X_MONTHLY_BUDGET_USD || 10);
if (!(budget >= 0)) throw new Error("X_MONTHLY_BUDGET_USD must be a number, such as 10.");
const x = token ? new X({ token, budget, store }) : undefined;
console.log(x ? `X is connected, up to $${budget} a month.` : "X isn't connected: set X_BEARER_TOKEN to play real posts.");

// Also when nobody is listening, so nothing is kept longer than it should.
store.prune(Date.now());
setInterval(() => store.prune(Date.now()), 60 * 60_000);

createApp({ groups, accounts, feed: new Feed(store, x), ownerKey }).listen(port, host, () => console.log(`Cotorra is listening at http://localhost:${port}`));
