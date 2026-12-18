"use client";

import { useState } from "react";

/**
 * Sign out of /apps. With JavaScript: a same-origin post carrying the session's sign-out token in a header, then a
 * navigation to the address the server answers (this site, or the identity provider's sign-out page). Without: the
 * form posts the token as a field and the server answers a page on this site (a form that is redirected to the
 * provider would be blocked by the policy's form-action 'self').
 */
export function SignOutButton({ csrf }: { csrf: string }) {
  const [busy, setBusy] = useState(false);

  async function signOut(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    setBusy(true);
    try {
      const r = await fetch("/auth/sign-out", {
        method: "POST",
        credentials: "same-origin",
        headers: { "X-CSRF-Token": csrf, Accept: "application/json" },
      });
      const j = (await r.json()) as { location?: string };
      const to = j.location ?? "/";
      // only this site or an absolute http(s) address the server chose
      if (r.ok && (to.startsWith("/") ? !to.startsWith("//") : /^https?:\/\//.test(to))) {
        window.location.assign(to);
        return;
      }
    } catch {
      /* fall back to the form */
    }
    form.submit();
  }

  return (
    <form method="post" action="/auth/sign-out" onSubmit={signOut} style={{ display: "inline" }}>
      <input type="hidden" name="csrf" value={csrf} />
      <button type="submit" className="btn btn--ghost" disabled={busy}>
        Sign out
      </button>
    </form>
  );
}
