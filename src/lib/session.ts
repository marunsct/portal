import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { maturaPortal } from "@/site.config";
import {
  endProviderSession,
  logEvent,
  OidcError,
  refreshTokens,
  verifyIdToken,
  type MaturaConfig,
  type Tokens,
} from "./matura";

/**
 * Sessions of people signed in with Matura (src/lib/matura.ts).
 *
 * The browser holds only a random id in an HttpOnly, host-only cookie; tokens stay in this process's memory, keyed by
 * an HMAC of the id, and are refreshed here. Nothing is written to disk: a restart ends every session, and the next
 * visit to /apps signs the person in again (silently while their Matura session lasts).
 *
 * The sign-in in flight (state, nonce, PKCE verifier) travels in a second cookie, encrypted and authenticated with
 * AES-256-GCM under a key derived from PORTAL_SESSION_SECRET, for ten minutes.
 *
 * On https both cookies carry the __Host- prefix, so that a sibling host (a demo) cannot plant one.
 */

export interface PortalSession {
  sub: string;
  name?: string;
  email?: string;
  accessToken: string;
  accessExp: number;
  refreshToken?: string;
  refreshExp?: number;
  /** For the sign-out post: a per-session token the page carries. Not an OAuth token. */
  csrf: string;
  created: number;
  lastSeen: number;
  refreshing?: Promise<RefreshOutcome>;
}

type RefreshOutcome = { ok: true } | { ok: false; ended: boolean; refused?: string };

const sessions = new Map<string, PortalSession>();
const MAX_SESSIONS = 10_000;
const IDLE_MS = maturaPortal.sessionIdleMinutes * 60 * 1000;
const MAX_AGE_MS = maturaPortal.sessionMaxHours * 60 * 60 * 1000;
const FLOW_MS = 10 * 60 * 1000;
const ID = /^[A-Za-z0-9_-]{43}$/;

export function sessionCookieName(cfg: MaturaConfig): string {
  return cfg.secure ? "__Host-ownstack_portal" : "ownstack_portal";
}
export function flowCookieName(cfg: MaturaConfig): string {
  return cfg.secure ? "__Host-ownstack_portal_flow" : "ownstack_portal_flow";
}

function attrs(cfg: MaturaConfig, path: string, maxAge: number): string {
  // Host-only (no Domain). __Host- cookies must have Path=/; without https the flow cookie is kept to /auth.
  return [`Path=${path}`, "HttpOnly", "SameSite=Lax", `Max-Age=${maxAge}`, ...(cfg.secure ? ["Secure"] : [])].join("; ");
}
function flowPath(cfg: MaturaConfig): string {
  return cfg.secure ? "/" : "/auth";
}

/**
 * The value of one cookie. Two cookies of the same name (one planted from elsewhere) are refused as none: which one
 * the browser meant cannot be told.
 */
export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  let found: string | null = null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0 || part.slice(0, i).trim() !== name) continue;
    if (found !== null) return null;
    found = part.slice(i + 1).trim();
  }
  return found;
}

// ---- the sign-in in flight ------------------------------------------------------------------------------------

export interface Flow {
  state: string;
  nonce: string;
  verifier: string;
  exp: number;
}

function flowKey(cfg: MaturaConfig): Buffer {
  return Buffer.from(hkdfSync("sha256", cfg.sessionSecret, "", "ownstack-portal sign-in flow v1", 32));
}

export function flowCookie(cfg: MaturaConfig, flow: Omit<Flow, "exp">): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", flowKey(cfg), iv);
  const body = Buffer.concat([c.update(JSON.stringify({ ...flow, exp: Date.now() + FLOW_MS })), c.final()]);
  const value = Buffer.concat([iv, body, c.getAuthTag()]).toString("base64url");
  return `${flowCookieName(cfg)}=${value}; ${attrs(cfg, flowPath(cfg), FLOW_MS / 1000)}`;
}

export function clearFlowCookie(cfg: MaturaConfig): string {
  return `${flowCookieName(cfg)}=; ${attrs(cfg, flowPath(cfg), 0)}`;
}

/** The sign-in this browser started here, if the cookie is genuine and not older than ten minutes. */
export function readFlow(cfg: MaturaConfig, cookieHeader: string | null): Flow | null {
  const raw = readCookie(cookieHeader, flowCookieName(cfg));
  if (!raw || raw.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  const buf = Buffer.from(raw, "base64url");
  if (buf.length < 12 + 16 + 2) return null;
  try {
    const d = createDecipheriv("aes-256-gcm", flowKey(cfg), buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(buf.length - 16));
    const json = Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]).toString("utf8");
    const f = JSON.parse(json) as Flow;
    if (typeof f.state !== "string" || typeof f.nonce !== "string" || typeof f.verifier !== "string" || typeof f.exp !== "number") return null;
    return f.exp >= Date.now() ? f : null;
  } catch {
    return null;
  }
}

/** A state seen at the callback is not accepted again while its flow could still be replayed. */
const usedStates = new Map<string, number>();
export function consumeState(state: string): boolean {
  const now = Date.now();
  for (const [s, exp] of usedStates) if (exp < now) usedStates.delete(s);
  if (usedStates.has(state)) return false;
  if (usedStates.size >= MAX_SESSIONS) usedStates.delete(usedStates.keys().next().value as string);
  usedStates.set(state, now + FLOW_MS);
  return true;
}

// ---- sessions --------------------------------------------------------------------------------------------------

function keyOf(cfg: MaturaConfig, id: string): string {
  return createHmac("sha256", cfg.sessionSecret).update(`session:${id}`).digest("base64url");
}

function expired(s: PortalSession, now: number): boolean {
  if (now - s.lastSeen > IDLE_MS || now - s.created > MAX_AGE_MS) return true;
  // nothing left to call Matura with
  return s.accessExp <= now && (!s.refreshToken || (s.refreshExp !== undefined && s.refreshExp <= now));
}

function sweep(now: number) {
  for (const [k, s] of sessions) if (expired(s, now)) sessions.delete(k);
}
setInterval(() => sweep(Date.now()), 5 * 60 * 1000).unref();

/** Starts a session with a new id (never one the browser brought: no fixation) and answers its cookie. */
export function startSession(
  cfg: MaturaConfig,
  person: { sub: string; name?: string; email?: string },
  tokens: Tokens,
): { cookie: string; session: PortalSession } {
  const now = Date.now();
  if (sessions.size >= MAX_SESSIONS) sweep(now);
  while (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value as string); // the oldest
  const id = randomBytes(32).toString("base64url");
  const session: PortalSession = {
    ...person,
    accessToken: tokens.accessToken,
    accessExp: tokens.accessExp,
    refreshToken: tokens.refreshToken,
    refreshExp: tokens.refreshExp,
    csrf: randomBytes(32).toString("base64url"),
    created: now,
    lastSeen: now,
  };
  sessions.set(keyOf(cfg, id), session);
  return { cookie: `${sessionCookieName(cfg)}=${id}; ${attrs(cfg, "/", MAX_AGE_MS / 1000)}`, session };
}

export function clearSessionCookie(cfg: MaturaConfig): string {
  return `${sessionCookieName(cfg)}=; ${attrs(cfg, "/", 0)}`;
}

export type SessionLookup = { state: "none" } | { state: "stale" } | { state: "ok"; session: PortalSession; key: string };

/**
 * "none": no cookie; "stale": a cookie for a session this process does not hold (a restart, an expiry, a sign-out
 * elsewhere, or a forged value).
 */
export function lookupSession(cfg: MaturaConfig, cookieHeader: string | null): SessionLookup {
  const name = sessionCookieName(cfg);
  const id = readCookie(cookieHeader, name);
  if (id === null) {
    // two cookies of the name are not "none": the browser should be told to drop them
    return cookieHeader && cookieHeader.split(";").some((p) => p.trim().startsWith(`${name}=`)) ? { state: "stale" } : { state: "none" };
  }
  if (!ID.test(id)) return { state: "stale" };
  const key = keyOf(cfg, id);
  const session = sessions.get(key);
  const now = Date.now();
  if (!session) return { state: "stale" };
  if (expired(session, now)) {
    sessions.delete(key);
    return { state: "stale" };
  }
  session.lastSeen = now;
  return { state: "ok", session, key };
}

export function dropSession(key: string) {
  sessions.delete(key);
}

/** Ends the session here and, from the server, at the identity provider. True when the provider confirmed. */
export async function endSession(cfg: MaturaConfig, key: string, session: PortalSession): Promise<boolean> {
  sessions.delete(key);
  return endProviderSession(cfg, session.refreshToken);
}

// ---- tokens ------------------------------------------------------------------------------------------------------

const EARLY_MS = 30 * 1000;

async function refresh(cfg: MaturaConfig, key: string, s: PortalSession): Promise<RefreshOutcome> {
  if (!s.refreshToken) return { ok: false, ended: true };
  const r = await refreshTokens(cfg, s.refreshToken);
  if (!r.ok) {
    // invalid_grant: the provider's session is over; a refusal: Matura no longer lets this person in
    if (r.refused || r.error === "invalid_grant") {
      logEvent("refresh", r.refused ? "refused" : "ended", r.refused ?? r.error);
      sessions.delete(key);
      return { ok: false, ended: true, refused: r.refused };
    }
    return { ok: false, ended: false };
  }
  if (r.tokens.idToken) {
    try {
      await verifyIdToken(cfg, r.tokens.idToken, { sub: s.sub });
    } catch (e) {
      logEvent("refresh", "rejected", e instanceof OidcError ? e.reason : "error");
      sessions.delete(key);
      return { ok: false, ended: true };
    }
  }
  s.accessToken = r.tokens.accessToken;
  s.accessExp = r.tokens.accessExp;
  if (r.tokens.refreshToken) {
    s.refreshToken = r.tokens.refreshToken;
    s.refreshExp = r.tokens.refreshExp;
  }
  return { ok: true };
}

/** One refresh at a time per session; concurrent callers share it. */
function refreshOnce(cfg: MaturaConfig, key: string, s: PortalSession): Promise<RefreshOutcome> {
  if (!s.refreshing) s.refreshing = refresh(cfg, key, s).finally(() => (s.refreshing = undefined));
  return s.refreshing;
}

export type CallOutcome<T> =
  | { outcome: "ok"; value: T }
  | { outcome: "ended" }
  | { outcome: "refused"; reason: string }
  | { outcome: "failed"; status: number };

/**
 * Calls Matura with the session's access token, refreshed first when it is about to expire, and once more after a
 * 401. `call` answers a status (and a value on success).
 */
export async function withAccessToken<T>(
  cfg: MaturaConfig,
  key: string,
  s: PortalSession,
  call: (token: string) => Promise<{ ok: true; value: T } | { ok: false; status: number }>,
): Promise<CallOutcome<T>> {
  let refreshed = false;
  if (s.accessExp - EARLY_MS <= Date.now()) {
    const r = await refreshOnce(cfg, key, s);
    if (!r.ok) return r.refused ? { outcome: "refused", reason: r.refused } : r.ended ? { outcome: "ended" } : { outcome: "failed", status: 0 };
    refreshed = true;
  }
  let res = await call(s.accessToken);
  if (!res.ok && res.status === 401 && !refreshed) {
    const r = await refreshOnce(cfg, key, s);
    if (!r.ok) return r.refused ? { outcome: "refused", reason: r.refused } : r.ended ? { outcome: "ended" } : { outcome: "failed", status: 0 };
    res = await call(s.accessToken);
  }
  return res.ok ? { outcome: "ok", value: res.value } : { outcome: "failed", status: res.status };
}
