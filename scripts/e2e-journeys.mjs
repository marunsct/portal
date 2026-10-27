// Signs in to each hosted demo through the gateway and walks its first steps, in a real Chrome.
// Reports failed requests and console errors on the way. Screenshots go to SHOT_DIR.
//   E2E_DOMAIN=localhost node scripts/e2e-journeys.mjs
// DevFlow credentials are the ones the launch page shows: DEVFLOW_DEMO_USERNAME / DEVFLOW_DEMO_PASSWORD
// from the portal's .env (or the environment).
import fs from "node:fs";
import { launch, watch, sleep, www, host } from "./lib/cdp.mjs";

const dotenv = Object.fromEntries(
  (fs.existsSync(new URL("../.env", import.meta.url)) ? fs.readFileSync(new URL("../.env", import.meta.url), "utf8") : "")
    .split("\n").filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);
const cred = (k, d) => process.env[k] || dotenv[k] || d;

const SHOT_DIR = process.env.SHOT_DIR;
const page = await launch({ width: 1366, height: 900 });
const w = watch(page);
let failed = 0;
const step = async (name, fn) => {
  w.reset();
  let ok = false, detail = "";
  try {
    const r = await fn();
    ok = r === true || (r && r.ok);
    detail = r && r.detail ? r.detail : "";
  } catch (e) {
    detail = String(e);
  }
  const probs = [...new Set(w.all())].filter((x) => !/favicon/.test(x));
  console.log(ok ? "PASS" : "FAIL", name, ok ? "" : detail);
  for (const x of probs.slice(0, 6)) console.log("     !", x);
  if (!ok || probs.length) failed++;
  return ok;
};
const startAndOpen = async (id, hostKey) => {
  await page.go(`${www}/demo/${id}`);
  for (let i = 0; i < 10 && !(await page.evalJs(`!!document.querySelector('form[action="/api/demo/start"], form[action="/api/demo/end"]')`)); i++) await sleep(600);
  if (await page.evalJs(`!!document.querySelector('form[action="/api/demo/start"] button:not([disabled])')`)) {
    await page.evalJs(`document.querySelector('form[action="/api/demo/start"] button[type=submit]').click()`);
    await sleep(1500);
  }
  return page.go(`${www}/api/demo/open?product=${id}`, 3500);
};
const shot = (n) => SHOT_DIR && page.shot(`${SHOT_DIR}/journey-${n}.png`);

console.log("== DevFlow");
await step("open and sign in", async () => {
  let s = await startAndOpen("devflow", "devflow");
  if (!s.url.startsWith(host("devflow"))) return { ok: false, detail: s.url };
  await page.type('input[type="text"], input[name="username"], input[autocomplete="username"]', cred("DEVFLOW_DEMO_USERNAME", "demo"));
  await page.type('input[type="password"]', cred("DEVFLOW_DEMO_PASSWORD", ""));
  await page.clickText("button", "sign in");
  await sleep(3500);
  s = await page.state();
  await shot("devflow");
  return { ok: !/\/login/.test(s.url), detail: `still on ${s.url}: ${s.text.slice(0, 120)}` };
});
await step("dashboard renders", async () => {
  const s = await page.state();
  return { ok: s.text.length > 80, detail: s.text };
});
await page.evalJs(`fetch('/api/demo/end',{method:'POST'})`);

console.log("== AgentCanvas");
await step("open the workbench", async () => {
  const s = await startAndOpen("agentcanvas", "canvas");
  await shot("agentcanvas");
  return { ok: s.url.startsWith(host("canvas")) && /New workflow|workflow/i.test(s.text), detail: s.url + " " + s.text };
});
await step("playground page loads", async () => {
  const s = await page.go(`${host("canvas")}/playground`, 2500);
  await shot("agentcanvas-playground");
  return { ok: /playground/i.test(s.url + s.text), detail: s.url + " " + s.text.slice(0, 150) };
});
await step("audit log loads", async () => {
  const s = await page.go(`${host("canvas")}/audit`, 2500);
  await shot("agentcanvas-audit");
  return { ok: /audit/i.test(s.text), detail: s.url + " " + s.text.slice(0, 150) };
});

console.log("== Matura");
await step("dev sign-in as the demo owner", async () => {
  let s = await startAndOpen("matura", "matura");
  if (!s.url.startsWith(host("matura"))) return { ok: false, detail: s.url };
  await page.type('input[placeholder*="owner@"], input[type="email"]', "demo-owner@example.test");
  const inputs = await page.evalJs(`[...document.querySelectorAll('input')].map(i => i.type + ':' + (i.placeholder||'') + ':' + i.value.slice(0,8))`);
  await page.evalJs(`(() => { const i = [...document.querySelectorAll('input')]; i[0].focus(); })()`);
  await page.type("input:not([type]), input[type=text]", "0192b7a4-5c1e-7d2a-9f00-4b1e2a9c0d11");
  // third text field is the name
  await page.evalJs(`(() => { const t = [...document.querySelectorAll('input')].filter(i => i.type === 'text' || !i.type); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; if (t[1]) { set.call(t[t.length-1], 'Demo Owner'); t[t.length-1].dispatchEvent(new Event('input',{bubbles:true})); } })()`);
  await page.clickText("button", "continue");
  await sleep(3000);
  s = await page.state();
  await shot("matura");
  return { ok: /Overview|Members|Demo/i.test(s.text) && !/Sign in as a test user/.test(s.text), detail: s.text.slice(0, 200) + " inputs=" + JSON.stringify(inputs) };
});
await step("members page lists the owner", async () => {
  await page.clickText("a, button", "^Members$");
  await sleep(2000);
  const s = await page.state();
  await shot("matura-members");
  return { ok: /Demo Owner|demo-owner|owner/i.test(s.text), detail: s.text.slice(0, 200) };
});

page.close();
console.log(failed ? `\n${failed} step(s) with problems` : "\nAll journeys passed");
process.exit(failed ? 1 : 0);
