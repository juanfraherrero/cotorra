import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Accounts } from "./accounts.ts";
import { createApp } from "./app.ts";
import { X } from "./sources/x.ts";
import type { Group } from "./types.ts";

const root = new URL("../", import.meta.url);
const groups: Group[] = JSON.parse(await readFile(new URL("groups.json", root), "utf8"));
const accounts = new Accounts(fileURLToPath(new URL("data/accounts.json", root)), groups);
const port = Number(process.env.PORT ?? 4321);
// Local only by default. Phones need HTTPS for the microphone anyway.
const host = process.env.HOST ?? "127.0.0.1";
const ownerKey = process.env.OWNER_KEY;
if (ownerKey && ownerKey.length < 20) throw new Error("OWNER_KEY is too short to be safe: use at least 20 characters.");

const token = process.env.X_BEARER_TOKEN;
const budget = Number(process.env.X_MONTHLY_BUDGET_USD || 10);
if (!(budget >= 0)) throw new Error("X_MONTHLY_BUDGET_USD must be a number, such as 10.");
const x = token ? new X({ token, budget, file: fileURLToPath(new URL("data/x.json", root)) }) : undefined;
console.log(x ? `X is connected, up to $${budget} a month.` : "X isn't connected: set X_BEARER_TOKEN to play real posts.");

createApp({ groups, accounts, x, ownerKey }).listen(port, host, () => console.log(`Cotorra is listening at http://localhost:${port}`));
