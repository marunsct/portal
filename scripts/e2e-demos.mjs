// Opens each hosted demo through the gateway in a real Chrome and reports what breaks:
// HTTP errors, failed requests, console errors, a blank page. Screenshots go to SHOT_DIR.
//
// Needs the stack up (see scripts/e2e-gate.mjs for the two setups) and the products running:
//   node scripts/e2e-demos.mjs           # SHOT_DIR=/some/dir to keep screenshots
import { launch, watch, sleep, www, host } from "./lib/cdp.mjs";

const SHOT_DIR = process.env.SHOT_DIR;
const products = [
  { id: "devflow", host: "devflow", expect: /DevFlow|Sign in|Log in|Username|Runs/i },
  { id: "agentcanvas", host: "canvas", expect: /AgentCanvas|Canvas|Agents|Model|Get started/i },
  { id: "matura", host: "matura", expect: /Matura|Dev sign-in|user id|Overview/i },
];
const page = await launch();
const w = watch(page);
let failed = 0;
for (const p of products) {
  console.log(`\n== ${p.id}`);
  await page.go(`${www}/demo/${p.id}`);
  for (let i = 0; i < 10 && !(await page.evalJs(`!!document.querySelector('form[action="/api/demo/start"]')`)); i++) await sleep(700);
  const ready = await page.evalJs(`!!document.querySelector('form[action="/api/demo/start"] button:not([disabled])')`);
  if (!ready) {
    console.log("SKIP  launch page cannot start a session (product offline or full)");
    failed++;
    continue;
  }
  await page.evalJs(`document.querySelector('form[action="/api/demo/start"] button[type=submit]').click()`);
  await sleep(1800);
  w.reset();
  // The launch page's Open button: direct in production, via the session handoff on localhost.
  const s = await page.go(`${www}/api/demo/open?product=${p.id}`, 4500);
  const probs = [...new Set(w.all())];
  const ok = s.url.startsWith(host(p.host)) && p.expect.test(s.text + s.title) && s.text.trim().length > 20;
  console.log(ok ? "PASS" : "FAIL", "landed on", s.url, "|", JSON.stringify(s.title));
  if (!ok) console.log("   text:", JSON.stringify(s.text.slice(0, 160)));
  for (const x of probs.slice(0, 12)) console.log("   !", x);
  if (!ok || probs.length) failed++;
  if (SHOT_DIR) await page.shot(`${SHOT_DIR}/demo-${p.id}.png`);
  await page.evalJs(`fetch('/api/demo/end',{method:'POST'}).catch(()=>{})`);
  await page.go(`${www}/demo/${p.id}`, 600);
  await page.evalJs(`(document.querySelector('form[action="/api/demo/end"] button')||{click(){}}).click()`);
  await sleep(1200);
}
page.close();
console.log(failed ? `\n${failed} product(s) with problems` : "\nAll demos loaded cleanly");
process.exit(failed ? 1 : 0);
