import { redirect } from "@/src/server/respond";
import { cookieHeader, redeemEnterToken, tokenForSession } from "@/src/lib/demo";

/**
 * GET /api/demo/enter?t=<token> — reached through the gateway at <demo host>/__ownstack/enter.
 * Exchanges a one-minute handoff token (bound to this host) for this host's own session cookie
 * and sends the visitor to the product. Only used where the portal's cookie cannot be shared.
 */
export async function GET(req: Request) {
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "";
  const session = redeemEnterToken(new URL(req.url).searchParams.get("t"), host);
  if (!session) {
    return new Response("This link has expired. Go back to the demo page and press Open again.", {
      status: 410,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
  const res = redirect("/", 303);
  res.headers.set("Cache-Control", "no-store");
  res.headers.append("Set-Cookie", cookieHeader(tokenForSession(session), session.exp));
  return res;
}
