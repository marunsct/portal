// List support tickets (and, with --leads, demo leads) from the running portal's data volume.
//   npm run tickets              one line per ticket, newest last
//   npm run tickets -- OS-20261028-AB12   the whole ticket
//   DATA_DIR=./data npm run tickets       read a local directory instead of the container
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const file = args.includes("--leads") ? "leads.jsonl" : "tickets.jsonl";
const id = args.find((a) => !a.startsWith("--"));

function read() {
  if (process.env.DATA_DIR) {
    const p = path.join(process.env.DATA_DIR, file);
    return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
  }
  try {
    return execFileSync("docker", ["compose", "exec", "-T", "portal", "sh", "-c", `cat /data/${file} 2>/dev/null || true`], { encoding: "utf8" });
  } catch (err) {
    console.error("Could not read from the portal container (is it running?). Set DATA_DIR to read a directory instead.");
    process.exit(1);
  }
}

const rows = read().split("\n").filter(Boolean).flatMap((l) => {
  try { return [JSON.parse(l)]; } catch { return []; }
});

if (id) {
  const hit = rows.find((r) => r.ticket === id || r.session === id);
  if (!hit) { console.error(`No ${file} entry for ${id}`); process.exit(1); }
  console.log(JSON.stringify(hit, null, 2));
} else if (!rows.length) {
  console.log(`No entries in ${file} yet.`);
} else {
  for (const r of rows) {
    const when = String(r.at ?? "").slice(0, 16).replace("T", " ");
    console.log(file === "leads.jsonl"
      ? `${when}  ${(r.product ?? "").padEnd(12)} ${r.email || "(no email)"}  ${r.company ?? ""}`
      : `${when}  ${r.ticket}  ${(r.topic || "-").padEnd(10)} ${r.email}  ${r.subject}`);
  }
  console.log(`\n${rows.length} entr${rows.length === 1 ? "y" : "ies"}.`);
}
