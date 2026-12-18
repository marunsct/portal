"use client";

import { useEffect, useState } from "react";

const WARN_MS = 5 * 60_000;

/**
 * `serverNow` (ms) is the server's clock at render time. The first render uses it on both
 * sides so hydration matches; after mounting the browser's clock takes over, and the wall-clock
 * end time is shown only then because it depends on the visitor's time zone.
 *
 * In the last five minutes a notice appears with a button that adds `extendMinutes` once
 * (`extendMinutes` 0 or `extended` true: no button). The clock itself is not a live region,
 * because a screen reader would read it out every second; only the notice is announced.
 */
export function SessionTimer({
  exp: initialExp,
  serverNow,
  extendMinutes = 0,
  extended = false,
}: {
  exp: number;
  serverNow: number;
  extendMinutes?: number;
  extended?: boolean;
}) {
  const [now, setNow] = useState(serverNow);
  const [mounted, setMounted] = useState(false);
  const [exp, setExp] = useState(initialExp);
  const [used, setUsed] = useState(extended);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    setMounted(true);
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const remaining = Math.max(0, exp * 1000 - now);
  const m = Math.floor(remaining / 60_000);
  const s = Math.floor((remaining % 60_000) / 1000);
  const ended = remaining === 0;
  const warn = !ended && remaining <= WARN_MS;
  const ends = mounted ? new Date(exp * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
  const canExtend = extendMinutes > 0 && !used;

  async function extend() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/demo/extend", { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as { exp?: number; error?: string };
      if (res.ok && body.exp) {
        setExp(body.exp);
        setUsed(true);
      } else {
        setError(body.error ?? "Could not extend the session.");
        if (res.status === 409) setUsed(true); // used up or the demo is full: do not offer it again
      }
    } catch {
      setError("Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <p className={`status ${ended ? "status--down" : "status--up"}`}>{ended ? "Session ended" : "Session active"}</p>
      <p
        style={{
          fontFamily: "var(--font-display)",
          fontSize: "2.6rem",
          fontWeight: 600,
          letterSpacing: "-0.02em",
          lineHeight: 1,
          marginTop: 8,
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {String(m).padStart(2, "0")}:{String(s).padStart(2, "0")}
      </p>
      <p className="small muted" style={{ marginTop: 4 }}>
        {ended ? "Reload this page to start another." : ends ? `Ends at ${ends}` : " "}
      </p>
      <div role="status" aria-live="polite">
        {warn && (
          <p className="notice notice--amber small" style={{ marginTop: 12 }}>
            Your session ends in {m < 1 ? "under a minute" : `${m + 1} minutes`}. Save anything you want to keep.
            {canExtend && (
              <button type="button" className="btn btn--ghost" style={{ display: "flex", marginTop: 10 }} onClick={extend} disabled={busy}>
                {busy ? "Adding time…" : `Add ${extendMinutes} minutes`}
              </button>
            )}
          </p>
        )}
        {error && <p className="notice notice--rust small" style={{ marginTop: 8 }}>{error}</p>}
      </div>
    </div>
  );
}
