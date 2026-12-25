import { redirect } from "@/src/server/respond";
import { capacity, cookieHeader, endSession, issueSession, readCookie, recordSession, liveSession } from "@/src/lib/demo";
import { productById, type ProductId } from "@/src/lib/products";
import { appendJsonl, rateLimited } from "@/src/lib/store";
import { demoSignupUrl } from "@/src/lib/demo-signup";
import { demo, demoUrl } from "@/site.config";

/**
 * POST /api/demo/start  (form or JSON)
 * body: product, optional name, email, company, consent, account
 * On success: sets the demo cookie and redirects (303) to the launch page. A demo that needs an account
 * (DEMO_SIGNUP_URL_<PRODUCT>) goes to its sign-up link instead; Matura brings the new member back to this
 * site, whose sign-in then opens the demo; account=existing skips the sign-up for a visitor who already has one.
 */
export async function POST(req: Request) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  if (rateLimited(`start:${ip}`, 20, 10 * 60_000)) {
    return Response.json({ error: "Too many demo requests from this address. Try again in a few minutes." }, { status: 429 });
  }

  const contentType = req.headers.get("content-type") ?? "";
  let fields: Record<string, string> = {};
  try {
    if (contentType.includes("application/json")) {
      const body = await req.json();
      if (body && typeof body === "object" && !Array.isArray(body)) {
        for (const [k, v] of Object.entries(body)) fields[k] = String(v ?? "");
      }
    } else {
      const form = await req.formData();
      for (const [k, v] of form.entries()) fields[k] = String(v);
    }
  } catch {
    return Response.json({ error: "Could not read the request body." }, { status: 400 });
  }

  const product = fields.product as ProductId;
  if (!productById[product]) {
    return Response.json({ error: "Unknown product." }, { status: 400 });
  }

  // Simple honeypot for bots.
  if (fields.website) return redirect(new URL(`/demo/${product}`, req.url), 303);

  const email = (fields.email ?? "").trim();
  if (demo.requireEmail) {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return Response.json({ error: "A valid email address is required to start a demo." }, { status: 400 });
    }
  }

  const signup = fields.account === "existing" ? null : demoSignupUrl(product);

  // A visitor holds at most one seat: reuse a live session for this product, release any other.
  const existing = liveSession(readCookie(req.headers.get("cookie")));
  if (existing?.product === product) {
    if (signup) return redirect(signup, 303);
    const back = new URL(`/demo/${product}`, req.url);
    back.searchParams.set("started", "1");
    return redirect(back, 303);
  }
  if (existing) endSession(existing.id, existing.product);

  const cap = capacity(product);
  if (cap.available === 0) {
    const url = new URL(`/demo/ended`, req.url);
    url.searchParams.set("reason", "full");
    url.searchParams.set("product", product);
    return redirect(url, 303);
  }

  const { session, token } = issueSession(product);
  recordSession(session);
  appendJsonl("leads.jsonl", {
    session: session.id,
    product,
    name: (fields.name ?? "").slice(0, 200),
    email: email.slice(0, 200),
    company: (fields.company ?? "").slice(0, 200),
    consent: fields.consent === "on" || fields.consent === "true",
    ip,
    ua: (req.headers.get("user-agent") ?? "").slice(0, 300),
  });

  // A demo that needs an account: create one first, then Matura sends the new member to this site.
  // Otherwise back to the launch page, now in its "session active" state: it shows the
  // credentials, the first steps and the button that opens the product itself.
  const back = new URL(`/demo/${product}`, req.url);
  back.searchParams.set("started", "1");
  const res = redirect(signup ?? back, 303);
  res.headers.append("Set-Cookie", cookieHeader(token, session.exp));
  res.headers.set("X-Demo-Target", demoUrl(productById[product].demoHostKey));
  return res;
}
