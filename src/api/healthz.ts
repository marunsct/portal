/** GET /healthz — liveness for the container health check. Deliberately touches nothing else. */
export function GET() {
  return new Response("ok", { headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } });
}
