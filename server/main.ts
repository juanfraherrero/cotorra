import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname } from "node:path";
import { groupItems } from "./feed.ts";
import type { Group } from "./types.ts";

const root = new URL("../", import.meta.url);
const groups: Group[] = JSON.parse(await readFile(new URL("groups.json", root), "utf8"));
const port = Number(process.env.PORT ?? 4321);
// Local only by default. Phones need HTTPS for the microphone anyway.
const host = process.env.HOST ?? "127.0.0.1";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};

const server = createServer(async (req, res) => {
  const send = (status: number, type: string, body: string | Buffer) => {
    res.writeHead(status, {
      "content-type": type,
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    });
    res.end(req.method === "HEAD" ? undefined : body);
  };
  const json = (status: number, data: unknown) => send(status, "application/json", JSON.stringify(data));

  try {
    if (req.method !== "GET" && req.method !== "HEAD") return json(405, { error: "method not allowed" });
    const path = (req.url ?? "/").split("?")[0]!;

    if (path === "/api/groups") {
      return json(200, groups.map(({ id, name, aliases }) => ({ id, name, aliases })));
    }
    const match = path.match(/^\/api\/groups\/([\w-]+)\/items$/);
    if (match) {
      const group = groups.find((g) => g.id === match[1]);
      return group ? json(200, await groupItems(group)) : json(404, { error: "no such group" });
    }

    // Only plain file names directly inside public/ are served.
    const file = path === "/" ? "index.html" : path.slice(1);
    if (!/^[\w-]+\.\w+$/.test(file)) return json(404, { error: "not found" });
    const body = await readFile(new URL(`public/${file}`, root)).catch(() => null);
    return body ? send(200, TYPES[extname(file)] ?? "application/octet-stream", body) : json(404, { error: "not found" });
  } catch (error) {
    console.error(error);
    json(500, { error: "internal error" });
  }
});

server.listen(port, host, () => console.log(`Cotorra is listening at http://localhost:${port}`));
