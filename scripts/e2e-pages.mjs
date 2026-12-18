// Visits every page listed in the sitemap in a real Chrome at phone and desktop widths and reports:
// horizontal overflow, console errors, failed requests, missing or duplicate <h1>, images without alt,
// Use it after any content or CSS change. (Internal link targets are checked by `npm test`.)
//   E2E_DOMAIN=localhost node scripts/e2e-pages.mjs
import { launch, watch, sleep, www } from "./lib/cdp.mjs";

const sitemap = await (await fetch(`${www}/sitemap.xml`)).text().catch(() => "");
const paths = [...new Set([...sitemap.matchAll(/<loc>https?:\/\/[^/]+(\/[^<]*)<\/loc>/g)].map((m) => m[1]).concat(["/", "/demo/ended?reason=full&product=matura", "/nope"]))];
const page = await launch({ width: 1366, height: 900 });
const w = watch(page);
const sizes = [{ name: "phone", width: 390, height: 844, mobile: true }, { name: "desktop", width: 1366, height: 900, mobile: false }];
const problems = [];

for (const size of sizes) {
  await page.send("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: size.mobile });
  for (const p of paths) {
    w.reset();
    await page.go(www + p, 700);
    const info = await page.evalJs(`(() => {
      const de = document.documentElement;
      const wide = [...document.querySelectorAll("body *")].filter((e) => { const r = e.getBoundingClientRect(); return r.right > de.clientWidth + 1 && r.width > 0 && getComputedStyle(e).position !== "fixed" && !e.closest("pre, .table-scroll, [data-allow-overflow]"); })
        .slice(0, 3).map((e) => e.tagName.toLowerCase() + "." + String(e.className).slice(0, 40));
      return JSON.stringify({
        overflow: de.scrollWidth > de.clientWidth + 1 ? de.scrollWidth + ">" + de.clientWidth : "",
        wide,
        h1: document.querySelectorAll("h1").length,
        title: document.title,
        noalt: [...document.images].filter((i) => !i.hasAttribute("alt")).length,
      });
    })()`);
    const r = JSON.parse(info);
    const probs = [...new Set(w.all())].filter((x) => !/favicon/.test(x) && !(p === "/nope" && /404/.test(x)));
    const issues = [];
    if (r.overflow) issues.push(`horizontal overflow ${r.overflow} (${r.wide.join(", ")})`);
    if (p !== "/nope" && r.h1 !== 1) issues.push(`${r.h1} <h1> elements`);
    if (!r.title) issues.push("empty <title>");
    if (r.noalt) issues.push(`${r.noalt} image(s) without alt`);
    for (const x of probs.slice(0, 3)) issues.push(x);
    if (issues.length) problems.push(`[${size.name}] ${p}: ${issues.join("; ")}`);
  }
}
page.close();
console.log(`checked ${paths.length} pages x ${sizes.length} widths`);
if (problems.length) {
  console.log(problems.join("\n"));
  process.exit(1);
}
console.log("no problems");
