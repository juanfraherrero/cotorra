import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { extname } from "node:path";
import { parseHandle, type Accounts } from "./accounts.ts";
import { groupItems } from "./feed.ts";
import type { X } from "./sources/x.ts";
import type { Group } from "./types.ts";

const root = new URL("../", import.meta.url);
const MAX_BODY = 2_000;
const HOUR = 60 * 60_000;
const REQUESTS_PER_HOUR = 20;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};

/** An answer other than 200, with a message people can read. */
class Refused extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Without `x`, groups play only news and sample posts. `ownerKey` opens the review page. Without it, nobody can review. */
export function createApp({ groups, accounts, x, ownerKey }: { groups: Group[]; accounts: Accounts; x?: X; ownerKey?: string }): Server {
  const allowed = limiter(REQUESTS_PER_HOUR, HOUR);

  const findGroup = (id: unknown) => {
    const group = groups.find((g) => g.id === id);
    if (!group) throw new Refused(404, "There's no such group.");
    return group;
  };

  async function api(method: string, path: string, req: IncomingMessage): Promise<unknown> {
    if (path === "/api/groups" && method === "GET") {
      return groups.map(({ id, name, aliases }) => ({ id, name, aliases }));
    }

    const [, id, what] = path.match(/^\/api\/groups\/([\w-]+)\/(items|accounts)$/) ?? [];
    if (what === "items" && method === "GET") {
      const group = findGroup(id);
      return groupItems(group, x?.posts(group.id, accounts.approved(group.id)));
    }
    if (what === "accounts" && method === "GET") return { accounts: accounts.approved(findGroup(id).id), playing: Boolean(x) };
    if (what === "accounts" && method === "POST") {
      const group = findGroup(id);
      const handle = parseHandle((await readJson(req)).handle);
      if (!handle) throw new Refused(400, "That doesn't look like an X account. Try something like @name.");
      if (!allowed(req.socket.remoteAddress ?? "")) throw new Refused(429, "That's a lot of requests. Try again in an hour.");
      const status = accounts.request(group.id, handle);
      if (status === "full") throw new Refused(503, "There are too many requests waiting. Try again later.");
      // A rejection isn't announced: to the person asking, it's still waiting.
      return { handle, approved: status === "approved" };
    }

    if (path === "/api/requests") {
      checkOwner(req, ownerKey);
      if (method === "GET") return { requests: accounts.list(), spending: x?.spending ?? null };
      if (method === "POST") {
        const { group, handle, status } = await readJson(req);
        if (typeof handle !== "string" || (status !== "approved" && status !== "rejected")) throw new Refused(400, "Bad request.");
        if (!accounts.decide(findGroup(group).id, handle, status)) throw new Refused(404, "Nobody asked for that account.");
        return { requests: accounts.list() };
      }
    }
    throw new Refused(404, "Not found.");
  }

  return createServer(async (req, res) => {
    const method = req.method === "HEAD" ? "GET" : (req.method ?? "GET");
    const path = (req.url ?? "/").split("?")[0]!;
    const send = (status: number, type: string, body: string | Buffer) => {
      res.writeHead(status, {
        "content-type": type,
        "cache-control": "no-cache",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
      });
      res.end(req.method === "HEAD" ? undefined : body);
    };

    try {
      if (path.startsWith("/api/")) return send(200, "application/json", JSON.stringify(await api(method, path, req)));
      if (method !== "GET") throw new Refused(405, "Method not allowed.");
      // Only plain file names directly inside public/ are served.
      const file = path === "/" ? "index.html" : path.slice(1);
      const body = /^[\w-]+\.\w+$/.test(file) ? await readFile(new URL(`public/${file}`, root)).catch(() => null) : null;
      if (!body) throw new Refused(404, "Not found.");
      send(200, TYPES[extname(file)] ?? "application/octet-stream", body);
    } catch (error) {
      const refused = error instanceof Refused ? error : new Refused(500, "Something went wrong.");
      if (refused !== error) console.error(error);
      send(refused.status, "application/json", JSON.stringify({ error: refused.message }));
    }
  });
}

/** Requiring JSON also stops other websites from posting here through a visitor's browser. */
async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) throw new Refused(415, "Send JSON.");
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > MAX_BODY) throw new Refused(413, "That's too long.");
  }
  try {
    const data = JSON.parse(body);
    if (data && typeof data === "object") return data;
  } catch {
    // Falls through to the same answer.
  }
  throw new Refused(400, "Bad request.");
}

function checkOwner(req: IncomingMessage, ownerKey: string | undefined) {
  if (!ownerKey) throw new Refused(503, "Reviewing is off. Set OWNER_KEY and restart.");
  const given = req.headers.authorization?.replace(/^Bearer /, "") ?? "";
  const hash = (s: string) => createHash("sha256").update(s).digest();
  if (!timingSafeEqual(hash(given), hash(ownerKey))) throw new Refused(401, "That key isn't right.");
}

/** Allows `max` calls per key in each window of time. */
function limiter(max: number, windowMs: number) {
  let counts = new Map<string, number>();
  let start = Date.now();
  return (key: string) => {
    if (Date.now() - start > windowMs) {
      counts = new Map();
      start = Date.now();
    }
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return count <= max;
  };
}
