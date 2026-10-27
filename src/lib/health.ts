import type { ProductId } from "./products";

const upstreamEnv: Record<ProductId, string> = {
  devflow: "DEVFLOW_UPSTREAM",
  agentcanvas: "AGENTCANVAS_UPSTREAM",
  matura: "MATURA_UPSTREAM",
};

const healthPath: Record<ProductId, string> = {
  devflow: "/api/health",
  agentcanvas: "/", // the web container's nginx; API health is internal
  matura: "/healthz/live",
};

export type Health = "up" | "down" | "unknown";

async function probe(product: ProductId): Promise<Health> {
  const base = process.env[upstreamEnv[product]];
  if (!base) return "unknown";
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 2500);
  try {
    const res = await fetch(base.replace(/\/$/, "") + healthPath[product], {
      signal: ctrl.signal,
      cache: "no-store",
      redirect: "manual",
    });
    // Only a real answer from the product counts. A 404 means something else owns the port
    // (a stale upstream setting), and 5xx means the product itself is unwell.
    return res.status >= 200 && res.status < 400 ? "up" : "down";
  } catch {
    return "down";
  } finally {
    clearTimeout(t);
  }
}

const cache = new Map<ProductId, { at: number; value: Promise<Health> }>();

/** Upstream health, cached for 10 seconds so page loads and the status poll share one probe. */
export function productHealth(product: ProductId): Promise<Health> {
  const hit = cache.get(product);
  if (hit && Date.now() - hit.at < 10_000) return hit.value;
  const value = probe(product);
  cache.set(product, { at: Date.now(), value });
  return value;
}
