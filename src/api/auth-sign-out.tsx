import { redirect } from "@/src/server/respond";
import { logEvent, maturaConfig, providerSignOutUrl, sameSecret } from "@/src/lib/matura";
import { clearSessionCookie, endSession, lookupSession } from "@/src/lib/session";
import { htmlAnswer, problemBody } from "@/src/pages/apps";

function json(status: number, body: unknown, cookies: string[] = []): Response {
  const res = new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
  for (const c of cookies) res.headers.append("Set-Cookie", c);
  return res;
}

/**
 * POST /auth/sign-out. Only from this site: a cross-site Origin or Sec-Fetch-Site is refused, and the session's
 * sign-out token must come with the post (the header X-CSRF-Token from the page's script, or the form field csrf).
 * The session ends here and, from the server with its refresh token, at the identity provider; the answer is where
 * the browser goes next: this site's home page, or the provider's sign-out page (no token in it) when the provider
 * could not be told.
 */
export async function POST(req: Request): Promise<Response> {
  const cfg = maturaConfig();
  if (!cfg) return new Response("not found", { status: 404 });
  const origin = req.headers.get("origin");
  const site = req.headers.get("sec-fetch-site");
  if ((origin !== null && origin !== cfg.publicUrl && origin !== new URL(req.url).origin) || (site !== null && site !== "same-origin")) {
    logEvent("sign_out", "refused", "cross_site");
    return json(403, { error: "cross_site" });
  }
  const headerToken = req.headers.get("x-csrf-token");
  let token = headerToken;
  if (token === null) {
    try {
      const v = (await req.formData()).get("csrf");
      token = typeof v === "string" ? v : null;
    } catch {
      token = null;
    }
  }
  const fromScript = headerToken !== null;

  const look = lookupSession(cfg, req.headers.get("cookie"));
  if (look.state !== "ok") {
    // nothing to protect: no session here
    const cookies = look.state === "stale" ? [clearSessionCookie(cfg)] : [];
    if (fromScript) return json(200, { location: "/" }, cookies);
    const res = redirect("/", 303);
    for (const c of cookies) res.headers.append("Set-Cookie", c);
    return res;
  }
  if (!token || !sameSecret(token, look.session.csrf)) {
    logEvent("sign_out", "refused", "csrf");
    return json(403, { error: "csrf" });
  }

  const confirmed = await endSession(cfg, look.key, look.session);
  logEvent("sign_out", "ok", confirmed ? "provider_confirmed" : "provider_not_told");
  const cookies = [clearSessionCookie(cfg)];
  const location = confirmed ? "/" : await providerSignOutUrl(cfg);
  if (fromScript) return json(200, { location }, cookies);
  if (confirmed) {
    const res = redirect("/", 303);
    res.headers.append("Set-Cookie", cookies[0]);
    return res;
  }
  // without script: a page here with a link, since a form redirected to the provider would be blocked by form-action
  return htmlAnswer(
    req,
    problemBody(
      "You are signed out of this site.",
      "Matura could not be told from here. To end your Matura session as well, continue to its sign-out page.",
      <a className="btn btn--primary" href={location}>
        Sign out of Matura
      </a>,
    ),
    "Signed out",
    200,
    cookies,
  );
}
