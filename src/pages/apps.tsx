import type { ReactNode } from "react";
import { renderDocument, type PageContext } from "@/src/server/page";
import { PageHeader } from "@/src/ui/PageHeader";
import { Island } from "@/src/ui/Island";
import { AppTiles } from "@/src/ui/AppTiles";
import { SignOutButton } from "@/src/ui/SignOutButton";
import { redirect } from "@/src/server/respond";
import { fetchApps, fetchPortal, maturaConfig, providerSignOutUrl, type MaturaConfig } from "@/src/lib/matura";
import { clearSessionCookie, lookupSession, withAccessToken, type PortalSession } from "@/src/lib/session";
import { liveSession, readCookie } from "@/src/lib/demo";
import { demoAfterSignIn } from "@/src/lib/demo-signup";

/**
 * /apps: the signed-in page of this site as a Matura organisation's portal. Answered by a handler, not the page
 * cache: every answer is per person and `no-store`. Before sign-in it shows a link (no automatic redirect, so link
 * checkers and crawlers get a 200); a browser that brings a session cookie this process no longer holds (a restart)
 * is sent to sign in again, and so is one that holds a live demo session of a demo that needs an account: Matura
 * sends a demo's new member here, and the sign-in then opens the demo.
 */

/** An HTML answer of this site's layout that is never cached and never indexed. */
export function htmlAnswer(req: Request, body: ReactNode, title: string, status = 200, cookies: string[] = []): Response {
  const url = new URL(req.url);
  const ctx: PageContext = { url, params: {}, search: {}, cookies: {}, headers: new Headers() };
  const html = renderDocument(body, { title, noindex: true }, ctx);
  const res = new Response(html, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });
  for (const c of cookies) res.headers.append("Set-Cookie", c);
  return res;
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <section className="section" style={{ paddingTop: 0 }}>
      <div className="container stack" style={{ ["--stack-gap" as string]: "1.2rem", maxWidth: 760 }}>
        {children}
      </div>
    </section>
  );
}

export function signedOutBody(notice?: string): ReactNode {
  return (
    <>
      <PageHeader kicker="Your apps" title="Sign in to open your apps." lede="Use your Matura account. You will see the apps your organisation has given you." />
      <Shell>
        {notice && (
          <p className="notice notice--amber" role="status">
            {notice}
          </p>
        )}
        <p>
          <a className="btn btn--primary" href="/auth/sign-in">
            Sign in
          </a>
        </p>
      </Shell>
    </>
  );
}

const REFUSALS: Record<string, { title: string; lede: string; again?: string }> = {
  not_a_member: {
    title: "You are not a member of this organisation.",
    lede: "Your account is not in the organisation this portal belongs to. Sign out and use another account, or ask one of its admins to invite you.",
  },
  mfa_required: {
    title: "This organisation asks for a second factor.",
    lede: "Sign in again with your second factor (you will be asked to set one up if you have none).",
    again: "/auth/sign-in?second_factor=1",
  },
  session_expired: { title: "Your session has ended.", lede: "The organisation limits how long a session lasts. Sign in again.", again: "/auth/sign-in" },
  tenant_suspended: { title: "This organisation is suspended.", lede: "Its apps cannot be opened until it is reopened. Ask its owner." },
  tenant_pending_deletion: { title: "This organisation is being deleted.", lede: "Its apps can no longer be opened. Ask its owner." },
  user_inactive: { title: "Your account is deactivated.", lede: "Ask an admin of your organisation." },
  portal_disconnected: { title: "This portal is not connected right now.", lede: "The organisation's owner has turned it off in Matura. Try again later." },
};

/** A sign-in Matura refused. With a session the sign-out is the usual post; without, a link to the provider's page. */
export async function refusalBody(cfg: MaturaConfig, reason: string, session?: PortalSession): Promise<ReactNode> {
  const r = REFUSALS[reason] ?? {
    title: "Matura did not let you in.",
    lede: `The reason it gave: ${reason}. Sign out and try another account, or ask an admin of your organisation.`,
  };
  return (
    <>
      <PageHeader kicker="Your apps" title={r.title} lede={r.lede} />
      <Shell>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
          {r.again && (
            <a className="btn btn--primary" href={r.again}>
              Sign in again
            </a>
          )}
          {session ? (
            <Island name="SignOutButton" component={SignOutButton} props={{ csrf: session.csrf }} />
          ) : (
            <a className="btn btn--ghost" href={await providerSignOutUrl(cfg)}>
              Sign out of Matura
            </a>
          )}
        </div>
      </Shell>
    </>
  );
}

export function problemBody(title: string, lede: string, action: ReactNode): ReactNode {
  return (
    <>
      <PageHeader kicker="Your apps" title={title} lede={lede} />
      <Shell>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>{action}</div>
      </Shell>
    </>
  );
}

/** GET /apps */
export async function GET(req: Request): Promise<Response> {
  const cfg = maturaConfig();
  if (!cfg) return new Response("not found", { status: 404 });
  const look = lookupSession(cfg, req.headers.get("cookie"));
  if (look.state === "none" && demoAfterSignIn(liveSession(readCookie(req.headers.get("cookie")))?.product)) {
    const res = redirect("/auth/sign-in", 302);
    res.headers.set("Cache-Control", "no-store");
    return res;
  }
  if (look.state === "none") return htmlAnswer(req, signedOutBody(), "Your apps");
  if (look.state === "stale") {
    const res = redirect("/auth/sign-in", 302);
    res.headers.set("Cache-Control", "no-store");
    res.headers.append("Set-Cookie", clearSessionCookie(cfg));
    return res;
  }
  const { session, key } = look;
  const info = await withAccessToken(cfg, key, session, (t) => fetchPortal(cfg, t));
  const apps = info.outcome === "ok" ? await withAccessToken(cfg, key, session, (t) => fetchApps(cfg, t)) : info;

  if (info.outcome === "ok" && apps.outcome === "ok") {
    const { organisation: org, me, links } = info.value;
    return htmlAnswer(
      req,
      <>
        <section className="section" style={{ paddingBottom: 32, ...(org.accent ? { borderTop: `3px solid ${org.accent}`, ["--portal-accent" as string]: org.accent } : {}) }}>
          <div className="container stack" style={{ ["--stack-gap" as string]: "1rem" }}>
            <p className="kicker" style={{ marginBottom: 0 }}>
              Your apps
            </p>
            <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
              {org.logo && <img src={org.logo} alt="" width={48} height={48} style={{ objectFit: "contain", borderRadius: 6 }} />}
              <h1 style={{ maxWidth: "20ch" }}>{org.name}</h1>
            </div>
            {org.welcome && <p className="lede">{org.welcome}</p>}
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
              <span className="muted">Signed in as {me.name ?? session.name ?? me.email ?? session.email ?? "you"}</span>
              {links.account && (
                <a className="btn btn--ghost" href={links.account} rel="noopener noreferrer">
                  My account
                </a>
              )}
              {links.manage && (
                <a className="btn btn--ghost" href={links.manage} rel="noopener noreferrer">
                  Manage organisation
                </a>
              )}
              <Island name="SignOutButton" component={SignOutButton} props={{ csrf: session.csrf }} />
            </div>
          </div>
        </section>
        <section className="section" style={{ paddingTop: 0, ...(org.accent ? { ["--portal-accent" as string]: org.accent } : {}) }}>
          <div className="container">
            <Island name="AppTiles" component={AppTiles} props={{ items: apps.value, ...(org.supportUrl ? { supportUrl: org.supportUrl } : {}) }} />
          </div>
        </section>
      </>,
      org.name,
    );
  }

  const out = info.outcome === "ok" ? apps : info;
  if (out.outcome === "ended") {
    return htmlAnswer(req, signedOutBody("Your session has ended. Sign in again to open your apps."), "Your apps", 200, [clearSessionCookie(cfg)]);
  }
  if (out.outcome === "refused") {
    return htmlAnswer(req, await refusalBody(cfg, out.reason), "Your apps", 403, [clearSessionCookie(cfg)]);
  }
  if (out.outcome === "failed" && out.status === 404) {
    // Matura answers 404 to someone who is not (or no longer) a member, as for an unknown organisation
    return htmlAnswer(req, await refusalBody(cfg, "not_a_member", session), "Your apps", 403);
  }
  if (out.outcome === "failed" && out.status === 403) {
    return htmlAnswer(
      req,
      problemBody(
        "Your apps cannot be opened right now.",
        "Matura refused: the organisation may be suspended, your account deactivated, or your address not on the organisation's allow-list.",
        <Island name="SignOutButton" component={SignOutButton} props={{ csrf: session.csrf }} />,
      ),
      "Your apps",
      403,
    );
  }
  if (out.outcome === "failed" && out.status === 401) {
    return htmlAnswer(
      req,
      problemBody(
        "Matura did not accept this sign-in.",
        "The portal's settings may point at another Matura than the one you signed in with. Tell the site's operator.",
        <Island name="SignOutButton" component={SignOutButton} props={{ csrf: session.csrf }} />,
      ),
      "Your apps",
      502,
    );
  }
  return htmlAnswer(
    req,
    problemBody(
      "Your apps cannot be shown right now.",
      "Matura could not be reached. Try again in a moment.",
      <a className="btn btn--primary" href="/apps">
        Try again
      </a>,
    ),
    "Your apps",
    503,
  );
}
