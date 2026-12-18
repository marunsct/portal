"use client";

import { useEffect, useState } from "react";
import type { AppTile } from "@/src/lib/matura";
import styles from "./AppTiles.module.css";

const REFRESH_MS = 60_000;

/**
 * The apps a signed-in person may open, as tiles. Rendered on the server with the list Matura gave; in the browser it
 * asks this site (/api/portal/apps, never Matura directly) again every minute and when the tab comes back, so a role
 * given or taken away shows without a reload. Every address was checked on the server (http(s) links, inline images).
 */
export function AppTiles({ items: initial, supportUrl }: { items: AppTile[]; supportUrl?: string }) {
  const [items, setItems] = useState(initial);
  const [ended, setEnded] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const r = await fetch("/api/portal/apps", { cache: "no-store", credentials: "same-origin", headers: { Accept: "application/json" } });
        if (!alive) return;
        if (r.status === 401) setEnded(true);
        else if (r.ok) {
          const j = (await r.json()) as { items?: AppTile[] };
          if (alive && Array.isArray(j.items)) setItems(j.items);
        }
      } catch {
        /* keep what is shown */
      }
    };
    const t = setInterval(load, REFRESH_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      alive = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", load);
    };
  }, []);

  return (
    <div className="stack" style={{ ["--stack-gap" as string]: "1.2rem" }}>
      {ended && (
        <p className="notice notice--amber" role="status">
          Your session has ended. <a href="/auth/sign-in">Sign in again</a> to keep using your apps.
        </p>
      )}
      {items.length === 0 ? (
        <div className={styles.empty}>
          <h2 className="h4">No apps yet</h2>
          <p className="muted">You have no access to an app in this organisation yet. Ask one of its admins.</p>
          {supportUrl && (
            <p>
              <a className="btn btn--ghost" href={supportUrl} rel="noopener noreferrer">
                Contact support
              </a>
            </p>
          )}
        </div>
      ) : (
        <ul className={styles.grid} aria-label="Your apps">
          {items.map((it) => {
            const body = (
              <>
                <span className={styles.icon} aria-hidden="true">
                  {it.icon ? <img src={it.icon} alt="" width={40} height={40} /> : <span className={styles.monogram}>{it.name.slice(0, 1).toUpperCase()}</span>}
                </span>
                <span className={styles.text}>
                  <span className={styles.name}>{it.name}</span>
                  {it.description && <span className={styles.description}>{it.description}</span>}
                  {it.roles.length > 0 && <span className={styles.roles}>{it.roles.join(", ")}</span>}
                  {!it.ready && <span className={styles.badge}>Being set up</span>}
                </span>
              </>
            );
            return (
              <li key={it.app}>
                {it.url ? (
                  <a className={styles.tile} href={it.url} rel="noopener noreferrer">
                    {body}
                  </a>
                ) : (
                  <div className={`${styles.tile} ${styles.inert}`} aria-disabled="true">
                    {body}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
