import { extendSession, liveSession, readCookie } from "@/src/lib/demo";
import { rateLimited } from "@/src/lib/store";
import { demo } from "@/site.config";

/** POST /api/demo/extend — adds one block of time to the visitor's live session. Returns { exp } (seconds). */
export async function POST(req: Request) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  if (rateLimited(`extend:${ip}`, 10, 10 * 60_000)) {
    return Response.json({ error: "Too many requests. Try again in a few minutes." }, { status: 429 });
  }
  const session = liveSession(readCookie(req.headers.get("cookie")));
  if (!session) return Response.json({ error: "Your session has already ended." }, { status: 401 });

  const out = extendSession(session);
  if (out.ok) return Response.json({ exp: out.exp, minutes: demo.extendMinutes });
  const message = {
    off: "Extending sessions is switched off.",
    used: "This session has already been extended once.",
    full: "Every seat is in use, so this session cannot be extended. Please save your work.",
    gone: "Your session has already ended.",
  }[out.reason];
  return Response.json({ error: message }, { status: out.reason === "gone" ? 401 : 409 });
}
