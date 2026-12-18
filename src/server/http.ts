import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { routes } from "./routes";
import { matchPattern } from "./router";
import { NotFound, Redirect, renderDocument, type PageContext, type PageMeta } from "./page";
import { notFoundPage } from "@/src/pages/not-found";
import { compactSessions } from "@/src/lib/demo";

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOSTNAME ?? "0.0.0.0";
const ROOT = process.cwd();
const PUBLIC_DIR = path.join(ROOT, "public");
const ASSETS_DIR = path.join(ROOT, "dist", "client");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".map": "application/json",
};

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
};

const pageCache = new Map<string, { html: string; status: number }>();

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

class PayloadTooLarge extends Error {}

/** Counts the bytes of a request body as they stream through and fails the read once the cap is passed. */
function capBody(source: ReadableStream<Uint8Array>, state: { exceeded: boolean }): ReadableStream<Uint8Array> {
  let total = 0;
  return source.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        total += chunk.byteLength;
        if (total > MAX_BODY_BYTES) {
          state.exceeded = true;
          controller.error(new PayloadTooLarge());
          return;
        }
        controller.enqueue(chunk);
      },
    }),
  );
}

function toWebRequest(req: http.IncomingMessage, url: URL, state: { exceeded: boolean }): Request {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
    else if (v !== undefined) headers.set(k, v);
  }
  const method = req.method ?? "GET";
  const hasBody = method !== "GET" && method !== "HEAD";
  const declared = Number(req.headers["content-length"] ?? 0);
  if (hasBody && declared > MAX_BODY_BYTES) throw new PayloadTooLarge();
  return new Request(url, {
    method,
    headers,
    // The declared length can be absent (chunked) or a lie, so the cap is also enforced on the bytes read.
    body: hasBody ? capBody(Readable.toWeb(req) as unknown as ReadableStream<Uint8Array>, state) : undefined,
    // @ts-expect-error Node requires duplex for streaming bodies
    duplex: hasBody ? "half" : undefined,
  });
}

async function sendWebResponse(res: http.ServerResponse, out: Response) {
  res.statusCode = out.status;
  out.headers.forEach((v, k) => {
    if (k.toLowerCase() === "set-cookie") return;
    res.setHeader(k, v);
  });
  const cookies = out.headers.getSetCookie?.() ?? [];
  if (cookies.length) res.setHeader("Set-Cookie", cookies);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!res.hasHeader(k)) res.setHeader(k, v);
  const buf = Buffer.from(await out.arrayBuffer());
  res.end(buf);
}

/** Resolve a URL path under a root, refusing anything that escapes it. */
function safeJoin(root: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const file = path.join(root, path.normalize(decoded));
  return file === root || file.startsWith(root + path.sep) ? file : null;
}

const MAX_BODY_BYTES = 256 * 1024;

/** One JSON line per API call (no query string, no addresses). Health checks and status polls stay quiet. */
function logApi(method: string, pathname: string, status: number, started: number) {
  if (status < 400 && (pathname === "/healthz" || pathname === "/api/demo/status" || pathname === "/api/demo/verify")) return;
  console.log(JSON.stringify({ t: new Date().toISOString(), method, path: pathname, status, ms: Date.now() - started }));
}

function serveFile(res: http.ServerResponse, file: string, cacheSeconds: number): boolean {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return false;
  const ext = path.extname(file).toLowerCase();
  res.setHeader("Content-Type", MIME[ext] ?? "application/octet-stream");
  res.setHeader("Cache-Control", cacheSeconds ? `public, max-age=${cacheSeconds}` : "no-cache");
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  fs.createReadStream(file).pipe(res);
  return true;
}

function sendHtml(res: http.ServerResponse, html: string, status = 200, cache = true) {
  res.statusCode = status;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", cache ? "public, max-age=60, stale-while-revalidate=600" : "no-store");
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  res.end(html);
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
  const proto = (req.headers["x-forwarded-proto"] as string | undefined)?.split(",")[0] ?? "http";
  const host = (req.headers["x-forwarded-host"] as string | undefined)?.split(",")[0] ?? req.headers.host ?? "localhost";
  const url = new URL(req.url ?? "/", `${proto}://${host}`);
  const pathname = url.pathname.replace(/\/+$/, "") || "/";

  // Static assets
  if (pathname.startsWith("/assets/")) {
    const file = safeJoin(ASSETS_DIR, pathname.slice("/assets/".length));
    if (file && serveFile(res, file, 31536000)) return;
  }
  if (pathname !== "/") {
    const file = safeJoin(PUBLIC_DIR, pathname);
    if (file && serveFile(res, file, pathname.startsWith("/fonts/") ? 2592000 : 3600)) return;
  }

  for (const route of routes) {
    const params = matchPattern(route.pattern, pathname);
    if (!params) continue;

    if (route.kind === "api") {
      const handler = route.methods[req.method ?? "GET"];
      if (!handler) {
        res.statusCode = 405;
        res.setHeader("Allow", Object.keys(route.methods).join(", "));
        return res.end("method not allowed");
      }
      const started = Date.now();
      const body = { exceeded: false };
      try {
        const out = await handler(toWebRequest(req, url, body));
        if (body.exceeded) throw new PayloadTooLarge(); // the handler swallowed the read error as a bad body
        await sendWebResponse(res, out);
        logApi(req.method ?? "GET", pathname, out.status, started);
        return;
      } catch (err) {
        if (err instanceof PayloadTooLarge) {
          logApi(req.method ?? "GET", pathname, 413, started);
          // Unread upload bytes remain on this connection: answer, then drop it so it cannot be reused.
          res.writeHead(413, { "Content-Type": "text/plain", Connection: "close" });
          res.end("payload too large", () => req.destroy());
          return;
        }
        logApi(req.method ?? "GET", pathname, 500, started);
        console.error(`api ${pathname}:`, err);
        res.statusCode = 500;
        return res.end("internal error");
      }
    }

    const ctx: PageContext = {
      url,
      params,
      search: Object.fromEntries(url.searchParams.entries()),
      cookies: parseCookies(req.headers.cookie),
      headers: new Headers(req.headers as Record<string, string>),
    };
    const cacheable = route.page.cache !== false && url.search === "" && process.env.NODE_ENV === "production";
    const key = pathname;
    if (cacheable && pageCache.has(key)) {
      const c = pageCache.get(key)!;
      return sendHtml(res, c.html, c.status);
    }
    try {
      const meta: PageMeta = typeof route.page.meta === "function" ? await route.page.meta(ctx) : (route.page.meta ?? {});
      const body = await route.page.render(ctx);
      const html = renderDocument(body, meta, ctx);
      const status = route.page.status ?? 200;
      if (cacheable) pageCache.set(key, { html, status });
      return sendHtml(res, html, status, cacheable);
    } catch (err) {
      if (err instanceof Redirect) {
        res.statusCode = err.code;
        res.setHeader("Location", err.location);
        return res.end();
      }
      if (err instanceof NotFound) break;
      console.error(`page ${pathname}:`, err);
      res.statusCode = 500;
      res.setHeader("Content-Type", "text/plain");
      return res.end("Something went wrong rendering this page.");
    }
  }

  const ctx: PageContext = { url, params: {}, search: {}, cookies: {}, headers: new Headers() };
  const html = renderDocument(await notFoundPage.render(ctx), { title: "Not found", noindex: true }, ctx);
  sendHtml(res, html, 404, false);
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) res.statusCode = 500;
    res.end();
  });
});

server.listen(PORT, HOST, () => {
  try {
    const dropped = compactSessions();
    if (dropped) console.log(`compacted sessions log: dropped ${dropped} finished records`);
  } catch (err) {
    console.error("could not compact the sessions log:", err);
  }
  console.log(`portal listening on http://${HOST}:${PORT}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  server.closeIdleConnections();
  // Do not hang on a stuck connection: Docker would kill us after 10 seconds anyway.
  setTimeout(() => process.exit(0), 8000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
process.on("unhandledRejection", (reason) => console.error("unhandled rejection:", reason));
process.on("uncaughtException", (err) => {
  // State is unknown after this; exit and let the container restart policy bring us back.
  console.error("uncaught exception:", err);
  process.exit(1);
});
