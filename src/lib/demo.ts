import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { demo } from "@/site.config";
import type { ProductId } from "./products";
import fs from "node:fs";
import path from "node:path";
import { readJsonl, appendJsonl, dataDir } from "./store";

/**
 * Demo sessions are signed, stateless cookies scoped to the parent domain so the
 * gateway can verify them for every demo host. A small append-only log gives us
 * concurrency limits and a lead list without a database.
 *
 * Cookie value: base64url(payload).base64url(hmac)
 * payload: { id, product, iat, exp }
 */

export interface DemoSession {
  id: string;
  product: ProductId;
  iat: number; // seconds
  exp: number; // seconds
  /** Set on sessions read back through liveSession(); never part of the signed cookie. */
  extended?: boolean;
}

function secret(): string {
  const s = process.env.DEMO_SESSION_SECRET;
  if (s && s.length >= 32) return s;
  if (process.env.NODE_ENV === "production") {
    throw new Error("DEMO_SESSION_SECRET must be set (32+ characters) in production");
  }
  return "development-only-demo-secret-change-me-0123456789";
}

function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString("base64url");
}

function sign(payload: string): string {
  return createHmac("sha256", secret()).update(payload).digest("base64url");
}

export function issueSession(product: ProductId, minutes = demo.sessionMinutes): { session: DemoSession; token: string } {
  const now = Math.floor(Date.now() / 1000);
  const session: DemoSession = {
    id: randomBytes(9).toString("base64url"),
    product,
    iat: now,
    exp: now + minutes * 60,
  };
  const payload = b64url(JSON.stringify(session));
  return { session, token: `${payload}.${sign(payload)}` };
}

/** The session a genuine cookie carries, whether or not it has since expired. */
function parseToken(token: string | undefined | null): DemoSession | null {
  if (!token) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = sign(payload);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as DemoSession;
    if (typeof session.exp !== "number" || typeof session.id !== "string") return null;
    return { id: session.id, product: session.product, iat: session.iat, exp: session.exp };
  } catch {
    return null;
  }
}

export function verifyToken(token: string | undefined | null): DemoSession | null {
  const session = parseToken(token);
  return session && session.exp * 1000 >= Date.now() ? session : null;
}

/**
 * Host-only mode: browsers refuse a cookie shared across *.localhost, so locally the demo
 * hosts cannot read the portal's cookie. The portal then hands the visitor over with a
 * short-lived token that the demo host exchanges for its own cookie (see demo-enter.ts).
 * Production (a real parent domain) shares one cookie and skips the handoff.
 */
export function hostOnlyMode(): boolean {
  return cookieDomain() === undefined;
}

interface EnterPayload {
  sid: string;
  product: ProductId;
  host: string;
  exp: number; // seconds
}

const ENTER_SECONDS = 60;

function signEnter(payload: string): string {
  // A different MAC input than session cookies, so an enter token is never a valid session cookie.
  return createHmac("sha256", secret()).update(`enter:${payload}`).digest("base64url");
}

export function issueEnterToken(session: DemoSession, host: string): string {
  const payload = b64url(
    JSON.stringify({ sid: session.id, product: session.product, host, exp: Math.floor(Date.now() / 1000) + ENTER_SECONDS } satisfies EnterPayload),
  );
  return `${payload}.${signEnter(payload)}`;
}

/** Returns the session the token was minted for, if the token is genuine, fresh, for this host and the session is live. */
export function redeemEnterToken(token: string | null | undefined, host: string): DemoSession | null {
  if (!token) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const a = Buffer.from(sig);
  const b = Buffer.from(signEnter(payload));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as EnterPayload;
    if (p.exp * 1000 < Date.now() || p.host !== host.split(":")[0].toLowerCase()) return null;
    if (sessionLog().ended.has(p.sid)) return null;
    const rec = latestRecord(p.sid);
    if (!rec || rec.exp * 1000 < Date.now() || rec.product !== p.product) return null;
    return { id: rec.id, product: rec.product, iat: rec.iat, exp: rec.exp };
  } catch {
    return null;
  }
}

/** The signed session cookie value for an existing session (used by the handoff). */
export function tokenForSession(s: DemoSession): string {
  const payload = b64url(JSON.stringify({ id: s.id, product: s.product, iat: s.iat, exp: s.exp }));
  return `${payload}.${sign(payload)}`;
}

/** Which product does a demo hostname belong to? */
export function productForHost(host: string | null): ProductId | "id" | null {
  if (!host) return null;
  const bare = host.split(":")[0].toLowerCase();
  const zone = demo.zone.toLowerCase();
  if (!bare.endsWith(`.${zone}`)) return null;
  const label = bare.slice(0, -(zone.length + 1));
  for (const [key, value] of Object.entries(demo.hosts)) {
    if (value === label) return key as ProductId | "id";
  }
  return null;
}

/** Cookie domain: the registrable parent shared by the portal and the demo hosts. */
export function cookieDomain(): string | undefined {
  const explicit = process.env.DEMO_COOKIE_DOMAIN;
  if (explicit) return explicit;
  // demo.zone is "demo.<domain>"; the cookie must cover <domain> and *.demo.<domain>.
  const parts = demo.zone.split(".");
  if (parts[0] === "demo" && parts.length > 1) {
    const parent = parts.slice(1).join(".");
    // Chromium rejects cookies scoped to "localhost"; host-only cookies still let
    // the launch page work locally (the demo hosts then need DEMO_GATE_DISABLED).
    if (parent === "localhost") return undefined;
    return "." + parent;
  }
  return undefined;
}

export function cookieHeader(token: string, expSeconds: number): string {
  const attrs = [
    `${demo.cookieName}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    // The cookie outlives the base session by the extension allowance; the sessions log decides validity.
    `Expires=${new Date((expSeconds + demo.extendMinutes * 60) * 1000).toUTCString()}`,
  ];
  const domain = cookieDomain();
  if (domain) attrs.push(`Domain=${domain}`);
  if (demo.scheme === "https") attrs.push("Secure");
  return attrs.join("; ");
}

export function clearCookieHeader(): string {
  const attrs = [`${demo.cookieName}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  const domain = cookieDomain();
  if (domain) attrs.push(`Domain=${domain}`);
  return attrs.join("; ");
}

export function readCookie(cookieHeaderValue: string | null, name = demo.cookieName): string | null {
  if (!cookieHeaderValue) return null;
  for (const part of cookieHeaderValue.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return rest.join("=");
  }
  return null;
}

/* ---- concurrency accounting ------------------------------------------- */

interface SessionRecord {
  id: string;
  product: ProductId;
  iat: number;
  exp: number;
  ended?: boolean;
  extended?: boolean;
}

const SESSIONS_FILE = "sessions.jsonl";

/** Parsed sessions log, re-read only when the file changes (the gateway asks on every request). */
let logCache: { key: string; records: SessionRecord[]; ended: Set<string> } | null = null;

function sessionLog() {
  const file = path.join(dataDir(), SESSIONS_FILE);
  let key = "none";
  try {
    const st = fs.statSync(file);
    key = `${st.size}:${st.mtimeMs}`;
  } catch {
    /* no log yet */
  }
  if (logCache?.key === key) return logCache;
  const records = readJsonl<SessionRecord>(SESSIONS_FILE);
  const ended = new Set(records.filter((r) => r.ended).map((r) => r.id));
  logCache = { key, records, ended };
  return logCache;
}

export function activeSessions(product?: ProductId): SessionRecord[] {
  const now = Math.floor(Date.now() / 1000);
  const { records, ended } = sessionLog();
  const live = new Map<string, SessionRecord>();
  for (const r of records) {
    if (r.ended || ended.has(r.id) || r.exp <= now) continue;
    if (product && r.product !== product) continue;
    live.set(r.id, r);
  }
  return [...live.values()];
}

/** The newest live record of a session: an extension appends a record with a later `exp`. */
function latestRecord(id: string): SessionRecord | undefined {
  const { records, ended } = sessionLog();
  if (ended.has(id)) return undefined;
  for (let i = records.length - 1; i >= 0; i--) if (records[i].id === id && !records[i].ended) return records[i];
  return undefined;
}

/**
 * A cookie is honoured while its session is in the log, unexpired and not ended by the visitor.
 * The log's `exp` wins over the cookie's, so an extension takes effect on every host at once.
 */
export function liveSession(token: string | undefined | null): DemoSession | null {
  const session = parseToken(token);
  if (!session || sessionLog().ended.has(session.id)) return null;
  const rec = latestRecord(session.id);
  const exp = rec ? rec.exp : session.exp;
  if (exp * 1000 <= Date.now()) return null;
  const extended = sessionLog().records.some((r) => r.id === session.id && r.extended);
  return { ...session, exp, extended };
}

/**
 * Add `demo.extendMinutes` to a live session, once. Refused when extensions are off, when the
 * session already had its one, or when the product is full (so a waiting visitor gets the seat).
 */
export function extendSession(s: DemoSession): { ok: true; exp: number } | { ok: false; reason: "off" | "used" | "full" | "gone" } {
  if (demo.extendMinutes <= 0) return { ok: false, reason: "off" };
  const last = latestRecord(s.id);
  if (!last || last.exp * 1000 <= Date.now()) return { ok: false, reason: "gone" };
  if (sessionLog().records.some((r) => r.id === s.id && r.extended)) return { ok: false, reason: "used" };
  if (capacity(s.product).available === 0) return { ok: false, reason: "full" };
  const exp = last.exp + demo.extendMinutes * 60;
  appendJsonl(SESSIONS_FILE, { id: s.id, product: s.product, iat: last.iat, exp, extended: true });
  return { ok: true, exp };
}

/**
 * Drop sessions that have expired (and the "ended" markers that only cancelled them), so the log
 * does not grow without bound. Run at start-up; live sessions and their markers are kept.
 */
export function compactSessions(): number {
  const file = path.join(dataDir(), SESSIONS_FILE);
  if (!fs.existsSync(file)) return 0;
  const now = Math.floor(Date.now() / 1000);
  const { records } = sessionLog();
  const liveIds = new Set(records.filter((r) => !r.ended && r.exp > now).map((r) => r.id));
  const keep = records.filter((r) => liveIds.has(r.id));
  if (keep.length === records.length) return 0;
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, keep.map((r) => JSON.stringify(r)).join("\n") + (keep.length ? "\n" : ""), { mode: 0o600 });
  fs.renameSync(tmp, file);
  logCache = null;
  return records.length - keep.length;
}

export function recordSession(s: DemoSession) {
  appendJsonl(SESSIONS_FILE, { id: s.id, product: s.product, iat: s.iat, exp: s.exp });
}

export function endSession(id: string, product: ProductId) {
  appendJsonl(SESSIONS_FILE, { id, product, iat: 0, exp: 0, ended: true });
}

export function capacity(product: ProductId) {
  const active = activeSessions(product).length;
  return { active, max: demo.maxConcurrent, available: Math.max(0, demo.maxConcurrent - active) };
}
