import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Accounts } from "./accounts.ts";
import { createApp } from "./app.ts";
import type { Group } from "./types.ts";

const root = new URL("../", import.meta.url);
const groups: Group[] = JSON.parse(await readFile(new URL("groups.json", root), "utf8"));
const accounts = new Accounts(fileURLToPath(new URL("data/accounts.json", root)), groups);
const port = Number(process.env.PORT ?? 4321);
// Local only by default. Phones need HTTPS for the microphone anyway.
const host = process.env.HOST ?? "127.0.0.1";
const ownerKey = process.env.OWNER_KEY;
if (ownerKey && ownerKey.length < 20) throw new Error("OWNER_KEY is too short to be safe: use at least 20 characters.");

createApp({ groups, accounts, ownerKey }).listen(port, host, () => console.log(`Cotorra is listening at http://localhost:${port}`));
