import { capacity } from "@/src/lib/demo";
import { productHealth } from "@/src/lib/health";
import { productIds } from "@/src/lib/products";

export async function GET() {
  const entries = await Promise.all(
    productIds.map(async (id) => {
      const health = await productHealth(id);
      const cap = capacity(id);
      const status = health === "down" ? "down" : cap.available === 0 ? "busy" : health;
      return [id, { status, active: cap.active, max: cap.max, available: cap.available }] as const;
    }),
  );
  const body = { products: Object.fromEntries(entries), checkedAt: new Date().toISOString() };
  return Response.json(body, { headers: { "Cache-Control": "no-store" } });
}
