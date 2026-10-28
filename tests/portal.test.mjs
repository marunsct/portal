// Regression suite: boots the built server on a free port with a throwaway data dir.
// Run with `npm test` (builds first).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import http from "node:http";
import matter from "gray-matter";

const root = path.resolve(import.meta.dirname, "..");
let proc;
let base;
let dataDir;
let hook; // stub support webhook
const hookCalls = [];

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

const get = (p, init = {}) => fetch(base + p, { redirect: "manual", ...init });
const post = (p, body, init = {}) => fetch(base + p, { method: "POST", redirect: "manual", body, ...init });
const form = (o) => new URLSearchParams(o);
const cookieOf = (res) => res.headers.getSetCookie().find((c) => c.startsWith("ownstack_demo="))?.split(";")[0];

before(async () => {
  // A stand-in for SUPPORT_WEBHOOK_URL: records what it gets, and answers 500 to subjects containing FAIL.
  hook = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const payload = JSON.parse(body);
      hookCalls.push(payload);
      res.statusCode = payload.subject.includes("FAIL") ? 500 : 200;
      res.end();
    });
  });
  await new Promise((r) => hook.listen(0, "127.0.0.1", r));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "portal-test-"));
  // Seed the sessions log so start-up compaction has something to drop: an expired session, an
  // ended marker for it, and a live session that its owner already ended (kept until it expires).
  const t = Math.floor(Date.now() / 1000);
  fs.writeFileSync(
    path.join(dataDir, "sessions.jsonl"),
    [
      { id: "old1", product: "devflow", iat: t - 9000, exp: t - 6300 },
      { id: "old1", product: "devflow", iat: 0, exp: 0, ended: true },
      { id: "live1", product: "devflow", iat: t - 60, exp: t + 2640 },
      { id: "live1", product: "devflow", iat: 0, exp: 0, ended: true },
    ].map((r) => JSON.stringify(r)).join("\n") + "\n",
  );
  proc = spawn("node", ["dist/server.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      HOSTNAME: "127.0.0.1",
      NODE_ENV: "production",
      DATA_DIR: dataDir,
      DEMO_SESSION_SECRET: "test-secret-".padEnd(40, "x"),
      PUBLIC_DOMAIN: "localhost",
      DEMO_ZONE: "demo.localhost",
      DEMO_MAX_CONCURRENT: "2",
      SUPPORT_WEBHOOK_URL: `http://127.0.0.1:${hook.address().port}/`,
      // Nothing listens here, so every product reads as offline.
      DEVFLOW_UPSTREAM: "http://127.0.0.1:9",
      AGENTCANVAS_UPSTREAM: "http://127.0.0.1:9",
      MATURA_UPSTREAM: "http://127.0.0.1:9",
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((resolve, reject) => {
    proc.stdout.on("data", (d) => String(d).includes("listening") && resolve());
    proc.on("exit", (c) => reject(new Error(`server exited early (${c})`)));
  });
});

after(() => {
  proc?.kill();
  hook?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test("every markdown file has parseable front matter", () => {
  const walk = (d) =>
    fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const f of walk(path.join(root, "content")).filter((f) => f.endsWith(".md"))) {
    assert.doesNotThrow(() => matter(fs.readFileSync(f, "utf8")), `bad front matter in ${path.relative(root, f)}`);
  }
});

test("sitemap pages and every internal link resolve", async () => {
  const seen = new Set();
  const queue = ["/", "/sitemap.xml", "/robots.txt"];
  const bad = [];
  while (queue.length) {
    const p = queue.shift();
    if (seen.has(p)) continue;
    seen.add(p);
    const res = await get(p);
    // /docs/<product> and /changelog/<product> are deliberate redirects
    if (![200, 302].includes(res.status)) bad.push(`${res.status} ${p}`);
    if ((res.headers.get("content-type") ?? "").includes("text/html")) {
      const html = await res.text();
      for (const m of html.matchAll(/href="(\/[^"#]*)/g)) queue.push(m[1].replace(/&amp;/g, "&"));
    } else await res.arrayBuffer();
  }
  assert.deepEqual(bad, []);
  assert.ok(seen.size > 60, `expected a full crawl, got ${seen.size}`);
});

test("product docs and changelog entries redirect to real pages", async () => {
  for (const p of ["/docs/devflow", "/docs/agentcanvas", "/docs/matura"]) {
    const res = await get(p);
    assert.equal(res.status, 302);
    assert.equal((await get(res.headers.get("location"))).status, 200);
  }
  assert.equal((await get("/changelog/matura")).status, 302);
  assert.equal((await get("/changelog/nope")).status, 404);
  assert.equal((await get("/docs/devflow/nope")).status, 404);
});

test("security headers and self-hosted fonts", async () => {
  const res = await get("/");
  const csp = res.headers.get("content-security-policy") ?? "";
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(res.headers.get("cross-origin-opener-policy"), "same-origin");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  const html = await res.text();
  assert.doesNotMatch(html, /googleapis|gstatic/);
  const font = await get("/fonts/ibm-plex-sans.woff2");
  assert.equal(font.status, 200);
  assert.equal(font.headers.get("content-type"), "font/woff2");
});

test("path traversal and malformed URLs do not leak or crash", async () => {
  for (const p of ["/%2e%2e/%2e%2e/etc/passwd", "/assets/..%2f..%2fpackage.json", "/..%2fpackage.json", "/%zz", "/fonts/%00", "/docs/..%2f..%2fREADME", "/help/..%2f..%2fREADME", "/legal/..%2f..%2fdocs%2fPLAN", "/docs/%2e%2e/%2e%2e/README"]) {
    const res = await get(p);
    assert.ok([400, 404].includes(res.status), `${p} -> ${res.status}`);
    assert.doesNotMatch(await res.text(), /ownstack-portal|root:|<h1[^>]*>README/);
  }
});

test("API rejects bad input without a 500", async () => {
  assert.equal((await post("/api/demo/start", form({ product: "nope" }))).status, 400);
  const badJson = await post("/api/demo/start", "{bad", { headers: { "content-type": "application/json" } });
  assert.equal(badJson.status, 400);
  const arr = await post("/api/demo/start", "[1]", { headers: { "content-type": "application/json" } });
  assert.equal(arr.status, 400);
  assert.equal((await post("/api/support", "not a form", { headers: { "content-type": "text/plain" } })).status, 400);
  const fd = new FormData();
  fd.set("name", "T");
  fd.set("email", "bad");
  fd.set("subject", "s");
  fd.set("message", "m");
  assert.equal((await post("/api/support", fd)).status, 400);
  assert.equal((await get("/api/support")).status, 405);
  const huge = await post("/api/support", "x".repeat(300 * 1024), { headers: { "content-type": "text/plain" } });
  assert.equal(huge.status, 413);

  // No Content-Length (chunked): the cap must still hold on the bytes actually read.
  const chunk = new Uint8Array(64 * 1024);
  let sent = 0;
  const stream = new ReadableStream({
    pull(c) {
      if (sent >= 8) return c.close();
      sent++;
      c.enqueue(chunk);
    },
  });
  const chunked = await fetch(base + "/api/support", { method: "POST", body: stream, duplex: "half", headers: { "content-type": "text/plain" } });
  assert.equal(chunked.status, 413);
  assert.equal((await get("/healthz")).status, 200, "server still healthy after the oversized upload");
});

test("support ticket is stored", async () => {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ name: "Test", email: "t@example.com", subject: "Hello", message: "Body", topic: "bug" })) fd.set(k, v);
  const res = await post("/api/support", fd);
  assert.equal(res.status, 200);
  const { ticket } = await res.json();
  assert.match(ticket, /^OS-\d{8}-[A-Z0-9]{4}$/);
  assert.match(fs.readFileSync(path.join(dataDir, "tickets.jsonl"), "utf8"), new RegExp(ticket));
  const sent = hookCalls.find((c) => c.record.ticket === ticket);
  assert.ok(sent, "ticket was forwarded to the webhook");
  assert.match(sent.text, /Body/);
});

test("a failing webhook does not lose or fail the ticket", async () => {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ name: "Test", email: "t@example.com", subject: "FAIL please", message: "Body" })) fd.set(k, v);
  const res = await post("/api/support", fd);
  assert.equal(res.status, 200);
  const { ticket } = await res.json();
  assert.ok(hookCalls.some((c) => c.record.ticket === ticket), "the webhook was tried");
  assert.match(fs.readFileSync(path.join(dataDir, "tickets.jsonl"), "utf8"), new RegExp(ticket));
});

test("demo session lifecycle and gateway verification", async () => {
  const verify = (host, cookie) =>
    get("/api/demo/verify", { headers: { "x-forwarded-host": host, "x-forwarded-uri": "/", accept: "text/html", ...(cookie ? { cookie } : {}) } });

  // no cookie: redirected to the launch page
  const anon = await verify("devflow.demo.localhost");
  assert.equal(anon.status, 302);
  assert.match(anon.headers.get("location"), /\/demo\/devflow\?reason=none$/);
  assert.equal((await verify("unknown.demo.localhost")).status, 404);

  // start
  const start = await post("/api/demo/start", form({ product: "devflow" }));
  assert.equal(start.status, 303);
  const cookie = cookieOf(start);
  assert.ok(cookie, "session cookie issued");
  assert.equal((await verify("devflow.demo.localhost", cookie)).status, 200);
  // a devflow session does not open AgentCanvas
  assert.equal((await verify("canvas.demo.localhost", cookie)).status, 302);
  // tampering is rejected
  assert.equal((await verify("devflow.demo.localhost", cookie + "x")).status, 302);

  // starting again reuses the seat
  const again = await post("/api/demo/start", form({ product: "devflow" }), { headers: { cookie } });
  assert.equal(again.status, 303);
  assert.equal(cookieOf(again), undefined);
  const status = await (await get("/api/demo/status")).json();
  assert.equal(status.products.devflow.active, 1);

  // ending invalidates the cookie even if the browser kept a copy
  const end = await post("/api/demo/end", "", { headers: { cookie } });
  assert.equal(end.status, 303);
  assert.equal((await verify("devflow.demo.localhost", cookie)).status, 302);
});

test("capacity is enforced and switching products releases the old seat", async () => {
  const a = await post("/api/demo/start", form({ product: "matura" }));
  const b = await post("/api/demo/start", form({ product: "matura" }));
  assert.match(a.headers.get("location"), /started=1/);
  assert.match(b.headers.get("location"), /started=1/);
  const full = await post("/api/demo/start", form({ product: "matura" }));
  assert.match(full.headers.get("location"), /reason=full/);

  const cookie = cookieOf(a);
  const moved = await post("/api/demo/start", form({ product: "agentcanvas" }), { headers: { cookie } });
  assert.match(moved.headers.get("location"), /started=1/);
  const status = await (await get("/api/demo/status")).json();
  assert.equal(status.products.matura.active, 1);
});

test("launch page warns when the product is offline", async () => {
  const html = await (await get("/demo/devflow")).text();
  assert.match(html, /offline on our side/);
  assert.match(html, /<button[^>]*disabled/);
});

test("session handoff to a demo host (host-only cookie mode)", async () => {
  const verify = (host, cookie) =>
    get("/api/demo/verify", { headers: { "x-forwarded-host": host, "x-forwarded-uri": "/", accept: "text/html", ...(cookie ? { cookie } : {}) } });
  const enter = (host, t) => get(`/api/demo/enter?t=${encodeURIComponent(t)}`, { headers: { "x-forwarded-host": host } });

  // no session: Open sends the visitor back to the launch page
  const none = await get("/api/demo/open?product=devflow");
  assert.equal(none.status, 303);
  assert.match(none.headers.get("location"), /\/demo\/devflow\?reason=none$/);
  assert.equal((await get("/api/demo/open?product=nope")).status, 404);

  const start = await post("/api/demo/start", form({ product: "devflow" }));
  const cookie = cookieOf(start);
  const open = await get("/api/demo/open?product=devflow", { headers: { cookie } });
  assert.equal(open.status, 303);
  const loc = new URL(open.headers.get("location"));
  assert.equal(loc.host, "devflow.demo.localhost");
  assert.equal(loc.pathname, "/__ownstack/enter");
  const token = loc.searchParams.get("t");
  assert.ok(token);

  // the token is bound to its host
  assert.equal((await enter("canvas.demo.localhost", token)).status, 410);
  assert.equal((await enter("devflow.demo.localhost", "garbage")).status, 410);
  // an enter token is not a session cookie
  assert.equal((await verify("devflow.demo.localhost", `ownstack_demo=${token}`)).status, 302);

  // redeeming it yields a cookie the gateway accepts
  const ok = await enter("devflow.demo.localhost", token);
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get("location"), "/");
  const hostCookie = cookieOf(ok);
  assert.ok(hostCookie);
  assert.doesNotMatch(ok.headers.getSetCookie()[0], /Domain=/i, "host-only: no Domain attribute");
  assert.equal((await verify("devflow.demo.localhost", hostCookie)).status, 200);

  // ending the session kills both the portal cookie and the host cookie
  await post("/api/demo/end", "", { headers: { cookie } });
  assert.equal((await verify("devflow.demo.localhost", hostCookie)).status, 302);
  assert.equal((await enter("devflow.demo.localhost", token)).status, 410);
});

test("launch page opens the product through the portal, not by a direct link", async () => {
  const start = await post("/api/demo/start", form({ product: "agentcanvas" }));
  const html = await (await get("/demo/agentcanvas?started=1", { headers: { cookie: cookieOf(start) } })).text();
  assert.match(html, /href="\/api\/demo\/open\?product=agentcanvas"/);
  assert.doesNotMatch(html, /hydrat/i);
});

test("start-up compaction drops finished sessions and keeps live ones", () => {
  const lines = fs.readFileSync(path.join(dataDir, "sessions.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(lines.filter((l) => l.id === "old1").length, 0, "expired session and its marker are gone");
  assert.equal(lines.filter((l) => l.id === "live1").length, 2, "a live session keeps its record and ended marker");
});

test("product pages show a real screenshot when one exists", async () => {
  const html = await (await get("/products/devflow")).text();
  assert.match(html, /<img[^>]+src="\/screens\/devflow\.webp"[^>]+alt="[^"]{20,}"/);
  const img = await get("/screens/devflow.webp");
  assert.equal(img.status, 200);
  assert.equal(img.headers.get("content-type"), "image/webp");
  await img.arrayBuffer();
});

test("a session can be extended once, and not while the product is full", async () => {
  const verify = (cookie) =>
    get("/api/demo/verify", { headers: { "x-forwarded-host": "devflow.demo.localhost", "x-forwarded-uri": "/", accept: "text/html", cookie } });
  const extend = (cookie) => post("/api/demo/extend", "", cookie ? { headers: { cookie } } : {});

  assert.equal((await extend()).status, 401, "no session, nothing to extend");

  // Free the seats earlier tests left behind.
  for (const p of ["devflow", "agentcanvas", "matura"]) {
    const c = cookieOf(await post("/api/demo/start", form({ product: p })));
    if (c) await post("/api/demo/end", "", { headers: { cookie: c } });
  }
  const a = cookieOf(await post("/api/demo/start", form({ product: "devflow" })));
  assert.ok(a, "session started");
  const before = Number((await verify(a)).headers.get("x-demo-expires"));

  // A second visitor takes the last seat (the cap is 2): A may not extend.
  const b = cookieOf(await post("/api/demo/start", form({ product: "devflow" })));
  const full = await extend(a);
  assert.equal(full.status, 409);
  assert.match((await full.json()).error, /Every seat is in use/);
  await post("/api/demo/end", "", { headers: { cookie: b } });

  const ok = await extend(a);
  assert.equal(ok.status, 200);
  const { exp, minutes } = await ok.json();
  assert.equal(exp, before + minutes * 60);
  assert.equal(Number((await verify(a)).headers.get("x-demo-expires")), exp, "the gateway sees the new end time");

  const second = await extend(a);
  assert.equal(second.status, 409);
  assert.match((await second.json()).error, /already been extended/);

  // The launch page now shows the extended end time and no longer offers more.
  const html = await (await get("/demo/devflow", { headers: { cookie: a } })).text();
  assert.match(html, new RegExp(`&quot;exp&quot;:${exp}`));
  assert.match(html, /&quot;extended&quot;:true/);

  await post("/api/demo/end", "", { headers: { cookie: a } });
  assert.equal((await extend(a)).status, 401, "an ended session cannot be extended");
});
