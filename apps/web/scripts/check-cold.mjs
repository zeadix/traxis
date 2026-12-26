// Compare the same synthetic drive directory and its store-only XVP bundle.
// Every invocation starts a new browser/profile. Keep output outside the repo.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { join } from "node:path";

const [, , action, dir] = process.argv;
assert(dir && ["--check", "--run"].includes(action),
  "Usage: node scripts/check-cold.mjs (--run NEW_DIR | --check DIR) [--gpu]");
if (action === "--run") mkdirSync(dir);

const rounds = 10;
const rows = [];
for (let round = 1; round <= rounds; round++) {
  // Alternate the first format so neither benefits more from OS file caching.
  for (const bundle of [round % 2 === 0, round % 2 !== 0]) {
    const kind = bundle ? "bundle" : "directory";
    const file = join(dir, `${round}-${kind}.json`);
    if (action === "--run") {
      const args = ["scripts/replay-probe.mjs", "--minute", "--burst"];
      if (process.argv.includes("--gpu")) args.push("--gpu");
      const source = process.env.XV_NINE ?? "/xv18";
      const load = loadavg();
      const raw = execFileSync(process.execPath, args, {
        stdio: ["ignore", "pipe", "inherit"], encoding: "utf8", timeout: 90000,
        env: {...process.env, XV_LAYOUT:"nine-mixed", XV_ORIGINAL:"1", XV_NINE:source + (bundle ? ".xvp" : "")},
      });
      writeFileSync(file, JSON.stringify({load, ...JSON.parse(raw)}) + "\n", {flag:"wx"});
    }
    const {results:[r]} = JSON.parse(readFileSync(file, "utf8"));
    assert(r.name === "nine-mixed" && !r.errors.length && r.mbps === 100 && r.latencyMs === 20);
    assert(r.surfaces.length === 9 && r.surfaces.every(s => s.width === 1920 && s.height === 1080 && s.saturated >= 32 && s.colors > 1));
    assert(r.seek.count === 20 && r.seek.residualUs.length === 9 && r.seek.residualUs.every(us => Math.abs(us) <= 1));
    assert(r.allMs >= r.firstMs && r.firstMs > 0 && r.seek.allMs > 0 && r.cold.bytes > 0);
    rows.push({round, kind, first:r.firstMs, all:r.allMs, seek:r.seek.allMs, bytes:r.cold.bytes});
  }
}
console.table(rows);
const stats = ["directory", "bundle"].map(kind => {
  const subset = rows.filter(r => r.kind === kind);
  const p95 = key => subset.map(r => r[key]).sort((a,b) => a-b)[Math.ceil(rounds * .95)-1];
  return {kind, firstP95:p95("first"), allP95:p95("all"), seekP95:p95("seek"), bytesP95:p95("bytes")};
});
console.table(stats);
assert(stats[1].bytesP95 <= stats[0].bytesP95 * 1.15, "Single-file cold byte budget exceeded");
