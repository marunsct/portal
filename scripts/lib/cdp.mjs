// Tiny Chrome DevTools Protocol client for the e2e scripts (no dependencies).
// Chrome resolves *.ownstack.test to 127.0.0.1 itself, so /etc/hosts is untouched.

export const DOMAIN = process.env.E2E_DOMAIN ?? "ownstack.test";
// Plain localhost is served over http (Chrome treats *.localhost as secure); made-up domains over local https.
export const SCHEME = process.env.E2E_SCHEME ?? (DOMAIN === "localhost" ? "http" : "https");
export const www = `${SCHEME}://www.${DOMAIN}`;
export const host = (h) => `${SCHEME}://${h}.demo.${DOMAIN}`;
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launch({ port = 9300 + Math.floor(Math.random() * 600), width = 1280, height = 900, hostRule = `MAP *.${process.env.E2E_DOMAIN ?? "ownstack.test"} 127.0.0.1` } = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-profile-"));
  const chrome = spawn(
    "google-chrome",
    ["--headless=new", "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`, `--window-size=${width},${height}`,
      `--host-resolver-rules=${hostRule}`,
      // Caddy signs .test names with its own local CA, which Chrome does not know.
      "--ignore-certificate-errors", `--user-data-dir=${profile}`, "about:blank"],
    // Own process group: `google-chrome` is a wrapper script, and killing only it would leak the browser
    // (and the next run would attach to that stale one, with its old cookies).
    { stdio: "ignore", detached: true },
  );
  const killChrome = () => {
    try {
      process.kill(-chrome.pid, "SIGKILL");
    } catch {}
  };
  process.on("exit", killChrome);
  let targets;
  for (let i = 0; i < 60; i++) {
    try {
      targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      if (targets.some((t) => t.type === "page")) break;
    } catch {}
    await sleep(200);
  }
  if (!targets) throw new Error("Chrome did not start");
  const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const pending = new Map();
  const listeners = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) {
      pending.get(d.id)(d);
      pending.delete(d.id);
    } else if (d.method) listeners.forEach((l) => l(d));
  };
  const send = (method, params = {}) =>
    new Promise((r) => {
      const i = ++id;
      pending.set(i, r);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  const evalJs = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Log.enable");
  // Caddy signs .test names with its own local CA, which Chrome does not know.
  await send("Security.setIgnoreCertificateErrors", { ignore: true });

  const page = {
    send,
    evalJs,
    on: (fn) => listeners.push(fn),
    async go(url, settle = 1800) {
      await send("Page.navigate", { url });
      await sleep(settle);
      return page.state();
    },
    async state() {
      return { url: await evalJs("location.href"), title: await evalJs("document.title"), text: await evalJs("document.body ? document.body.innerText.slice(0,600) : ''") };
    },
    /** Set an input's value the way a user typing would (works with React-controlled inputs). */
    async type(selector, value) {
      return evalJs(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false;
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
    },
    /** Click the first visible element of the given tag whose text matches. */
    async clickText(tag, re) {
      return evalJs(`(() => { const re = new RegExp(${JSON.stringify(re)}, "i");
        const el = [...document.querySelectorAll(${JSON.stringify(tag)})].find((e) => re.test(e.innerText || e.textContent || "") && e.offsetParent !== null);
        if (!el) return false; el.click(); return true; })()`);
    },
    async shot(file, quality = 85) {
      const format = file.endsWith(".webp") ? "webp" : file.endsWith(".jpg") ? "jpeg" : "png";
      const { data } = (await send("Page.captureScreenshot", { format, ...(format === "png" ? {} : { quality }) })).result;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(data, "base64"));
    },
    async cookies(name) {
      return (await send("Network.getAllCookies")).result.cookies.filter((c) => !name || c.name === name);
    },
    close() {
      ws.close();
      killChrome();
    },
  };
  return page;
}

/** Collects console errors, failed requests and HTTP >= 400 responses between reset() calls. */
export function watch(page) {
  let problems = [];
  const urls = new Map();
  page.on((d) => {
    if (d.method === "Network.requestWillBeSent") urls.set(d.params.requestId, d.params.request.url);
    if (d.method === "Network.responseReceived" && d.params.response.status >= 400) problems.push(`HTTP ${d.params.response.status} ${d.params.response.url}`);
    if (d.method === "Network.loadingFailed" && !d.params.canceled) problems.push(`FAILED ${urls.get(d.params.requestId) ?? ""} (${d.params.errorText})`);
    if (d.method === "Runtime.exceptionThrown") problems.push(`EXCEPTION ${d.params.exceptionDetails.text} ${d.params.exceptionDetails.exception?.description?.slice(0, 160) ?? ""}`);
    // Chrome ignores COOP on plain-http origins; that is expected on the .test setup.
    if (d.method === "Log.entryAdded" && d.params.entry.level === "error" && !/Cross-Origin-Opener-Policy/.test(d.params.entry.text)) problems.push(`CONSOLE ${d.params.entry.text.slice(0, 200)} ${d.params.entry.url ?? ""}`);
  });
  return { take: () => ((problems = problems.length ? [] : problems), problems), reset: () => (problems = []), all: () => problems };
}
