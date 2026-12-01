import { fetchApps, maturaConfig } from "@/src/lib/matura";
import { clearSessionCookie, lookupSession, withAccessToken } from "@/src/lib/session";

function json(status: number, body: unknown, cookies: string[] = []): Response {
  const res = new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
  for (const c of cookies) res.headers.append("Set-Cookie", c);
  return res;
}

/**
 * GET /api/portal/apps: the signed-in person's tiles, for the island on /apps that refreshes them. Same origin only
 * (no CORS headers; a cross-site fetch is refused outright when the browser says so). 401 when there is no session.
 */
export async function GET(req: Request): Promise<Response> {
  const cfg = maturaConfig();
  if (!cfg) return new Response("not found", { status: 404 });
  const site = req.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") return json(403, { error: "cross_site" });
  const look = lookupSession(cfg, req.headers.get("cookie"));
  if (look.state !== "ok") return json(401, { error: "signed_out" }, look.state === "stale" ? [clearSessionCookie(cfg)] : []);
  const r = await withAccessToken(cfg, look.key, look.session, (t) => fetchApps(cfg, t));
  switch (r.outcome) {
    case "ok":
      return json(200, { items: r.value });
    case "ended":
      return json(401, { error: "signed_out" }, [clearSessionCookie(cfg)]);
    case "refused":
      return json(403, { error: r.reason }, [clearSessionCookie(cfg)]);
    default:
      if (r.status === 404) return json(403, { error: "not_a_member" });
      if (r.status === 401 || r.status === 403) return json(403, { error: "refused" });
      return json(502, { error: "unavailable" });
  }
}
