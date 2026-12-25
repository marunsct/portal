import { redirect } from "@/src/server/respond";
import { exchangeCode, logEvent, maturaConfig, OidcError, sameSecret, verifyIdToken, type MaturaConfig } from "@/src/lib/matura";
import { clearFlowCookie, consumeState, dropSession, lookupSession, readFlow, startSession } from "@/src/lib/session";
import { htmlAnswer, problemBody, refusalBody } from "@/src/pages/apps";
import { liveSession, readCookie } from "@/src/lib/demo";
import { demoAfterSignIn } from "@/src/lib/demo-signup";

const REASON = /^[a-z][a-z0-9_]{0,39}$/;

/**
 * GET /auth/callback: the provider's answer. In order: the flow cookie this browser got at /auth/sign-in (genuine,
 * at most ten minutes old), the same `state`, used once; the provider's `iss` when it sends one; then the code is
 * exchanged on the server with the client's secret and the PKCE verifier, and the ID token is checked (signature,
 * issuer, audience, expiry, nonce). Only then is a session started, with a new id, and the person sent to /apps, or
 * into the demo when they hold a live demo session of a demo that needs an account (they have just made one).
 * A refusal by Matura (not_a_member, ...) comes from the token endpoint: no token was issued.
 */
export async function GET(req: Request): Promise<Response> {
  const cfg = maturaConfig();
  if (!cfg) return new Response("not found", { status: 404 });
  const q = new URL(req.url).searchParams;
  const cookies = req.headers.get("cookie");

  const fail = (status: number, reason: string, title: string, lede: string) => {
    logEvent("callback", "failed", reason);
    return htmlAnswer(
      req,
      problemBody(
        title,
        lede,
        <a className="btn btn--primary" href="/auth/sign-in">
          Sign in again
        </a>,
      ),
      "Sign in",
      status,
      [clearFlowCookie(cfg)],
    );
  };
  const expired = (reason: string) =>
    fail(400, reason, "This sign-in has expired.", "It was started more than ten minutes ago, in another browser, or has already been used. Start again.");
  const broken = (status: number, reason: string) =>
    fail(status, reason, "The sign-in did not work.", `Matura's answer could not be accepted (${reason}). Start again; if it keeps happening, tell the site's operator.`);

  const flow = readFlow(cfg, cookies);
  const state = q.get("state");
  if (!flow) return expired("flow_missing");
  if (!state || !sameSecret(state, flow.state)) return expired("state_mismatch");
  if (!consumeState(flow.state)) return expired("state_replayed");
  const iss = q.get("iss");
  if (iss !== null && iss !== cfg.issuer) return broken(400, "issuer_mismatch");

  const error = q.get("error");
  if (error !== null) {
    const description = q.get("error_description") ?? "";
    if (error === "access_denied") return refused(req, cfg, REASON.test(description) ? description : "access_denied");
    return broken(400, REASON.test(error) ? error : "provider_error");
  }
  const code = q.get("code");
  if (!code || code.length > 4096) return broken(400, "no_code");

  const r = await exchangeCode(cfg, code, flow.verifier);
  if (!r.ok) {
    if (r.refused) return refused(req, cfg, r.refused);
    return broken(502, r.error);
  }
  if (!r.tokens.idToken) return broken(502, "no_id_token");
  let person;
  try {
    person = await verifyIdToken(cfg, r.tokens.idToken, { nonce: flow.nonce });
  } catch (e) {
    return broken(400, e instanceof OidcError ? e.reason : "id_token");
  }

  // a session the browser brought is ended, never reused (no fixation)
  const prior = lookupSession(cfg, cookies);
  if (prior.state === "ok") dropSession(prior.key);
  const { cookie } = startSession(cfg, person, r.tokens);
  logEvent("callback", "ok");
  const demoProduct = demoAfterSignIn(liveSession(readCookie(cookies))?.product);
  const res = redirect(demoProduct ? `/api/demo/open?product=${demoProduct}` : "/apps", 303);
  res.headers.set("Cache-Control", "no-store");
  res.headers.append("Set-Cookie", clearFlowCookie(cfg));
  res.headers.append("Set-Cookie", cookie);
  return res;
}

async function refused(req: Request, cfg: MaturaConfig, reason: string): Promise<Response> {
  logEvent("callback", "refused", reason);
  return htmlAnswer(req, await refusalBody(cfg, reason), "Your apps", 403, [clearFlowCookie(cfg)]);
}
