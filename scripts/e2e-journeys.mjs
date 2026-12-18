// Signs in to each hosted demo through the gateway and walks its first steps, in a real Chrome.
// Reports failed requests and console errors on the way. Screenshots go to SHOT_DIR.
//   E2E_DOMAIN=localhost node scripts/e2e-journeys.mjs
// DevFlow credentials are the ones the launch page shows: DEVFLOW_DEMO_USERNAME / DEVFLOW_DEMO_PASSWORD
// from the portal's .env (or the environment).
import { launch, watch, sleep, host } from "./lib/cdp.mjs";
import { startAndOpen, signInDevFlow, signInMatura } from "./lib/flows.mjs";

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
const shot = (n) => SHOT_DIR && page.shot(`${SHOT_DIR}/journey-${n}.png`);

console.log("== DevFlow");
await step("open and sign in", async () => {
  let s = await startAndOpen(page, "devflow");
  if (!s.url.startsWith(host("devflow"))) return { ok: false, detail: s.url };
  s = await signInDevFlow(page);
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
  const s = await startAndOpen(page, "agentcanvas");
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
  let s = await startAndOpen(page, "matura");
  if (!s.url.startsWith(host("matura"))) return { ok: false, detail: s.url };
  s = await signInMatura(page);
  await shot("matura");
  return { ok: /Overview|Members|Demo/i.test(s.text) && !/Sign in as a test user/.test(s.text), detail: s.text.slice(0, 200) };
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
