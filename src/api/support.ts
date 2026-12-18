import { appendJsonl, rateLimited } from "@/src/lib/store";
import { company } from "@/site.config";

/**
 * POST /api/support — stores a ticket in /data/tickets.jsonl and, when
 * SUPPORT_WEBHOOK_URL is set, forwards it there. Returns { ticket }.
 *
 * Forwarding is optional on purpose: a fresh install works with just the file, and
 * `npm run tickets` lists it (docs/OPERATIONS.md).
 */
export async function POST(req: Request) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  if (rateLimited(`support:${ip}`, 5, 10 * 60_000)) {
    return Response.json({ error: "Too many requests from this address. Please wait a few minutes." }, { status: 429 });
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return Response.json({ error: "Could not read the request body." }, { status: 400 });
  }
  const get = (k: string, max = 500) => String(form.get(k) ?? "").trim().slice(0, max);

  if (get("website")) return Response.json({ ticket: fakeTicket() }); // honeypot: pretend success

  const name = get("name", 200);
  const email = get("email", 200);
  const subject = get("subject", 160);
  const message = get("message", 8000);
  if (!name || !email || !subject || !message) {
    return Response.json({ error: "Name, email, subject and details are required." }, { status: 400 });
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return Response.json({ error: "That email address does not look valid." }, { status: 400 });
  }

  const ticket = newTicketId();
  const record = {
    ticket,
    topic: get("topic", 40),
    product: get("product", 40),
    plan: get("plan", 40),
    name,
    email,
    company: get("company", 200),
    subject,
    message,
    ip,
    ua: (req.headers.get("user-agent") ?? "").slice(0, 300),
  };
  appendJsonl("tickets.jsonl", record);

  try {
    await forwardByEmail(record);
  } catch (err) {
    console.error(`support: could not forward ${ticket} (it is saved in tickets.jsonl):`, err);
  }

  return Response.json({ ticket });
}

function newTicketId() {
  const d = new Date();
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `OS-${ymd}-${rand}`;
}
function fakeTicket() {
  return newTicketId();
}

/**
 * Optional forwarding without a dependency: if SUPPORT_WEBHOOK_URL is set the ticket is POSTed as
 * JSON. A Slack incoming webhook reads `text`; Zapier, n8n or a helpdesk can read the rest, and an
 * email relay can use `to` and `subject`. The file in /data stays the source of truth, so a
 * failure here is logged with the ticket id and never reaches the visitor.
 */
async function forwardByEmail(record: Record<string, string>) {
  const url = process.env.SUPPORT_WEBHOOK_URL;
  if (!url) return;
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(5000),
    body: JSON.stringify({
      to: company.emails.support,
      subject: `[${record.ticket}] ${record.subject}`,
      text: `${record.name} <${record.email}> ${record.company ? `(${record.company})` : ""}\nTopic: ${record.topic} Product: ${record.product} Plan: ${record.plan}\n\n${record.message}`,
      record,
    }),
  });
  // fetch only throws on network errors; a 4xx/5xx from the webhook is just as lost.
  if (!res.ok) throw new Error(`webhook answered ${res.status}`);
}
