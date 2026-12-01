import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify, constants, type KeyObject, type JsonWebKey } from "node:crypto";
import { company, demo, maturaPortal } from "@/site.config";

/**
 * Signing in with Matura (an organisation's own portal, Matura's "bring your own portal"): the server is a
 * confidential OIDC client of Matura's Keycloak and calls Matura's Portal API with the person's access token.
 *
 * Off unless MATURA_PORTAL_CLIENT_ID is set. Everything here runs on the server only: tokens and the client secret
 * never reach the browser and are never logged. Errors carry a short reason code, never a token or a response body.
 *
 * Two addresses for the identity provider: MATURA_ISSUER is what the browser sees and what tokens say in `iss`;
 * MATURA_ISSUER_INTERNAL is how this server reaches the same provider (from a container). Endpoints in the
 * provider's metadata are mapped between the two, and an endpoint under neither is refused, so the client secret is
 * only ever sent to the issuer.
 */

export interface MaturaConfig {
  clientId: string;
  clientSecret: string;
  organisation: string;
  /** As the browser sees it, and as tokens name it in `iss`. No trailing slash. */
  issuer: string;
  /** As this server reaches it. No trailing slash. */
  issuerInternal: string;
  /** Matura's API, as this server reaches it. No trailing slash. */
  apiUrl: string;
  sessionSecret: string;
  /** This site's public origin, e.g. http://www.localhost; the sign-in returns to <publicUrl>/auth/callback. */
  publicUrl: string;
  /** Cookies are Secure (and __Host- prefixed) when the public origin is https. */
  secure: boolean;
}

export class OidcError extends Error {
  /** A short reason code: safe to log and to show. */
  constructor(public reason: string) {
    super(`oidc: ${reason}`);
  }
}

function loopback(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h.endsWith(".localhost") || h === "127.0.0.1" || h === "[::1]" || h === "::1";
}

/** An absolute http(s) address without user name, query or fragment; null otherwise. */
function cleanUrl(raw: string | undefined): URL | null {
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password || u.search || u.hash) return null;
  return u;
}

function noSlash(u: URL): string {
  return u.href.replace(/\/+$/, "");
}

const ORGANISATION = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** Reads the settings. null when the integration is off; misconfiguration is reported once, naming settings only. */
export function readMaturaConfig(env: Record<string, string | undefined>): { config: MaturaConfig | null; problems: string[] } {
  const clientId = env.MATURA_PORTAL_CLIENT_ID?.trim();
  if (!clientId) return { config: null, problems: [] };
  const problems: string[] = [];
  const clientSecret = env.MATURA_PORTAL_CLIENT_SECRET ?? "";
  if (!clientSecret) problems.push("MATURA_PORTAL_CLIENT_SECRET is not set");
  if (!/^[\x21-\x7e]{1,255}$/.test(clientId)) problems.push("MATURA_PORTAL_CLIENT_ID has characters a client id cannot have");
  const organisation = (env.MATURA_ORGANISATION || maturaPortal.defaultOrganisation).trim();
  if (!ORGANISATION.test(organisation)) problems.push("MATURA_ORGANISATION must be an organisation's address name or id");

  const issuer = cleanUrl(env.MATURA_ISSUER);
  if (!issuer) problems.push("MATURA_ISSUER must be the realm's address, e.g. http://localhost:6002/realms/matura");
  else if (issuer.protocol !== "https:" && !loopback(issuer.hostname))
    problems.push("MATURA_ISSUER must use https (http only on localhost)");
  const issuerInternal = env.MATURA_ISSUER_INTERNAL ? cleanUrl(env.MATURA_ISSUER_INTERNAL) : issuer;
  if (!issuerInternal) problems.push("MATURA_ISSUER_INTERNAL must be an http(s) address");
  const apiUrl = cleanUrl(env.MATURA_API_URL || env.MATURA_UPSTREAM);
  if (!apiUrl) problems.push("MATURA_API_URL (or MATURA_UPSTREAM) must be Matura's http(s) address");

  const sessionSecret = env.PORTAL_SESSION_SECRET ?? "";
  if (sessionSecret.length < 32) problems.push("PORTAL_SESSION_SECRET must be set (32 or more characters)");
  else if (sessionSecret === env.DEMO_SESSION_SECRET) problems.push("PORTAL_SESSION_SECRET must differ from DEMO_SESSION_SECRET");

  const publicRaw = env.PORTAL_PUBLIC_URL || `${demo.scheme}://www.${company.domain}`;
  const publicUrl = cleanUrl(publicRaw);
  if (!publicUrl || publicUrl.pathname !== "/") problems.push("PORTAL_PUBLIC_URL must be an origin such as https://www.example.com");
  else if (publicUrl.protocol !== "https:" && !loopback(publicUrl.hostname))
    problems.push("PORTAL_PUBLIC_URL must use https (http only on localhost)");

  if (problems.length || !issuer || !issuerInternal || !apiUrl || !publicUrl) return { config: null, problems };
  return {
    config: {
      clientId,
      clientSecret,
      organisation,
      issuer: noSlash(issuer),
      issuerInternal: noSlash(issuerInternal),
      apiUrl: noSlash(apiUrl),
      sessionSecret,
      publicUrl: publicUrl.origin,
      secure: publicUrl.protocol === "https:",
    },
    problems,
  };
}

let cached: MaturaConfig | null | undefined;

/** The integration's settings, or null when it is off. */
export function maturaConfig(): MaturaConfig | null {
  if (cached !== undefined) return cached;
  const { config, problems } = readMaturaConfig(typeof process !== "undefined" ? process.env : {});
  if (problems.length) console.error(`matura portal: off, because ${problems.join("; ")}`);
  cached = config;
  return cached;
}

/** One JSON line per sign-in event: what happened and a reason code. Never a token, code, secret or person. */
export function logEvent(event: string, outcome: string, reason?: string) {
  console.log(JSON.stringify({ t: new Date().toISOString(), event: `matura_portal_${event}`, outcome, ...(reason ? { reason } : {}) }));
}

export function redirectUri(cfg: MaturaConfig): string {
  return `${cfg.publicUrl}/auth/callback`;
}

// ---- HTTP to the provider and to Matura ------------------------------------------------------------------------

const TIMEOUT_MS = 6000;
const MAX_RESPONSE_BYTES = 1024 * 1024;

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new OidcError("response_too_large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** A call that never follows a redirect (a secret or token is never sent anywhere else) and times out. */
async function call(url: string, init: RequestInit = {}): Promise<{ status: number; json: unknown }> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return { status: 0, json: null };
  }
  let text: string;
  try {
    text = await readCapped(res);
  } catch {
    return { status: 0, json: null };
  }
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  return { status: res.status, json };
}

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

// ---- the provider's metadata -----------------------------------------------------------------------------------

interface Provider {
  authorize: string; // browser
  token: string; // internal
  jwks: string; // internal
  endSessionBrowser?: string;
  endSessionInternal?: string;
}

/** Maps an endpoint under one base to the same path under another; null when it is under neither. */
function rebase(raw: string | undefined, from: string, to: string): string | null {
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.username || u.password || u.hash || (u.protocol !== "http:" && u.protocol !== "https:")) return null;
  const at = u.origin + u.pathname;
  for (const [base, target] of [
    [to, to],
    [from, to],
  ]) {
    if (at === base || at.startsWith(base + "/")) return target + at.slice(base.length) + u.search;
  }
  return null;
}

let provider: { value: Provider; at: number } | null = null;
const PROVIDER_TTL_MS = 60 * 60 * 1000;

async function getProvider(cfg: MaturaConfig): Promise<Provider> {
  if (provider && Date.now() - provider.at < PROVIDER_TTL_MS) return provider.value;
  const { status, json } = await call(`${cfg.issuerInternal}/.well-known/openid-configuration`, {
    headers: { Accept: "application/json" },
  });
  const d = obj(json);
  if (status !== 200 || !d) throw new OidcError("provider_unreachable");
  if (d.issuer !== cfg.issuer) throw new OidcError("provider_issuer_mismatch");
  const browser = (u: unknown) => rebase(str(u), cfg.issuerInternal, cfg.issuer);
  const internal = (u: unknown) => rebase(str(u), cfg.issuer, cfg.issuerInternal);
  const authorize = browser(d.authorization_endpoint);
  const token = internal(d.token_endpoint);
  const jwks = internal(d.jwks_uri);
  if (!authorize || !token || !jwks) throw new OidcError("provider_endpoint_outside_issuer");
  const value: Provider = {
    authorize,
    token,
    jwks,
    endSessionBrowser: browser(d.end_session_endpoint) ?? undefined,
    endSessionInternal: internal(d.end_session_endpoint) ?? undefined,
  };
  provider = { value, at: Date.now() };
  return value;
}

// ---- PKCE, state, nonce ---------------------------------------------------------------------------------------

export function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function authorizationUrl(
  cfg: MaturaConfig,
  p: { state: string; nonce: string; verifier: string; secondFactor?: boolean },
): Promise<string> {
  const { authorize } = await getProvider(cfg);
  const u = new URL(authorize);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", cfg.clientId);
  u.searchParams.set("redirect_uri", redirectUri(cfg));
  u.searchParams.set("scope", maturaPortal.scope);
  u.searchParams.set("state", p.state);
  u.searchParams.set("nonce", p.nonce);
  u.searchParams.set("code_challenge", pkceChallenge(p.verifier));
  u.searchParams.set("code_challenge_method", "S256");
  if (p.secondFactor) u.searchParams.set("acr_values", "2");
  return u.href;
}

// ---- ID token verification (signature, issuer, audience, nonce, time) --------------------------------------------

interface Jwk extends JsonWebKey {
  kid?: string;
  use?: string;
  alg?: string;
}

const ALGS: Record<string, { kty: "RSA" | "EC"; hash: string; pss?: boolean; crv?: string }> = {
  RS256: { kty: "RSA", hash: "sha256" },
  RS384: { kty: "RSA", hash: "sha384" },
  RS512: { kty: "RSA", hash: "sha512" },
  PS256: { kty: "RSA", hash: "sha256", pss: true },
  PS384: { kty: "RSA", hash: "sha384", pss: true },
  PS512: { kty: "RSA", hash: "sha512", pss: true },
  ES256: { kty: "EC", hash: "sha256", crv: "P-256" },
  ES384: { kty: "EC", hash: "sha384", crv: "P-384" },
};

let keys: { byKid: Map<string, { key: KeyObject; jwk: Jwk }>; at: number } | null = null;
const KEYS_TTL_MS = 10 * 60 * 1000;
const KEYS_MIN_REFETCH_MS = 10 * 1000;

async function loadKeys(cfg: MaturaConfig): Promise<void> {
  const { jwks } = await getProvider(cfg);
  const { status, json } = await call(jwks, { headers: { Accept: "application/json" } });
  const list = obj(json)?.keys;
  if (status !== 200 || !Array.isArray(list)) throw new OidcError("keys_unreachable");
  const byKid = new Map<string, { key: KeyObject; jwk: Jwk }>();
  list.forEach((raw, i) => {
    const jwk = obj(raw) as Jwk | null;
    if (!jwk || (jwk.use && jwk.use !== "sig") || (jwk.kty !== "RSA" && jwk.kty !== "EC")) return;
    try {
      const key = createPublicKey({ key: jwk, format: "jwk" });
      byKid.set(typeof jwk.kid === "string" ? jwk.kid : `#${i}`, { key, jwk });
    } catch {
      /* an unusable key is skipped */
    }
  });
  keys = { byKid, at: Date.now() };
}

async function keyFor(cfg: MaturaConfig, kid: string | undefined, alg: string): Promise<KeyObject> {
  const spec = ALGS[alg];
  const pick = () => {
    if (!keys) return undefined;
    const candidates = kid !== undefined ? [keys.byKid.get(kid)] : [...keys.byKid.values()];
    const fit = candidates.filter(
      (k): k is { key: KeyObject; jwk: Jwk } =>
        !!k && k.jwk.kty === spec.kty && (!k.jwk.alg || k.jwk.alg === alg) && (!spec.crv || k.jwk.crv === spec.crv),
    );
    return fit.length === 1 ? fit[0].key : undefined;
  };
  if (!keys || Date.now() - keys.at > KEYS_TTL_MS) await loadKeys(cfg);
  let key = pick();
  if (!key && keys && Date.now() - keys.at > KEYS_MIN_REFETCH_MS) {
    await loadKeys(cfg); // a rotated key
    key = pick();
  }
  if (!key) throw new OidcError("id_token_unknown_key");
  return key;
}

function decodePart(part: string): Record<string, unknown> {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) throw new OidcError("id_token_malformed");
  const v = obj(JSON.parse(Buffer.from(part, "base64url").toString("utf8")));
  if (!v) throw new OidcError("id_token_malformed");
  return v;
}

export interface IdClaims {
  sub: string;
  name?: string;
  email?: string;
}

const LEEWAY_S = 60;

/**
 * Checks an ID token: a known signing key of the issuer and an asymmetric algorithm (never `none` or HMAC), the
 * issuer, this client as audience (and authorised party), not expired, not issued in the future, and the nonce of
 * this sign-in. `sub` pins a refreshed token to the session's person.
 */
export async function verifyIdToken(
  cfg: MaturaConfig,
  token: string,
  expect: { nonce?: string; sub?: string },
): Promise<IdClaims> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new OidcError("id_token_malformed");
  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  try {
    header = decodePart(parts[0]);
    claims = decodePart(parts[1]);
  } catch (e) {
    throw e instanceof OidcError ? e : new OidcError("id_token_malformed");
  }
  const alg = str(header.alg) ?? "";
  const spec = ALGS[alg];
  if (!spec) throw new OidcError("id_token_algorithm");
  if (header.crit !== undefined) throw new OidcError("id_token_crit");
  if (!/^[A-Za-z0-9_-]+$/.test(parts[2])) throw new OidcError("id_token_malformed");
  const key = await keyFor(cfg, str(header.kid), alg);
  const data = Buffer.from(`${parts[0]}.${parts[1]}`);
  const sig = Buffer.from(parts[2], "base64url");
  const ok =
    spec.kty === "EC"
      ? verify(spec.hash, data, { key, dsaEncoding: "ieee-p1363" }, sig)
      : spec.pss
        ? verify(spec.hash, data, { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST }, sig)
        : verify(spec.hash, data, key, sig);
  if (!ok) throw new OidcError("id_token_signature");

  if (claims.iss !== cfg.issuer) throw new OidcError("id_token_issuer");
  const aud = claims.aud;
  const audiences = typeof aud === "string" ? [aud] : Array.isArray(aud) ? aud : [];
  if (!audiences.includes(cfg.clientId)) throw new OidcError("id_token_audience");
  if ((audiences.length > 1 || claims.azp !== undefined) && claims.azp !== cfg.clientId) throw new OidcError("id_token_azp");
  if (claims.typ !== undefined && claims.typ !== "ID") throw new OidcError("id_token_type");
  const now = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== "number" || now > claims.exp + LEEWAY_S) throw new OidcError("id_token_expired");
  if (typeof claims.iat !== "number" || claims.iat > now + LEEWAY_S) throw new OidcError("id_token_iat");
  const sub = str(claims.sub);
  if (!sub) throw new OidcError("id_token_sub");
  if (expect.sub !== undefined && sub !== expect.sub) throw new OidcError("id_token_sub_changed");
  if (expect.nonce !== undefined) {
    const nonce = str(claims.nonce);
    if (!nonce || !sameSecret(nonce, expect.nonce)) throw new OidcError("id_token_nonce");
  }
  return { sub, name: str(claims.name)?.slice(0, 200), email: str(claims.email)?.slice(0, 320) };
}

// ---- the token endpoint ----------------------------------------------------------------------------------------

export interface Tokens {
  accessToken: string;
  /** ms since the epoch */
  accessExp: number;
  refreshToken?: string;
  refreshExp?: number;
  idToken?: string;
}

/** `refused` is Matura's reason (not_a_member, mfa_required, ...); `error` a short code otherwise. */
export type TokenResult = { ok: true; tokens: Tokens } | { ok: false; refused?: string; error: string };

const REASON = /^[a-z][a-z0-9_]{0,39}$/;

function basicAuth(cfg: MaturaConfig): string {
  // RFC 6749 §2.3.1: both parts form-encoded before base64
  const enc = (s: string) => encodeURIComponent(s).replace(/%20/g, "+");
  return "Basic " + Buffer.from(`${enc(cfg.clientId)}:${enc(cfg.clientSecret)}`).toString("base64");
}

async function tokenRequest(cfg: MaturaConfig, params: Record<string, string>): Promise<TokenResult> {
  let endpoint: string;
  try {
    endpoint = (await getProvider(cfg)).token;
  } catch (e) {
    return { ok: false, error: e instanceof OidcError ? e.reason : "provider_unreachable" };
  }
  const { status, json } = await call(endpoint, {
    method: "POST",
    headers: { Authorization: basicAuth(cfg), "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(params).toString(),
  });
  const body = obj(json);
  if (status === 0) return { ok: false, error: "provider_unreachable" };
  if (status !== 200 || !body) {
    const error = str(body?.error);
    const description = str(body?.error_description);
    if (error === "access_denied") return { ok: false, refused: description && REASON.test(description) ? description : "access_denied", error };
    if (error === "temporarily_unavailable") return { ok: false, error: "matura_unavailable" };
    return { ok: false, error: error && REASON.test(error) ? error : `status_${status}` };
  }
  const accessToken = str(body.access_token);
  const tokenType = str(body.token_type);
  if (!accessToken || !tokenType || tokenType.toLowerCase() !== "bearer") return { ok: false, error: "token_response" };
  const now = Date.now();
  const life = (v: unknown, dflt: number) => (typeof v === "number" && v > 0 ? Math.min(v, 86400) : dflt);
  const refreshToken = str(body.refresh_token);
  const refreshIn = typeof body.refresh_expires_in === "number" && body.refresh_expires_in > 0 ? body.refresh_expires_in : undefined;
  return {
    ok: true,
    tokens: {
      accessToken,
      accessExp: now + life(body.expires_in, 60) * 1000,
      refreshToken,
      refreshExp: refreshToken && refreshIn ? now + refreshIn * 1000 : undefined,
      idToken: str(body.id_token),
    },
  };
}

export function exchangeCode(cfg: MaturaConfig, code: string, verifier: string): Promise<TokenResult> {
  return tokenRequest(cfg, { grant_type: "authorization_code", code, redirect_uri: redirectUri(cfg), code_verifier: verifier });
}

export function refreshTokens(cfg: MaturaConfig, refreshToken: string): Promise<TokenResult> {
  return tokenRequest(cfg, { grant_type: "refresh_token", refresh_token: refreshToken });
}

/**
 * Ends the person's session at the identity provider from this server (Keycloak's logout endpoint with the refresh
 * token and the client's credentials), so that no token goes through the browser. True when the provider said so.
 */
export async function endProviderSession(cfg: MaturaConfig, refreshToken: string | undefined): Promise<boolean> {
  if (!refreshToken) return false;
  let endpoint: string | undefined;
  try {
    endpoint = (await getProvider(cfg)).endSessionInternal;
  } catch {
    return false;
  }
  if (!endpoint) return false;
  const { status } = await call(endpoint, {
    method: "POST",
    headers: { Authorization: basicAuth(cfg), "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: cfg.clientId, refresh_token: refreshToken }).toString(),
  });
  return status === 204 || status === 200;
}

/**
 * The provider's sign-out page for the browser, returning to this site's home page: used when the provider could
 * not be told from the server, or when there is no session (a refused sign-in). It carries no token, so the provider
 * may ask the person to confirm.
 */
export async function providerSignOutUrl(cfg: MaturaConfig): Promise<string> {
  let endpoint: string | undefined;
  try {
    endpoint = (await getProvider(cfg)).endSessionBrowser;
  } catch {
    endpoint = undefined;
  }
  if (!endpoint) return `${cfg.publicUrl}/`;
  const u = new URL(endpoint);
  u.searchParams.set("client_id", cfg.clientId);
  u.searchParams.set("post_logout_redirect_uri", `${cfg.publicUrl}/`);
  return u.href;
}

// ---- Matura's Portal API ---------------------------------------------------------------------------------------

export interface PortalView {
  organisation: { name: string; slug: string; logo?: string; accent?: string; welcome?: string; supportUrl?: string };
  me: { name?: string; email?: string; role?: string };
  links: { account?: string; organisations?: string; manage?: string };
}

export interface AppTile {
  app: string;
  name: string;
  description?: string;
  icon?: string;
  url?: string;
  roles: string[];
  ready: boolean;
}

/** status 0: Matura could not be reached or answered something unreadable. */
export type ApiResult<T> = { ok: true; value: T } | { ok: false; status: number };

const IMAGE = /^data:image\/(?:png|webp|jpeg|gif|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;

/** Only an inline image of a few types, shown in <img>: no remote address, no script. */
export function safeImage(v: unknown): string | undefined {
  return typeof v === "string" && v.length <= 200_000 && IMAGE.test(v) ? v : undefined;
}

/** Only absolute http(s) addresses without credentials: never javascript:, data: or a relative path. */
export function safeHttpUrl(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length > 2000) return undefined;
  try {
    const u = new URL(v);
    if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return undefined;
    return u.href;
  } catch {
    return undefined;
  }
}

function safeSupport(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length > 500) return undefined;
  if (/^mailto:[^\s<>"']+$/i.test(v)) return v;
  try {
    return new URL(v).protocol === "https:" ? safeHttpUrl(v) : undefined;
  } catch {
    return undefined;
  }
}

function text(v: unknown, max: number): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined;
}

async function portalGet(cfg: MaturaConfig, accessToken: string, suffix: string): Promise<{ status: number; json: unknown }> {
  return call(`${cfg.apiUrl}/v1/portal/${encodeURIComponent(cfg.organisation)}${suffix}`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
  });
}

export async function fetchPortal(cfg: MaturaConfig, accessToken: string): Promise<ApiResult<PortalView>> {
  const { status, json } = await portalGet(cfg, accessToken, "");
  if (status !== 200) return { ok: false, status };
  const d = obj(json);
  const o = obj(d?.organisation);
  const name = text(o?.name, 200);
  if (!d || !o || !name) return { ok: false, status: 0 };
  const me = obj(d.me) ?? {};
  const links = obj(d.links) ?? {};
  const accent = str(o.accent);
  return {
    ok: true,
    value: {
      organisation: {
        name,
        slug: text(o.slug, 100) ?? cfg.organisation,
        logo: safeImage(o.logo),
        accent: accent && /^#[0-9a-fA-F]{6}$/.test(accent) ? accent : undefined,
        welcome: text(o.welcome, 140),
        supportUrl: safeSupport(o.support_url),
      },
      me: { name: text(me.name, 200), email: text(me.email, 320), role: text(me.tenant_role, 40) },
      links: { account: safeHttpUrl(links.account), organisations: safeHttpUrl(links.organisations), manage: safeHttpUrl(links.manage) },
    },
  };
}

export async function fetchApps(cfg: MaturaConfig, accessToken: string): Promise<ApiResult<AppTile[]>> {
  const { status, json } = await portalGet(cfg, accessToken, "/apps");
  if (status !== 200) return { ok: false, status };
  const items = obj(json)?.items;
  if (!Array.isArray(items)) return { ok: false, status: 0 };
  const out: AppTile[] = [];
  for (const raw of items.slice(0, 500)) {
    const it = obj(raw);
    const app = text(it?.app, 100);
    if (!it || !app) continue;
    const ready = it.state === "ready";
    out.push({
      app,
      name: text(it.name, 200) ?? app,
      description: text(it.description, 500),
      icon: safeImage(it.icon),
      url: ready ? safeHttpUrl(it.url) : undefined,
      roles: Array.isArray(it.roles) ? it.roles.filter((r): r is string => typeof r === "string").slice(0, 20).map((r) => r.slice(0, 100)) : [],
      ready,
    });
  }
  return { ok: true, value: out };
}
