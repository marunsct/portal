// Shared browser flows for the e2e scripts: start a demo session, open the product, sign in.
import fs from "node:fs";
import { sleep, www } from "./cdp.mjs";

const envFile = new URL("../../.env", import.meta.url);
const dotenv = Object.fromEntries(
  (fs.existsSync(envFile) ? fs.readFileSync(envFile, "utf8") : "")
    .split("\n")
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);
/** A setting from the environment, else the portal's .env, else the default. */
export const setting = (k, d = "") => process.env[k] || dotenv[k] || d;

/** Starts a session for the product if there is none, then follows the launch page's Open button. */
export async function startAndOpen(page, id) {
  await page.go(`${www}/demo/${id}`);
  for (let i = 0; i < 10 && !(await page.evalJs(`!!document.querySelector('form[action="/api/demo/start"], form[action="/api/demo/end"]')`)); i++) await sleep(600);
  if (await page.evalJs(`!!document.querySelector('form[action="/api/demo/start"] button:not([disabled])')`)) {
    await page.evalJs(`document.querySelector('form[action="/api/demo/start"] button[type=submit]').click()`);
    await sleep(1500);
  }
  return page.go(`${www}/api/demo/open?product=${id}`, 3500);
}

export async function endSession(page) {
  await page.go(`${www}/demo/ended`, 300);
  await page.evalJs(`fetch('/api/demo/end',{method:'POST'})`);
}

/** DevFlow login with the demo account the launch page shows. Returns the page state afterwards. */
export async function signInDevFlow(page) {
  await page.type('input[type="text"], input[name="username"], input[autocomplete="username"]', setting("DEVFLOW_DEMO_USERNAME", "demo"));
  await page.type('input[type="password"]', setting("DEVFLOW_DEMO_PASSWORD"));
  await page.clickText("button", "sign in");
  await sleep(3500);
  return page.state();
}

/** Matura's development sign-in as the demo owner the launch page shows. */
export async function signInMatura(page) {
  const set = (idx, value) =>
    page.evalJs(`(() => { const t = [...document.querySelectorAll('input')].filter((i) => i.type !== 'checkbox'); const el = t[${idx}]; if (!el) return false;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await set(0, "0192b7a4-5c1e-7d2a-9f00-4b1e2a9c0d11"); // user id
  await set(1, "demo-owner@example.test"); // email
  await set(2, "Demo Owner"); // name
  await page.clickText("button", "continue");
  await sleep(3000);
  return page.state();
}
