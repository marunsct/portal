// Real-browser end-to-end check of the demo gate (no dependencies: drives Chrome over DevTools).
//
// Needs the stack running on a made-up domain so cookies can be shared across hosts:
//   .env: PUBLIC_DOMAIN=ownstack.test  DEMO_ZONE=demo.ownstack.test  (gate enabled)
//   docker compose up -d
//   node scripts/e2e-gate.mjs          # SHOT_DIR=/some/dir also saves screenshots
// Chrome resolves *.ownstack.test to 127.0.0.1 itself, so /etc/hosts is untouched.
import { spawn } from "node:child_process";
const port = 9333;
const chrome = spawn("google-chrome", ["--headless=new", "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`,
  "--host-resolver-rules=MAP *.ownstack.test 127.0.0.1", "--user-data-dir=/tmp/e2e-profile-" + Date.now(), "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let targets;
for (let i = 0; i < 50; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); if (targets.length) break; } catch {} await sleep(200); }
const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pending = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evalJs = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const go = async (url) => { await send("Page.navigate", { url }); await sleep(1800); return { url: await evalJs("location.href"), title: await evalJs("document.title"), text: await evalJs("document.body.innerText.slice(0,400)") }; };
await send("Page.enable"); await send("Runtime.enable");
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(ok ? "PASS" : "FAIL", name, ok ? "" : extra); };

let r = await go("http://canvas.demo.ownstack.test/");
check("anonymous visit to demo host lands on launch page", /www\.ownstack\.test\/demo\/agentcanvas\?reason=none/.test(r.url), r.url);

r = await go("http://www.ownstack.test/demo/agentcanvas");
check("launch page shows start button", /Start a 45-minute session/.test(r.text), r.text);
await evalJs(`document.querySelector('form[action="/api/demo/start"] button[type=submit]').click()`);
await sleep(1800);
r = { url: await evalJs("location.href"), text: await evalJs("document.body.innerText.slice(0,400)") };
if (process.env.SHOT_DIR) { const { data } = (await send("Page.captureScreenshot", { format: "png" })).result; (await import("node:fs")).writeFileSync(process.env.SHOT_DIR + "/live.png", Buffer.from(data, "base64")); }
check("starting a session shows the live state", /session is live/.test(r.text), r.text);
const cookies = (await send("Network.getAllCookies")).result.cookies.filter((c) => c.name === "ownstack_demo");
check("cookie is scoped to the parent domain", cookies[0]?.domain === ".ownstack.test", JSON.stringify(cookies[0]));
check("cookie is HttpOnly", cookies[0]?.httpOnly === true);

r = await go("http://canvas.demo.ownstack.test/");
check("demo host opens with a live session", /canvas\.demo\.ownstack\.test/.test(r.url) && !/reason=/.test(r.url), r.url + " " + r.text);
r = await go("http://devflow.demo.ownstack.test/");
check("session for another product is bounced", /www\.ownstack\.test\/demo\/devflow\?reason=other/.test(r.url), r.url);

r = await go("http://www.ownstack.test/demo/agentcanvas");
check("timer island renders", /\d+:\d\d|minute/i.test(r.text), r.text);
await evalJs(`document.querySelector('form[action="/api/demo/end"] button').click()`);
await sleep(1800);
r = { url: await evalJs("location.href"), text: await evalJs("document.body.innerText.slice(0,300)") };
check("ending lands on the ended page", /demo\/ended/.test(r.url), r.url);
r = await go("http://canvas.demo.ownstack.test/");
check("after ending, the demo host is gated again", /reason=none/.test(r.url), r.url);

ws.close(); chrome.kill();
console.log(results.every(Boolean) ? "ALL PASSED" : "FAILURES");
process.exit(results.every(Boolean) ? 0 : 1);
