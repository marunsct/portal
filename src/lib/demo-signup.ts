import { products, type ProductId } from "@/src/lib/products";

/**
 * Demos that need an account first. A product whose demo only works for a signed-in person (AgentCanvas signs in
 * through Matura) names a Matura sign-up link in DEMO_SIGNUP_URL_<PRODUCT>, e.g.
 * DEMO_SIGNUP_URL_AGENTCANVAS=https://matura.example/portal/join?code=…
 * Starting that demo sends the visitor to the link to create an account and join the demo organisation. That
 * organisation's own portal is this site, so Matura sends the new member here; signing in here then opens the demo
 * (/auth/callback). Unset: the demo starts as before.
 */
export function demoSignupUrl(product: ProductId, env: Record<string, string | undefined> = process.env): URL | null {
  const raw = env[`DEMO_SIGNUP_URL_${product.toUpperCase()}`]?.trim();
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password || !u.searchParams.get("code")) return null;
  return u;
}

/** The demo to open after a sign-in: the product of a live demo session, when that demo needs an account. */
export function demoAfterSignIn(product: ProductId | undefined, env: Record<string, string | undefined> = process.env): ProductId | null {
  return product && products.some((p) => p.id === product) && demoSignupUrl(product, env) ? product : null;
}
