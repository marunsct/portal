// Captures real screenshots of the three products through the gateway for the product pages:
// public/screens/<product>.webp. Only read-only pages are visited; nothing is created in a product.
// Review the images before committing them: they show whatever the attached instance shows.
//
//   E2E_DOMAIN=localhost node scripts/capture-screens.mjs   (then review public/screens/*.webp)
import fs from "node:fs";
import path from "node:path";
import { launch, sleep } from "./lib/cdp.mjs";
import { startAndOpen, signInDevFlow, signInMatura, endSession } from "./lib/flows.mjs";

const out = path.resolve(import.meta.dirname, "../public/screens");
fs.mkdirSync(out, { recursive: true });
const page = await launch({ width: 1280, height: 800 });
await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

async function capture(id, prepare) {
  const s = await startAndOpen(page, id);
  await prepare(s);
  await sleep(1200);
  await page.evalJs(`window.scrollTo(0, 0)`);
  const file = path.join(out, `${id}.webp`);
  await page.shot(file, 82);
  console.log(`${id}: ${(fs.statSync(file).size / 1024).toFixed(0)} KB  ${await page.evalJs("location.href")}`);
  await endSession(page);
}

await capture("devflow", async () => {
  await signInDevFlow(page);
});
await capture("agentcanvas", async () => {
  await sleep(1500);
  // The banner names the model server of whatever instance is attached; it says nothing about the product.
  await page.evalJs(`[...document.querySelectorAll('body *')].filter((e) => e.children.length < 4 && /^New workflows use /.test((e.textContent || '').trim())).forEach((e) => (e.style.visibility = 'hidden'))`);
});
await capture("matura", async () => {
  await signInMatura(page);
  await page.clickText("a, button", "^Overview$");
});

page.close();
