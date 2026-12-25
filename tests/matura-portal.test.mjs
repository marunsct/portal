// The signed-in page /apps and its sign-in with Matura (src/lib/matura.ts, src/lib/session.ts).
// A stub of Matura's identity provider and Portal API runs in this process with a generated RSA key; no Matura,
// Keycloak or container is needed. Run with `npm test` (builds first).
//
// The browser's address for the provider (MATURA_ISSUER) is a closed port, and the server reaches the stub only by
// MATURA_ISSUER_INTERNAL: every server-side call proves that endpoints are mapped to the internal address.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign, createHmac } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import http from "node:http";

const root = path.resolve(import.meta.dirname, "..");
const CLIENT_ID = "matura-portal-0192b7a4-6000-7000-8000-000000000001";
const CLIENT_SECRET = `stub-client-secret-${randomBytes(12).toString("hex")}`;
const SESSION_SECRET = `stub-portal-session-secret-${randomBytes(16).toString("hex")}`;

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
const rand = () => randomBytes(18).toString("base64url");

// ---- the stub: identity provider (realms "matura", "evil", "liar") and Matura's Portal API --------------------------

const key = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otherKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ecKey = generateKeyPairSync("ec", { namedCurve: "P-256" });
const stub = {
  port: 0,
  closed: 0, // the browser-facing port: nothing listens there
  codes: new Map(),
  access: new Map(),
  refresh: new Map(),
  issued: [], // every token and code, to look for in the logs
  calls: [],
  mode: {},
  apps: [],
};
const publicIssuer = (realm = "matura") => `http://localhost:${stub.closed}/realms/${realm}`;
const internalIssuer = (realm = "matura") => `http://127.0.0.1:${stub.port}/realms/${realm}`;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");

function jwt(header, payload, signer = key.privateKey) {
  const data = `${b64(header)}.${b64(payload)}`;
  if (header.alg === "none") return `${data}.`;
  if (header.alg === "HS256") return `${data}.${createHmac("sha256", key.publicKey.export({ format: "pem", type: "spki" })).update(data).digest("base64url")}`;
  if (header.alg === "ES256") return `${data}.${cryptoSign("sha256", Buffer.from(data), { key: signer, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
  return `${data}.${cryptoSign("sha256", Buffer.from(data), signer).toString("base64url")}`;
}

/** An ID token as Keycloak makes it; `o` overrides the header (alg, kid), the signer and any claim. */
function idToken(sub, o = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: o.alg ?? "RS256", kid: o.kid ?? "k1", typ: "JWT" };
  const claims = {
    iss: publicIssuer(),
    aud: CLIENT_ID,
    azp: CLIENT_ID,
    sub,
    typ: "ID",
    exp: now + 300,
    iat: now,
    name: o.name ?? `Person ${sub}`,
    email: `${sub}@example.test`,
    ...(o.nonce !== undefined ? { nonce: o.nonce } : {}),
    ...(o.claims ?? {}),
  };
  for (const [k, v] of Object.entries(o.claims ?? {})) if (v === undefined) delete claims[k];
  return jwt(header, claims, o.signer);
}

function issue(sub, id) {
  const at = `at-${rand()}`;
  const rt = `rt-${rand()}`;
  stub.access.set(at, { sub, valid: true });
  stub.refresh.set(rt, { sub, valid: true });
  stub.issued.push(at, rt, id);
  return { access_token: at, token_type: "Bearer", expires_in: stub.mode.accessLife ?? 300, refresh_token: rt, refresh_expires_in: 1800, ...(id ? { id_token: id } : {}) };
}

function basicOk(req) {
  const m = /^Basic (.+)$/.exec(req.headers.authorization ?? "");
  if (!m) return false;
  const [id, secret] = Buffer.from(m[1], "base64").toString().split(":").map((s) => decodeURIComponent(s.replace(/\+/g, " ")));
  return id === CLIENT_ID && secret === CLIENT_SECRET;
}

function tokenEndpoint(req, form, send) {
  if (!basicOk(req)) return send(401, { error: "invalid_client" });
  const grant = form.get("grant_type");
  if (grant === "authorization_code") {
    const code = form.get("code");
    const c = stub.codes.get(code);
    stub.codes.delete(code); // single use
    if (!c) return send(400, { error: "invalid_grant" });
    if (form.get("redirect_uri") !== c.redirectUri) return send(400, { error: "invalid_grant", error_description: "redirect_uri" });
    if (createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") !== c.challenge)
      return send(400, { error: "invalid_grant", error_description: "PKCE verification failed" });
    if (c.refuse) return send(403, { error: "access_denied", error_description: c.refuse });
    return send(200, issue(c.sub, c.noIdToken ? undefined : idToken(c.sub, { nonce: c.nonce, ...c.id })));
  }
  if (grant === "refresh_token") {
    if (stub.mode.refresh === "refuse") return send(403, { error: "access_denied", error_description: "not_a_member" });
    const r = stub.refresh.get(form.get("refresh_token"));
    if (!r || !r.valid || stub.mode.refresh === "invalid") return send(400, { error: "invalid_grant" });
    r.valid = false; // rotated
    return send(200, issue(r.sub, idToken(r.sub, stub.mode.refreshId ?? {})));
  }
  return send(400, { error: "unsupported_grant_type" });
}

function portalApi(req, url, send) {
  const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
  const a = stub.access.get(token);
  if (stub.mode.api401Once) {
    stub.mode.api401Once = false;
    return send(401, { title: "invalid access token" });
  }
  if (!a || !a.valid) return send(401, { title: "invalid access token" });
  if (stub.mode.api === "notmember") return send(404, { title: "not found" });
  if (url.pathname === "/v1/portal/demo")
    return send(200, {
      organisation: { id: "0192b7a4-6000-7000-8000-000000000001", slug: "demo", name: "Demo Organisation", logo: "data:image/png;base64,iVBORw0KGgo=", accent: "#1f8a5c", welcome: "Welcome to Demo.", support_url: "mailto:help@example.test" },
      me: { id: "u", name: `Matura name of ${a.sub}`, email: `${a.sub}@example.test`, tenant_role: "member" },
      portal: { mode: "external", url: "http://www.localhost/apps" },
      links: { account: "http://localhost:6001/portal/o/demo/account", organisations: "http://localhost:6001/portal/organisations" },
    });
  if (url.pathname === "/v1/portal/demo/apps") return send(200, { items: stub.apps });
  return send(404, { title: "not found" });
}

function stubHandler(req, res) {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const url = new URL(req.url, "http://stub");
    const form = new URLSearchParams(body);
    stub.calls.push({ method: req.method, path: url.pathname, form: Object.fromEntries(form), basic: basicOk(req) });
    const send = (status, o) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(o === undefined ? "" : JSON.stringify(o));
    };
    const m = /^\/realms\/(matura|evil|liar)(\/.*)$/.exec(url.pathname);
    if (m) {
      const [, realm, rest] = m;
      const pub = publicIssuer(realm);
      if (rest === "/.well-known/openid-configuration")
        return send(200, {
          issuer: realm === "liar" ? "http://localhost:1/realms/somewhere-else" : pub,
          authorization_endpoint: `${pub}/protocol/openid-connect/auth`,
          // the evil realm asks for the client's secret at an address outside the issuer
          token_endpoint: realm === "evil" ? `http://127.0.0.1:${stub.port}/steal/token` : `${pub}/protocol/openid-connect/token`,
          jwks_uri: `${pub}/protocol/openid-connect/certs`,
          end_session_endpoint: `${pub}/protocol/openid-connect/logout`,
        });
      if (rest === "/protocol/openid-connect/certs")
        return send(200, {
          keys: [
            { ...key.publicKey.export({ format: "jwk" }), kid: "k1", use: "sig", alg: "RS256" },
            { ...ecKey.publicKey.export({ format: "jwk" }), kid: "e1", use: "sig", alg: "ES256" },
            { kty: "oct", kid: "h1", k: "c2VjcmV0" },
          ],
        });
      if (rest === "/protocol/openid-connect/token" && req.method === "POST") return tokenEndpoint(req, form, send);
      if (rest === "/protocol/openid-connect/logout" && req.method === "POST") {
        if (stub.mode.logout === "fail") return send(500, { error: "server_error" });
        if (!basicOk(req)) return send(401, { error: "invalid_client" });
        const r = stub.refresh.get(form.get("refresh_token"));
        if (!r) return send(400, { error: "invalid_grant" });
        for (const v of stub.refresh.values()) if (v.sub === r.sub) v.valid = false;
        for (const v of stub.access.values()) if (v.sub === r.sub) v.valid = false;
        res.writeHead(204);
        return res.end();
      }
    }
    if (url.pathname.startsWith("/v1/portal/")) return portalApi(req, url, send);
    send(404, { error: "not_found" });
  });
}

// ---- the portal's server ----------------------------------------------------------------------------------------

const servers = [];
async function startServer(extra) {
  const port = extra.PORT ?? String(await freePort());
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "portal-matura-test-"));
  const output = [];
  const env = {
    PATH: process.env.PATH,
    PORT: String(port),
    HOSTNAME: "127.0.0.1",
    NODE_ENV: "production",
    DATA_DIR: dataDir,
    DEMO_SESSION_SECRET: "test-secret-".padEnd(40, "x"),
    PUBLIC_DOMAIN: "localhost",
    DEMO_ZONE: "demo.localhost",
    DEVFLOW_UPSTREAM: "http://127.0.0.1:9",
    AGENTCANVAS_UPSTREAM: "http://127.0.0.1:9",
    MATURA_UPSTREAM: "http://127.0.0.1:9",
    ...extra,
  };
  const proc = spawn("node", ["dist/server.js"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  proc.stdout.on("data", (d) => output.push(String(d)));
  proc.stderr.on("data", (d) => output.push(String(d)));
  await new Promise((resolve, reject) => {
    proc.stdout.on("data", (d) => String(d).includes("listening") && resolve());
    proc.on("exit", (c) => reject(new Error(`server exited early (${c}): ${output.join("")}`)));
  });
  const s = { base: `http://127.0.0.1:${port}`, proc, output, dataDir };
  servers.push(s);
  return s;
}

const maturaEnv = (base, realm = "matura", more = {}) => ({
  MATURA_PORTAL_CLIENT_ID: CLIENT_ID,
  MATURA_PORTAL_CLIENT_SECRET: CLIENT_SECRET,
  MATURA_ORGANISATION: "demo",
  MATURA_ISSUER: publicIssuer(realm),
  MATURA_ISSUER_INTERNAL: internalIssuer(realm),
  MATURA_API_URL: `http://127.0.0.1:${stub.port}`,
  PORTAL_SESSION_SECRET: SESSION_SECRET,
  ...(base ? { PORTAL_PUBLIC_URL: base } : {}),
  ...more,
});

let srv; // the main server, integration on
let stubServer;
const get = (p, init = {}) => fetch(srv.base + p, { redirect: "manual", ...init });
const setCookies = (res) => res.headers.getSetCookie();
const cookieNamed = (res, name) => setCookies(res).find((c) => c.startsWith(`${name}=`));
const pair = (c) => c.split(";")[0];
const tokenCalls = () => stub.calls.filter((c) => c.path.endsWith("/token")).length;
const secrets = []; // session ids and codes, to look for in the logs

before(async () => {
  stub.closed = await freePort();
  stubServer = http.createServer(stubHandler);
  await new Promise((r) => stubServer.listen(0, "127.0.0.1", r));
  stub.port = stubServer.address().port;
  const port = await freePort();
  // the main server's public address is where the tests reach it
  srv = await startServer({ ...maturaEnv(`http://127.0.0.1:${port}`), PORT: String(port) });
});

after(() => {
  for (const s of servers) {
    s.proc.kill();
    fs.rmSync(s.dataDir, { recursive: true, force: true });
  }
  stubServer?.close();
});

/** The browser's first leg: /auth/sign-in, then what the provider received. */
async function startFlow(s = srv) {
  const res = await fetch(s.base + "/auth/sign-in", { redirect: "manual" });
  assert.equal(res.status, 302);
  const loc = new URL(res.headers.get("location"));
  const flow = cookieNamed(res, "ownkern_portal_flow");
  assert.ok(flow, "flow cookie set");
  return { res, loc, params: Object.fromEntries(loc.searchParams), flow: pair(flow) };
}

/** The provider's answer: a code bound to the request's challenge, redirect URI and nonce. */
async function finish(f, code = {}, query = {}) {
  const c = `code-${rand()}`;
  secrets.push(c);
  stub.codes.set(c, { challenge: f.params.code_challenge, redirectUri: f.params.redirect_uri, nonce: f.params.nonce, sub: "alice", ...code });
  const q = new URLSearchParams({ code: c, state: f.params.state, iss: publicIssuer(), session_state: "x", ...query });
  return get(`/auth/callback?${q}`, { headers: { cookie: f.flow } });
}

async function signIn(sub = "alice", code = {}) {
  const f = await startFlow();
  const res = await finish(f, { sub, ...code });
  assert.equal(res.status, 303, `callback answered ${res.status}`);
  const c = cookieNamed(res, "ownkern_portal");
  assert.ok(c, "session cookie set");
  secrets.push(pair(c).split("=")[1]);
  return pair(c);
}

/** The reason of the first callback event the server logged after output[seen]. */
async function loggedReason(s, seen) {
  for (let i = 0; i < 50; i++) {
    for (const chunk of s.output.slice(seen))
      for (const line of chunk.split("\n")) {
        if (!line.includes("matura_portal_callback")) continue;
        return JSON.parse(line).reason;
      }
    await new Promise((r) => setTimeout(r, 10));
  }
  return undefined;
}

const csrfOf = (html) => /&quot;csrf&quot;:&quot;([A-Za-z0-9_-]+)&quot;/.exec(html)?.[1];

function reset() {
  stub.mode = {};
  stub.apps = [
    { app: "agentcanvas", name: "AgentCanvas", description: "Agents on a canvas", icon: "data:image/svg+xml;base64,PHN2Zy8+", url: "http://localhost:7777/?matura_tenant=demo", roles: ["admin"], state: "ready" },
    { app: "notes", name: "Notes", url: "http://localhost:7000/", roles: ["writer"], state: "pending" },
    { app: "evil", name: "Evil", icon: "data:text/html;base64,PHNjcmlwdD4=", url: "javascript:alert(1)", roles: [], state: "ready" },
  ];
}

// ---- off -----------------------------------------------------------------------------------------------------

test("off: without MATURA_PORTAL_CLIENT_ID nothing of it exists", async () => {
  const off = await startServer({});
  for (const p of ["/apps", "/auth/sign-in", "/auth/callback", "/api/portal/apps"]) assert.equal((await fetch(off.base + p)).status, 404, p);
  assert.equal((await fetch(off.base + "/auth/sign-out", { method: "POST" })).status, 404);
  const html = await (await fetch(off.base + "/")).text();
  assert.doesNotMatch(html, /href="\/apps"/);
  assert.doesNotMatch(html, /&quot;apps&quot;/);
});

test("off: a misconfigured integration stays off and names the settings, never their values", async () => {
  const bad = await startServer({ ...maturaEnv("http://127.0.0.1:1"), MATURA_PORTAL_CLIENT_SECRET: "" });
  assert.equal((await fetch(bad.base + "/apps")).status, 404);
  assert.match(bad.output.join(""), /MATURA_PORTAL_CLIENT_SECRET is not set/);
  const same = await startServer({ ...maturaEnv("http://127.0.0.1:1"), PORTAL_SESSION_SECRET: "test-secret-".padEnd(40, "x") });
  assert.equal((await fetch(same.base + "/apps")).status, 404);
  assert.match(same.output.join(""), /PORTAL_SESSION_SECRET must differ from DEMO_SESSION_SECRET/);
  const plain = await startServer({ ...maturaEnv("http://www.example.com"), MATURA_ISSUER: "http://id.example.com/realms/matura" });
  assert.equal((await fetch(plain.base + "/apps")).status, 404);
  assert.match(plain.output.join(""), /MATURA_ISSUER must use https/);
  assert.match(plain.output.join(""), /PORTAL_PUBLIC_URL must use https/);
  for (const s of [bad, same, plain]) assert.doesNotMatch(s.output.join(""), new RegExp(CLIENT_SECRET));
});

// ---- signed out ------------------------------------------------------------------------------------------------

test("signed out: /apps is a page with a sign-in link, never cached, never indexed; the nav links it", async () => {
  reset();
  const res = await get("/apps");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("x-robots-tag"), "noindex");
  assert.match(res.headers.get("content-security-policy"), /form-action 'self'/);
  assert.match(res.headers.get("content-security-policy"), /connect-src 'self'/);
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  const html = await res.text();
  assert.match(html, /href="\/auth\/sign-in"/);
  assert.match(html, /<meta name="robots" content="noindex">/);
  assert.match(html, /href="\/apps"[^>]*>My apps</);
  const sitemap = await (await get("/sitemap.xml")).text();
  assert.doesNotMatch(sitemap, /\/apps|\/auth/);
});

// ---- sign-in ---------------------------------------------------------------------------------------------------

test("sign-in: code with PKCE (S256), state and nonce; the flow cookie is encrypted, HttpOnly, Lax, /auth, ten minutes", async () => {
  reset();
  const f = await startFlow();
  assert.equal(f.loc.origin + f.loc.pathname, `${publicIssuer()}/protocol/openid-connect/auth`, "the browser goes to the public issuer");
  assert.equal(f.params.response_type, "code");
  assert.equal(f.params.client_id, CLIENT_ID);
  assert.equal(f.params.redirect_uri, `${srv.base}/auth/callback`);
  assert.match(f.params.scope, /\bopenid\b/);
  assert.equal(f.params.code_challenge_method, "S256");
  assert.match(f.params.code_challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.match(f.params.state, /^[A-Za-z0-9_-]{43}$/);
  assert.match(f.params.nonce, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(f.params.state, f.params.nonce);
  assert.equal(f.res.headers.get("cache-control"), "no-store");
  const raw = cookieNamed(f.res, "ownkern_portal_flow");
  assert.match(raw, /; Path=\/auth(;|$)/);
  assert.match(raw, /; HttpOnly/);
  assert.match(raw, /; SameSite=Lax/);
  assert.match(raw, /; Max-Age=600/);
  assert.doesNotMatch(raw, /Domain=|Secure/i);
  assert.ok(!raw.includes(f.params.state) && !raw.includes(f.params.nonce), "state and nonce are not readable in the cookie");
  // a second sign-in gets fresh values
  const g = await startFlow();
  assert.notEqual(g.params.state, f.params.state);
  assert.notEqual(g.params.code_challenge, f.params.code_challenge);
});

test("sign-in: neither the Host header nor parameters change where the sign-in returns", async () => {
  const res = await get("/auth/sign-in?redirect_uri=https%3A%2F%2Fevil.example%2Fcb&return=https%3A%2F%2Fevil.example", {
    headers: { "x-forwarded-host": "evil.example", "x-forwarded-proto": "https" },
  });
  const loc = new URL(res.headers.get("location"));
  assert.equal(loc.searchParams.get("redirect_uri"), `${srv.base}/auth/callback`);
  assert.equal(loc.searchParams.getAll("redirect_uri").length, 1);
});

test("round trip: the code is exchanged with the secret and verifier, and /apps shows the organisation and the tiles", async () => {
  reset();
  const before = stub.calls.length;
  const f = await startFlow();
  const res = await finish(f);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/apps");
  assert.equal(res.headers.get("cache-control"), "no-store");
  const session = cookieNamed(res, "ownkern_portal");
  assert.match(session, /^ownkern_portal=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+$/);
  assert.match(cookieNamed(res, "ownkern_portal_flow"), /Max-Age=0/, "the flow cookie is cleared");
  secrets.push(pair(session).split("=")[1]);

  const exchange = stub.calls.slice(before).find((c) => c.path.endsWith("/token"));
  assert.ok(exchange.basic, "client secret sent with HTTP Basic");
  assert.equal(exchange.form.grant_type, "authorization_code");
  assert.equal(exchange.form.redirect_uri, `${srv.base}/auth/callback`);
  assert.match(exchange.form.code_verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(exchange.form.client_secret, undefined, "the secret is not in the body");

  const page = await get("/apps", { headers: { cookie: pair(session) } });
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("cache-control"), "no-store");
  const html = await page.text();
  assert.match(html, /<h1[^>]*>Demo Organisation<\/h1>/);
  assert.match(html, /Welcome to Demo\./);
  assert.match(html, /<img src="data:image\/png;base64,iVBORw0KGgo="/);
  assert.match(html, /Signed in as <!-- -->Matura name of alice/);
  assert.match(html, /href="http:\/\/localhost:6001\/portal\/o\/demo\/account"/);
  assert.match(html, /href="http:\/\/localhost:7777\/\?matura_tenant=demo" rel="noopener noreferrer"/);
  assert.match(html, />AgentCanvas</);
  assert.match(html, />admin</);
  assert.match(html, /Being set up/);
  assert.doesNotMatch(html, /href="http:\/\/localhost:7000\/"/, "an app being set up has no link");
  assert.doesNotMatch(html, /javascript:/, "no script address");
  assert.doesNotMatch(html, /data:text\/html/, "no image that is not an image");
  for (const t of stub.issued) assert.ok(!html.includes(t), "no token in the page");
  assert.match(html, /&quot;csrf&quot;:&quot;[A-Za-z0-9_-]{43}&quot;/);
  assert.doesNotMatch(html, /Manage organisation/, "a member is not offered the admin pages");

  const json = await get("/api/portal/apps", { headers: { cookie: pair(session) } });
  assert.equal(json.status, 200);
  assert.equal(json.headers.get("cache-control"), "no-store");
  assert.equal(json.headers.get("access-control-allow-origin"), null);
  const { items } = await json.json();
  assert.deepEqual(items.map((i) => [i.app, i.ready, i.url ?? null]), [
    ["agentcanvas", true, "http://localhost:7777/?matura_tenant=demo"],
    ["notes", false, null],
    ["evil", true, null],
  ]);
  assert.equal(items[2].icon, undefined);
  assert.equal((await get("/api/portal/apps")).status, 401);
  assert.equal((await get("/api/portal/apps", { headers: { cookie: pair(session), "sec-fetch-site": "cross-site" } })).status, 403);
});

test("no caching: two people get their own page; a session cookie from elsewhere is not shared", async () => {
  reset();
  const a = await signIn("alice");
  const b = await signIn("bob");
  const ha = await (await get("/apps", { headers: { cookie: a } })).text();
  const hb = await (await get("/apps", { headers: { cookie: b } })).text();
  assert.match(ha, /Matura name of alice/);
  assert.match(hb, /Matura name of bob/);
  assert.doesNotMatch(hb, /alice/);
  assert.notEqual(csrfOf(ha), csrfOf(hb));
});

// ---- refusals at the callback ------------------------------------------------------------------------------------

test("callback refused: no flow cookie, another state, a tampered cookie, a replay; no code is exchanged", async () => {
  reset();
  const f = await startFlow();
  const n = tokenCalls();
  let seen = srv.output.length;
  const noCookie = await get(`/auth/callback?code=x&state=${f.params.state}`);
  assert.equal(noCookie.status, 400);
  assert.match(await noCookie.text(), /This sign-in has expired/);
  assert.equal(await loggedReason(srv, seen), "flow_missing");
  seen = srv.output.length;
  const other = await get(`/auth/callback?code=x&state=${rand()}`, { headers: { cookie: f.flow } });
  assert.equal(other.status, 400);
  assert.equal(await loggedReason(srv, seen), "state_mismatch");
  const [name, value] = f.flow.split("=");
  const flipped = value.slice(0, 20) + (value[20] === "A" ? "B" : "A") + value.slice(21);
  assert.equal((await get(`/auth/callback?code=x&state=${f.params.state}`, { headers: { cookie: `${name}=${flipped}` } })).status, 400);
  const forged = `${name}=${Buffer.from(JSON.stringify({ state: "s", nonce: "n", verifier: "v", exp: Date.now() + 60000 })).toString("base64url")}`;
  assert.equal((await get(`/auth/callback?code=x&state=s`, { headers: { cookie: forged } })).status, 400);
  assert.equal(tokenCalls(), n, "nothing was sent to the token endpoint");
  for (const r of [noCookie, other]) assert.equal(cookieNamed(r, "ownkern_portal"), undefined);

  const g = await startFlow();
  const ok = await finish(g);
  assert.equal(ok.status, 303);
  const n2 = tokenCalls();
  seen = srv.output.length;
  const replay = await get(`/auth/callback${new URL(ok.url).search}`, { headers: { cookie: g.flow } });
  assert.equal(replay.status, 400, "the same state is not accepted twice");
  assert.equal(await loggedReason(srv, seen), "state_replayed");
  assert.equal(tokenCalls(), n2, "a replayed answer is not exchanged");
});

test("callback refused: an issuer in the answer that is not Matura's (mix-up)", async () => {
  const f = await startFlow();
  const n = tokenCalls();
  const seen = srv.output.length;
  const res = await finish(f, {}, { iss: "https://evil.example/realms/matura" });
  assert.equal(res.status, 400);
  assert.equal(await loggedReason(srv, seen), "issuer_mismatch");
  assert.equal(tokenCalls(), n);
  assert.equal(cookieNamed(res, "ownkern_portal"), undefined);
});

test("callback refused by Matura: not a member, in the answer or at the token endpoint; no session", async () => {
  reset();
  const f = await startFlow();
  const viaRedirect = await finish(f, {}, { error: "access_denied", error_description: "not_a_member" });
  assert.equal(viaRedirect.status, 403);
  const html = await viaRedirect.text();
  assert.match(html, /You are not a member of this organisation/);
  // without a session, sign-out is the provider's own page: client id and return address, never a token
  const out = /href="(http:\/\/localhost:\d+\/realms\/matura\/protocol\/openid-connect\/logout[^"]*)"/.exec(html)?.[1];
  assert.ok(out, "a link to Matura's sign-out");
  const u = new URL(out.replace(/&amp;/g, "&"));
  assert.equal(u.searchParams.get("client_id"), CLIENT_ID);
  assert.equal(u.searchParams.get("post_logout_redirect_uri"), `${srv.base}/`);
  assert.equal(u.searchParams.get("id_token_hint"), null);
  assert.equal(cookieNamed(viaRedirect, "ownkern_portal"), undefined);

  const g = await startFlow();
  const viaToken = await finish(g, { refuse: "not_a_member" });
  assert.equal(viaToken.status, 403);
  assert.match(await viaToken.text(), /You are not a member of this organisation/);
  assert.equal(cookieNamed(viaToken, "ownkern_portal"), undefined);

  const h = await startFlow();
  const mfa = await finish(h, { refuse: "mfa_required" });
  assert.equal(mfa.status, 403);
  assert.match(await mfa.text(), /href="\/auth\/sign-in\?second_factor=1"/);
  const again = await get("/auth/sign-in?second_factor=1");
  assert.equal(new URL(again.headers.get("location")).searchParams.get("acr_values"), "2");

  const k = await startFlow();
  const odd = await finish(k, {}, { error: "access_denied", error_description: "<script>alert(1)</script>" });
  const oddHtml = await odd.text();
  assert.doesNotMatch(oddHtml, /<script>alert/);
  assert.match(oddHtml, /access_denied/);
});

test("callback refused: the ID token's nonce, signature, issuer, audience, time, algorithm and key are checked", async () => {
  reset();
  const cases = {
    "another nonce": [{ id: { nonce: "not-the-one" } }, "id_token_nonce"],
    "no nonce": [{ id: { nonce: undefined } }, "id_token_nonce"],
    "signed by another key": [{ id: { signer: otherKey.privateKey } }, "id_token_signature"],
    "another issuer": [{ id: { claims: { iss: "http://localhost:1/realms/matura" } } }, "id_token_issuer"],
    "another audience": [{ id: { claims: { aud: "someone-else", azp: "someone-else" } } }, "id_token_audience"],
    "several audiences, another party": [{ id: { claims: { aud: [CLIENT_ID, "other"], azp: "other" } } }, "id_token_azp"],
    expired: [{ id: { claims: { exp: Math.floor(Date.now() / 1000) - 3600 } } }, "id_token_expired"],
    "issued in the future": [{ id: { claims: { iat: Math.floor(Date.now() / 1000) + 3600 } } }, "id_token_iat"],
    "alg none": [{ id: { alg: "none" } }, "id_token_algorithm"],
    "HMAC with the public key": [{ id: { alg: "HS256" } }, "id_token_algorithm"],
    "an unknown key id": [{ id: { kid: "nope" } }, "id_token_unknown_key"],
    "an RSA token naming the EC key": [{ id: { kid: "e1" } }, "id_token_unknown_key"],
    "an access token, not an ID token": [{ id: { claims: { typ: "Bearer" } } }, "id_token_type"],
    "no ID token": [{ noIdToken: true }, "no_id_token"],
  };
  for (const [what, [c, reason]] of Object.entries(cases)) {
    const f = await startFlow();
    const seen = srv.output.length;
    const res = await finish(f, c.id ? { id: { nonce: f.params.nonce, ...c.id } } : c);
    assert.ok([400, 502].includes(res.status), `${what}: ${res.status}`);
    assert.equal(cookieNamed(res, "ownkern_portal"), undefined, `${what}: no session`);
    assert.equal(await loggedReason(srv, seen), reason, what);
  }
  // an ES256 token by the provider's EC key is accepted (the algorithm follows the key)
  const f = await startFlow();
  const ok = await finish(f, { id: { nonce: f.params.nonce, alg: "ES256", kid: "e1", signer: ecKey.privateKey } });
  assert.equal(ok.status, 303);
});

test("a provider whose metadata names another issuer, or a token endpoint outside the issuer, gets no secret", async () => {
  for (const realm of ["evil", "liar"]) {
    const port = await freePort();
    const s = await startServer({ ...maturaEnv(`http://127.0.0.1:${port}`, realm), PORT: String(port) });
    const res = await fetch(s.base + "/auth/sign-in", { redirect: "manual" });
    assert.equal(res.status, 503, realm);
    assert.match(s.output.join(""), realm === "evil" ? /provider_endpoint_outside_issuer/ : /provider_issuer_mismatch/);
  }
  assert.equal(stub.calls.filter((c) => c.path.startsWith("/steal")).length, 0);
});

// ---- the session ------------------------------------------------------------------------------------------------

test("refresh: an access token about to expire is refreshed on the server before Matura is called", async () => {
  reset();
  stub.mode.accessLife = 1;
  const cookie = await signIn("carol");
  stub.mode.accessLife = 300;
  const refreshes = () => stub.calls.filter((c) => c.path.endsWith("/token") && c.form.grant_type === "refresh_token");
  const n = refreshes().length;
  const res = await get("/apps", { headers: { cookie } });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Matura name of carol/);
  assert.equal(refreshes().length, n + 1);
  assert.ok(refreshes().at(-1).basic, "the refresh is authenticated with the client secret");
  // and a 401 from Matura is answered with one refresh and a retry
  stub.mode.api401Once = true;
  assert.equal((await get("/apps", { headers: { cookie } })).status, 200);
  assert.equal(refreshes().length, n + 2);
});

test("refresh: a refreshed ID token for another person ends the session", async () => {
  reset();
  stub.mode.accessLife = 1;
  const cookie = await signIn("dave");
  stub.mode.refreshId = { name: "x", claims: { sub: "mallory" } };
  const res = await get("/apps", { headers: { cookie } });
  assert.match(await res.text(), /Your session has ended/);
  assert.match(cookieNamed(res, "ownkern_portal"), /Max-Age=0/);
});

test("expired session: a refresh the provider refuses ends it; the old cookie then starts a new sign-in", async () => {
  reset();
  stub.mode.accessLife = 1;
  const cookie = await signIn("erin");
  stub.mode.refresh = "invalid";
  const res = await get("/apps", { headers: { cookie } });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Your session has ended/);
  assert.match(cookieNamed(res, "ownkern_portal"), /Max-Age=0/);
  const again = await get("/apps", { headers: { cookie } });
  assert.equal(again.status, 302);
  assert.equal(again.headers.get("location"), "/auth/sign-in");
  assert.equal((await get("/api/portal/apps", { headers: { cookie } })).status, 401);
});

test("removed from the organisation: Matura refuses the refresh, or answers 404; the page says so", async () => {
  reset();
  stub.mode.accessLife = 1;
  const cookie = await signIn("frank");
  stub.mode.refresh = "refuse";
  const res = await get("/apps", { headers: { cookie } });
  assert.equal(res.status, 403);
  assert.match(await res.text(), /You are not a member of this organisation/);

  reset();
  const other = await signIn("grace");
  stub.mode.api = "notmember";
  const nm = await get("/apps", { headers: { cookie: other } });
  assert.equal(nm.status, 403);
  const html = await nm.text();
  assert.match(html, /You are not a member of this organisation/);
  assert.match(html, /data-island="SignOutButton"/, "signed in: the sign-out post is offered");
  assert.equal((await get("/api/portal/apps", { headers: { cookie: other } })).status, 403);
});

test("a session cookie this server does not hold, or two of them, starts a new sign-in", async () => {
  reset();
  const unknown = await get("/apps", { headers: { cookie: `ownkern_portal=${rand()}${rand()}`.slice(0, 16 + 43) } });
  assert.equal(unknown.status, 302);
  assert.equal(unknown.headers.get("location"), "/auth/sign-in");
  assert.match(cookieNamed(unknown, "ownkern_portal"), /Max-Age=0/);
  const malformed = await get("/apps", { headers: { cookie: "ownkern_portal=../../etc" } });
  assert.equal(malformed.status, 302);
  const good = await signIn("heidi");
  const planted = `ownkern_portal=${"A".repeat(43)}`;
  for (const cookie of [`${good}; ${planted}`, `${planted}; ${good}`]) {
    const twice = await get("/apps", { headers: { cookie } });
    assert.equal(twice.status, 302, "a planted second cookie is not taken as either");
  }
  assert.equal((await get("/apps", { headers: { cookie: good } })).status, 200);
});

test("a new sign-in ends the session the browser brought (no fixation)", async () => {
  reset();
  const old = await signIn("ivan");
  const g = await startFlow();
  const c = `code-${rand()}`;
  secrets.push(c);
  // the browser sends its old session cookie along with the flow
  stub.codes.set(c, { challenge: g.params.code_challenge, redirectUri: g.params.redirect_uri, nonce: g.params.nonce, sub: "ivan" });
  const next = await get(`/auth/callback?code=${c}&state=${g.params.state}`, { headers: { cookie: `${g.flow}; ${old}` } });
  assert.equal(next.status, 303);
  assert.notEqual(pair(cookieNamed(next, "ownkern_portal")), old);
  assert.equal((await get("/apps", { headers: { cookie: old } })).status, 302, "the old session is gone");
});

// ---- sign-out ---------------------------------------------------------------------------------------------------

test("sign-out: refused without the session's token or from another site; then ends the session here and at the provider", async () => {
  reset();
  const cookie = await signIn("judy");
  const html = await (await get("/apps", { headers: { cookie } })).text();
  const csrf = csrfOf(html);
  const post = (headers, body) => fetch(srv.base + "/auth/sign-out", { method: "POST", redirect: "manual", headers: { cookie, ...headers }, body });

  assert.equal((await post({ accept: "application/json" })).status, 403, "no token");
  assert.equal((await post({ "x-csrf-token": "wrong" })).status, 403, "wrong token");
  assert.equal((await post({ "x-csrf-token": csrf, origin: "https://evil.example" })).status, 403, "another origin");
  assert.equal((await post({ "x-csrf-token": csrf, "sec-fetch-site": "cross-site" })).status, 403, "cross-site");
  assert.equal((await post({ "x-csrf-token": csrf, "sec-fetch-site": "same-site" })).status, 403, "a sibling host");
  assert.equal((await get("/apps", { headers: { cookie } })).status, 200, "still signed in");
  assert.equal((await get("/auth/sign-out")).status, 405, "never by GET");

  const before = stub.calls.length;
  const res = await post({ "x-csrf-token": csrf, origin: srv.base, "sec-fetch-site": "same-origin" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { location: "/" });
  assert.match(cookieNamed(res, "ownkern_portal"), /Max-Age=0/);
  const logout = stub.calls.slice(before).find((c) => c.path.endsWith("/logout"));
  assert.ok(logout?.basic, "the provider was told from the server, with the client's credentials");
  assert.match(logout.form.refresh_token, /^rt-/);
  assert.equal((await get("/apps", { headers: { cookie } })).status, 302, "the session is gone");
});

test("sign-out: when the provider cannot be told, the browser is sent to its sign-out page, without a token", async () => {
  reset();
  const cookie = await signIn("ken");
  const csrf = csrfOf(await (await get("/apps", { headers: { cookie } })).text());
  stub.mode.logout = "fail";
  const res = await fetch(srv.base + "/auth/sign-out", { method: "POST", headers: { cookie, "x-csrf-token": csrf } });
  const { location } = await res.json();
  const u = new URL(location);
  assert.equal(u.origin + u.pathname, `${publicIssuer()}/protocol/openid-connect/logout`);
  assert.equal(u.searchParams.get("client_id"), CLIENT_ID);
  assert.equal(u.searchParams.get("post_logout_redirect_uri"), `${srv.base}/`);
  assert.equal(u.searchParams.get("id_token_hint"), null);
  for (const t of stub.issued) assert.ok(!location.includes(t));
});

test("sign-out without script: the form posts the token and lands on this site", async () => {
  reset();
  const cookie = await signIn("leo");
  const csrf = csrfOf(await (await get("/apps", { headers: { cookie } })).text());
  const bad = await fetch(srv.base + "/auth/sign-out", { method: "POST", redirect: "manual", headers: { cookie }, body: new URLSearchParams({ csrf: "nope" }) });
  assert.equal(bad.status, 403);
  const res = await fetch(srv.base + "/auth/sign-out", { method: "POST", redirect: "manual", headers: { cookie }, body: new URLSearchParams({ csrf }) });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/");
});

test("on https the cookies are Secure and __Host- prefixed", async () => {
  const port = await freePort();
  const s = await startServer({ ...maturaEnv("https://www.example.test"), PORT: String(port) });
  const res = await fetch(s.base + "/auth/sign-in", { redirect: "manual" });
  assert.equal(res.status, 302);
  assert.equal(new URL(res.headers.get("location")).searchParams.get("redirect_uri"), "https://www.example.test/auth/callback");
  const flow = res.headers.getSetCookie().find((c) => c.startsWith("__Host-ownkern_portal_flow="));
  assert.ok(flow, "__Host- flow cookie");
  assert.match(flow, /; Path=\/;/);
  assert.match(flow, /; Secure/);
  assert.doesNotMatch(flow, /Domain=/i);
  // the cookie without the prefix is not read
  const stale = await fetch(s.base + "/apps", { redirect: "manual", headers: { cookie: `ownkern_portal=${"A".repeat(43)}` } });
  assert.equal(stale.status, 200, "not a session on https");
});

// ---- a demo that needs an account: sign up through Matura, then straight into the demo ----------------------------

test("demo with an account: Start goes to the sign-up link; back here, the sign-in opens the demo", async () => {
  reset();
  const signupLink = "http://localhost:6001/portal/join?code=demo-signup-code";
  const port = await freePort();
  const s = await startServer({ ...maturaEnv(`http://127.0.0.1:${port}`, "matura", { DEMO_SIGNUP_URL_AGENTCANVAS: signupLink }), PORT: String(port) });
  const at = (p, init = {}) => fetch(s.base + p, { redirect: "manual", ...init });
  const start = (fields, cookie) =>
    at("/api/demo/start", { method: "POST", body: new URLSearchParams(fields), headers: cookie ? { cookie } : {} });
  const demoCookie = (res) => pair(res.headers.getSetCookie().find((c) => c.startsWith("ownkern_demo=")));

  // the launch page offers both ways in
  const launch = await (await at("/demo/agentcanvas")).text();
  assert.match(launch, /Create a free account and start/);
  assert.match(launch, /<button(?=[^>]*name="account")(?=[^>]*value="existing")/);
  assert.doesNotMatch(await (await at("/demo/devflow")).text(), /Create a free account/, "only the demo that needs an account");

  // Start: a seat, then the sign-up link
  const started = await start({ product: "agentcanvas" });
  assert.equal(started.status, 303);
  assert.equal(started.headers.get("location"), signupLink);
  const cookie = demoCookie(started);
  assert.ok(cookie, "the demo session starts before the sign-up");
  // starting again while the session lives goes to the sign-up link again, without a second seat
  const again = await start({ product: "agentcanvas" }, cookie);
  assert.equal(again.headers.get("location"), signupLink);
  // a visitor who already has an account skips the sign-up
  const existing = await start({ product: "agentcanvas", account: "existing" });
  assert.match(existing.headers.get("location"), /\/demo\/agentcanvas\?started=1$/);
  // other demos are unchanged
  assert.match((await start({ product: "devflow" })).headers.get("location"), /\/demo\/devflow\?started=1$/);

  // Matura sends the new member to this site's /apps: with the demo session it signs in at once
  const apps = await at("/apps", { headers: { cookie } });
  assert.equal(apps.status, 302);
  assert.equal(apps.headers.get("location"), "/auth/sign-in");
  assert.equal((await at("/apps")).status, 200, "without a demo session it is the usual page");

  // the sign-in returns into the demo
  const signIn = await at("/auth/sign-in");
  const params = Object.fromEntries(new URL(signIn.headers.get("location")).searchParams);
  const flow = pair(signIn.headers.getSetCookie().find((c) => c.startsWith("ownkern_portal_flow=")));
  const code = `code-${rand()}`;
  secrets.push(code);
  stub.codes.set(code, { challenge: params.code_challenge, redirectUri: params.redirect_uri, nonce: params.nonce, sub: "alice" });
  const q = new URLSearchParams({ code, state: params.state, iss: publicIssuer() });
  const back = await at(`/auth/callback?${q}`, { headers: { cookie: `${flow}; ${cookie}` } });
  assert.equal(back.status, 303);
  assert.equal(back.headers.get("location"), "/api/demo/open?product=agentcanvas");
  secrets.push(pair(back.headers.getSetCookie().find((c) => c.startsWith("ownkern_portal="))).split("=")[1]);
});

test("demo with an account: a sign-up link without a code, or not http(s), is ignored", async () => {
  for (const bad of ["http://localhost:6001/portal/join", "javascript:alert(1)//?code=x"]) {
    const s = await startServer({ DEMO_SIGNUP_URL_AGENTCANVAS: bad });
    const res = await fetch(s.base + "/api/demo/start", { method: "POST", redirect: "manual", body: new URLSearchParams({ product: "agentcanvas" }) });
    assert.match(res.headers.get("location"), /\/demo\/agentcanvas\?started=1$/, bad);
  }
});

// ---- the whole site with the integration on --------------------------------------------------------------------

test("the existing suite passes with the integration on", async () => {
  const env = { ...process.env, ...maturaEnv(undefined) };
  delete env.NODE_TEST_CONTEXT; // a suite of its own, not a part of this one
  const child = spawn(process.execPath, ["--test", "tests/portal.test.mjs"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const code = await new Promise((r) => child.on("exit", r));
  assert.equal(code, 0, out);
  assert.match(out, /# fail 0|ℹ fail 0/);
});

test("logs: no token, code, secret or session id is ever written", () => {
  const all = servers.map((s) => s.output.join("")).join("\n");
  assert.match(all, /matura_portal_callback/, "sign-in events are logged");
  const watched = [...stub.issued, ...secrets, CLIENT_SECRET, SESSION_SECRET].filter(Boolean);
  assert.ok(watched.length > 40);
  for (const t of watched) assert.ok(!all.includes(t), `a secret in the logs: ${t.slice(0, 6)}…`);
});
