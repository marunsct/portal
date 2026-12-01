import { redirect } from "@/src/server/respond";
import { authorizationUrl, logEvent, maturaConfig, OidcError, randomToken } from "@/src/lib/matura";
import { flowCookie } from "@/src/lib/session";
import { htmlAnswer, problemBody } from "@/src/pages/apps";

/**
 * GET /auth/sign-in: starts a sign-in with Matura. A fresh state, nonce and PKCE verifier (S256) go into the
 * encrypted flow cookie; the browser goes to the provider with the challenge. Nothing the request carries decides
 * where the sign-in returns: the redirect URI is the configured one, and the person always lands on /apps.
 * `?second_factor=1` asks the provider for a second factor (acr_values=2), for an organisation that requires one.
 */
export async function GET(req: Request): Promise<Response> {
  const cfg = maturaConfig();
  if (!cfg) return new Response("not found", { status: 404 });
  const flow = { state: randomToken(), nonce: randomToken(), verifier: randomToken() };
  const secondFactor = new URL(req.url).searchParams.get("second_factor") === "1";
  let location: string;
  try {
    location = await authorizationUrl(cfg, { ...flow, secondFactor });
  } catch (e) {
    logEvent("sign_in", "unavailable", e instanceof OidcError ? e.reason : "error");
    return htmlAnswer(
      req,
      problemBody(
        "Sign-in is not available right now.",
        "Matura's sign-in could not be reached. Try again in a moment.",
        <a className="btn btn--primary" href="/auth/sign-in">
          Try again
        </a>,
      ),
      "Sign in",
      503,
    );
  }
  const res = redirect(location, 302);
  res.headers.set("Cache-Control", "no-store");
  res.headers.append("Set-Cookie", flowCookie(cfg, flow));
  return res;
}
