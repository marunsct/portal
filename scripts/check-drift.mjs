// Compares what the website says with the product repositories on this machine, and fails when
// they have moved apart. These products ship almost daily; run this before publishing content.
//
//   node scripts/check-drift.mjs            skips (exit 0) when none of the repositories is present, as in CI
//   node scripts/check-drift.mjs --strict   a missing repository is a failure
//   AGENTCANVAS_REPO=… MATURA_REPO=… DEVFLOW_REPO=… node scripts/check-drift.mjs
//
// Checks: latest released version vs the catalogue and the changelog page; default ports vs the
// catalogue and the docs; environment variables named in the docs vs the product's source.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "..");
const home = path.join(os.homedir(), "Desktop");
const repos = {
  agentcanvas: process.env.AGENTCANVAS_REPO ?? path.join(home, "AgentCanvas"),
  matura: process.env.MATURA_REPO ?? path.join(home, "Platform"),
  devflow: process.env.DEVFLOW_REPO ?? path.join(home, "langchain"),
};
if (!process.argv.includes("--strict") && !Object.values(repos).some((d) => fs.existsSync(d))) {
  console.log("none of the product repositories is present on this machine; drift check skipped (use --strict to fail instead)");
  process.exit(0);
}
const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "");
const catalogue = read(path.join(root, "src/lib/products.ts"));
const findings = [];
const note = (product, msg) => findings.push(`[${product}] ${msg}`);

function catalogueField(product, field) {
  const start = catalogue.indexOf(`id: "${product}"`);
  const end = catalogue.indexOf("\n  },", start);
  const block = catalogue.slice(start, end);
  return new RegExp(`\\n    ${field}: ("?)([^",\\n]+)\\1,`).exec(block)?.[2];
}
const walk = (d) =>
  fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])) : [];
const docsText = (product) => walk(path.join(root, "content/docs", product)).map(read).join("\n");

// ---- versions -------------------------------------------------------------------------------
{
  const log = read(path.join(repos.agentcanvas, "CHANGELOG.md"));
  const latest = /^## v(\d+\.\d+\.\d+)/m.exec(log)?.[1];
  const shown = catalogueField("agentcanvas", "version");
  const page = /title: AgentCanvas (\S+)/.exec(read(path.join(root, "content/changelog/agentcanvas.md")))?.[1];
  if (!latest) note("agentcanvas", `no released version found in ${repos.agentcanvas}/CHANGELOG.md`);
  else {
    if (shown !== latest) note("agentcanvas", `catalogue says ${shown}, the repository's latest release is ${latest}`);
    if (page !== latest) note("agentcanvas", `changelog page says ${page}, the repository's latest release is ${latest}`);
    const pinned = [...docsText("agentcanvas").matchAll(/agentcanvas\/(?:api|web):(\d+\.\d+\.\d+)/g)].map((m) => m[1]);
    const stale = [...new Set(pinned.filter((v) => v !== latest))];
    if (stale.length) note("agentcanvas", `docs pin image versions ${stale.join(", ")}; latest is ${latest}`);
  }
}

// ---- ports ----------------------------------------------------------------------------------
{
  const cfg = read(path.join(repos.matura, "internal/config/config.go"));
  const port = /getenv\("MATURA_HTTP_ADDR", ":(\d+)"\)/.exec(cfg)?.[1];
  const shown = catalogueField("matura", "port");
  if (port && shown !== port) note("matura", `catalogue port ${shown}, maturad listens on ${port} by default`);
  if (port && !docsText("matura").includes(`localhost:${port}`)) note("matura", `docs never mention localhost:${port}`);
  const oldPorts = ["8080", "8180", "9090"].filter((p) => port && port !== p && new RegExp(`(localhost|maturad|keycloak):${p}\\b`).test(docsText("matura")));
  if (oldPorts.length) note("matura", `docs still mention old ports ${oldPorts.join(", ")}`);
  const kc = /KC_HTTP_PORT: "(\d+)"/.exec(read(path.join(repos.matura, "deploy/compose/compose.yaml")))?.[1];
  if (kc && !docsText("matura").includes(`:${kc}`)) note("matura", `docs never mention Keycloak's port ${kc}`);
}
{
  const compose = read(path.join(repos.devflow, "docker-compose.yml"));
  const port = /\$\{APP_PORT:-(\d+)\}:\d+/.exec(compose)?.[1];
  const shown = catalogueField("devflow", "port");
  if (port && shown !== port) note("devflow", `catalogue port ${shown}, compose publishes ${port}`);
}
{
  const compose = read(path.join(repos.agentcanvas, "infra/compose.local.yml"));
  const port = /WEB_PORT:-(\d+)\}:\d+/.exec(compose)?.[1];
  const shown = catalogueField("agentcanvas", "port");
  if (port && shown !== port) note("agentcanvas", `catalogue port ${shown}, local compose publishes ${port}`);
}

// ---- environment variables named in the docs --------------------------------------------------
function grepRepo(repo, needle) {
  // `git grep` searches tracked and untracked files only (no virtualenvs or build output) and is fast.
  const args = fs.existsSync(path.join(repo, ".git"))
    ? ["-C", repo, "grep", "-qF", "--untracked", "--", needle]
    : null;
  try {
    if (args) execFileSync("git", args, { stdio: "ignore" });
    else execFileSync("grep", ["-rqF", "--exclude-dir=node_modules", "--exclude-dir=.git", "--exclude-dir=dist", "--", needle, repo], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
const prefixes = { agentcanvas: "AGENTCANVAS_", matura: "MATURA_", devflow: "" };
for (const [product, repo] of Object.entries(repos)) {
  if (!fs.existsSync(repo)) {
    note(product, `repository not found at ${repo}; skipped the variable check`);
    continue;
  }
  const own = prefixes[product];
  const names = [...new Set([...docsText(product).matchAll(/`([A-Z][A-Z0-9]*_[A-Z0-9_]{2,})`/g)].map((m) => m[1]))];
  // Settings classes that add a prefix (pydantic) define a variable by its field name alone.
  const settings = product === "agentcanvas" ? read(path.join(repo, "apps/api/agentcanvas/settings.py")) : "";
  for (const name of names) {
    if (own && !name.startsWith(own)) continue; // generic or third-party variable
    if (grepRepo(repo, name)) continue;
    const field = own ? name.slice(own.length).toLowerCase() : "";
    if (field && new RegExp(`^\\s+${field}\\s*:`, "m").test(settings)) continue;
    note(product, `docs name ${name}, which the repository does not define`);
  }
}

console.log(`compared against: ${Object.entries(repos).map(([k, v]) => `${k}=${v}`).join("  ")}`);
if (findings.length) {
  console.log("\n" + findings.join("\n"));
  console.log(`\n${findings.length} drift finding(s)`);
  process.exit(1);
}
console.log("no drift found");
