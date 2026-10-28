// Real-browser end-to-end check of the demo gate (no dependencies: drives Chrome over DevTools).
// Run it against either setup; Chrome resolves *.ownstack.test itself, so /etc/hosts is untouched.
//
// A. Default local setup (http://localhost, no .env changes; host-only cookies + session handoff):
//      docker compose up -d --build
//      E2E_DOMAIN=localhost node scripts/e2e-gate.mjs
//
// B. Production-like HTTPS rehearsal (shared parent-domain Secure cookie):
//      .env: PUBLIC_DOMAIN=ownstack.test  DEMO_ZONE=demo.ownstack.test  SITE_ADDRESS_PREFIX=
//            DEMO_SCHEME=https  GATEWAY_LOCAL_CERTS=local_certs
//      docker compose up -d && docker compose restart gateway
//      node scripts/e2e-gate.mjs
//
// SHOT_DIR=/some/dir also saves a screenshot of the live-session page.
import { launch, sleep, SCHEME, DOMAIN, www, host } from "./lib/cdp.mjs";

const sharedCookie = DOMAIN !== "localhost";
const page = await launch();
const results = [];
const check = (name, ok, extra = "") => {
  results.push(ok);
  console.log(ok ? "PASS" : "FAIL", name, ok ? "" : extra);
};
const click = (sel) => page.evalJs(`document.querySelector(${JSON.stringify(sel)}).click()`);
console.log(`mode: ${sharedCookie ? "shared parent-domain cookie" : "host-only cookies + handoff"} (${SCHEME}://*.${DOMAIN})\n`);

let r = await page.go(`${host("canvas")}/`);
check("anonymous visit to demo host lands on launch page", new RegExp(`www\\.${DOMAIN}/demo/agentcanvas\\?reason=none`).test(r.url), r.url);

r = await page.go(`${www}/demo/agentcanvas`);
check("launch page shows start button", /Start a 45-minute session/.test(r.text), r.text);
await click('form[action="/api/demo/start"] button[type=submit]');
await sleep(1800);
r = await page.state();
if (process.env.SHOT_DIR) await page.shot(`${process.env.SHOT_DIR}/live.png`);
check("starting a session shows the live state", /session is live/.test(r.text), r.text);
const cookies = await page.cookies("ownstack_demo");
check("session cookie is HttpOnly", cookies[0]?.httpOnly === true, JSON.stringify(cookies[0]));
if (sharedCookie) check("cookie is scoped to the parent domain", cookies[0]?.domain === `.${DOMAIN}`, JSON.stringify(cookies[0]));
check("cookie is Secure on https", SCHEME !== "https" || cookies[0]?.secure === true);

// The launch page's Open button: direct in production, via the one-minute handoff locally.
r = await page.go(`${www}/api/demo/open?product=agentcanvas`, 2500);
check("Open lands in the product, not back on the launch page", r.url.startsWith(host("canvas")) && !/reason=/.test(r.url), r.url + " " + r.text);
r = await page.go(`${host("canvas")}/`);
check("demo host stays open on later visits", r.url.startsWith(host("canvas")), r.url);
r = await page.go(`${host("devflow")}/`);
check("session for another product is bounced", new RegExp(`www\\.${DOMAIN}/demo/devflow\\?reason=(other|none)`).test(r.url), r.url);

if (!sharedCookie) {
  // The handoff token is single-host and short-lived: a replay on another host must fail.
  const tok = new URL((await page.send("Page.getNavigationHistory")).result.entries.find((e) => /__ownstack\/enter/.test(e.url))?.url ?? `${host("canvas")}/__ownstack/enter?t=x`).searchParams.get("t") ?? "x";
  r = await page.go(`${host("devflow")}/__ownstack/enter?t=${encodeURIComponent(tok)}`, 800);
  check("handoff token cannot be replayed on another host", /expired/i.test(r.text), r.text);
  r = await page.go(`${host("canvas")}/__ownstack/enter?t=garbage`, 800);
  check("garbage handoff token is refused", /expired/i.test(r.text), r.text);
}

r = await page.go(`${www}/demo/agentcanvas`);
check("timer island renders", /\d+:\d\d|minute/i.test(r.text), r.text);
// Expiry warning: move this page's clock to four minutes before the end, as if time had passed.
{
  const exp = await page.evalJs(`JSON.parse(document.querySelector('[data-island="SessionTimer"]').dataset.props).exp`);
  const shift = await page.evalJs(`${exp} * 1000 - Date.now() - 4 * 60000`);
  const { result } = await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => { const n = Date.now.bind(Date); Date.now = () => n() + ${shift}; })()` });
  r = await page.go(`${www}/demo/agentcanvas`, 2500);
  const text = () => page.evalJs(`document.querySelector('[role="status"]')?.innerText ?? ''`);
  check("a warning appears in the last five minutes, with an add-time button", /ends in \d+ minutes?/.test(await text()) && /Add \d+ minutes/.test(await text()), await text());
  if (process.env.SHOT_DIR) await page.shot(`${process.env.SHOT_DIR}/gate-expiry-warning.png`);
  check("the clock itself is not a live region", (await page.evalJs(`document.querySelectorAll('[aria-live]').length`)) === 1);
  await page.clickText("button", "^add \\d+ minutes");
  await sleep(1200);
  const left = await page.evalJs(`(() => { const m = /(\\d\\d):(\\d\\d)/.exec(document.body.innerText); return m ? Number(m[1]) : -1; })()`);
  check("adding time moves the end and clears the warning", left >= 15 && !/ends in/.test(await text()), `minutes left ${left}: ${await text()}`);
  await page.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: result.identifier });
  r = await page.go(`${www}/demo/agentcanvas`, 1500);
  check("the extension survives a reload and is not offered twice", /Session active/.test(r.text) && !(await page.evalJs(`!!document.querySelector('[role="status"] button')`)), r.text.slice(0, 120));
}
await click('form[action="/api/demo/end"] button');
await sleep(1800);
r = await page.state();
check("ending lands on the ended page", /demo\/ended/.test(r.url), r.url);
r = await page.go(`${host("canvas")}/`);
check("after ending, the demo host is gated again", /reason=(none|expired)/.test(r.url), r.url);

page.close();
console.log(results.every(Boolean) ? "ALL PASSED" : "FAILURES");
process.exit(results.every(Boolean) ? 0 : 1);
