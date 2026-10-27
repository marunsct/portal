import { redirect } from "@/src/server/respond";
import { hostOnlyMode, issueEnterToken, liveSession, readCookie } from "@/src/lib/demo";
import { productById, type ProductId } from "@/src/lib/products";
import { demo, demoUrl } from "@/site.config";

/**
 * GET /api/demo/open?product=<id> — the launch page's "Open" button.
 * With a shared parent-domain cookie (production) it simply goes to the demo host. When the
 * cookie cannot be shared (local *.localhost) it first hands the session over to that host.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const id = url.searchParams.get("product") as ProductId | null;
  const product = id ? productById[id] : undefined;
  if (!product) return new Response("unknown product", { status: 404 });

  const session = liveSession(readCookie(req.headers.get("cookie")));
  if (!session || session.product !== product.id) {
    const back = new URL(`/demo/${product.id}`, url);
    back.searchParams.set("reason", session ? "other" : "none");
    return redirect(back, 303);
  }

  const target = demoUrl(product.demoHostKey);
  if (!hostOnlyMode()) return redirect(target, 303);

  const host = `${demo.hosts[product.demoHostKey]}.${demo.zone}`.toLowerCase();
  return redirect(`${target}__ownstack/enter?t=${encodeURIComponent(issueEnterToken(session, host))}`, 303);
}
