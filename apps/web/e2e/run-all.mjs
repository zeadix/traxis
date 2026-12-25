/**
 * 全量 e2e runner：顺序跑 e2e/ 下所有用例，汇总结果。
 *  - 跳过 perf-gate（需独占机器，单独跑 npm run perf:gate）；
 *  - 跳过 mock-*-server（是给用例起服务器的脚本，不是用例本身）；
 *  - 跳过所依赖的样例不在磁盘上的脚本（样例登记见 lib/samples.mjs）。默认没有脚本依赖私有样例
 *    （demo.xvp、shili-40s-v 这些真实录制不进公开仓库）；不入库的公开样例（drive-long-1h，
 *    由 tests/synth/make-long.sh 现做）不在时，依赖它的脚本不跑、写明缺哪个。
 *    XV_E2E_REQUIRE_ALL=1（CI、夜间档）时缺样例算失败——免得样例没挂上、整批被静默跳过还报绿；
 *    XV_E2E_ALLOW_MISSING=a,b 列出的样例除外（公开 CI 上不做长录制样例：XV_E2E_ALLOW_MISSING=drive-long-1h）。
 * 用法：node e2e/run-all.mjs            跑
 *       node e2e/run-all.mjs --list     只列「哪个脚本要哪些样例、在不在」
 */
import { shard } from "../scripts/lib/shard.mjs";
import { readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { requirements, samplePresent } from "./lib/samples.mjs";

const LIST = process.argv.includes("--list");
const REQUIRE_ALL = process.env.XV_E2E_REQUIRE_ALL === "1";
/** REQUIRE_ALL 之下仍然允许缺的样例（只因为这些缺而跳过的脚本不算失败） */
const ALLOW_MISSING = (process.env.XV_E2E_ALLOW_MISSING ?? "").split(",").filter(Boolean);

const skip = /^(perf-gate|mock-.+|run-all)\.mjs$/;
const files = shard(readdirSync("e2e")
  .filter((f) => f.endsWith(".mjs") && !f.startsWith(".") && !skip.test(f))
  .sort());

if (LIST) {
  const counts = new Map();
  for (const f of files) {
    const reqs = requirements(readFileSync(`e2e/${f}`, "utf8"));
    const mark = reqs.map((s) => `${s.key}${samplePresent(s) ? "" : "（缺）"}`);
    for (const s of reqs) counts.set(s, (counts.get(s) ?? 0) + 1);
    console.log(`${f.padEnd(32)} ${mark.join("  ") || "— 不需要样例"}`);
  }
  console.log("\n依赖各样例的脚本数（在 = 样例在磁盘上）：");
  for (const [s, n] of counts) console.log(`  ${s.key.padEnd(18)} ${String(n).padStart(3)}  ${samplePresent(s) ? "在" : "缺"}  ${s.note}`);
  process.exit(0);
}

const fails = [];
const skippedBySample = new Map(); // 缺的样例 → 脚本列表（一个脚本可能缺好几个样例）
const skipped = new Set(); // 被跳过的脚本
for (const f of files) {
  const missing = requirements(readFileSync(`e2e/${f}`, "utf8")).filter((s) => !samplePresent(s));
  if (missing.length) {
    // 只因为允许缺的样例而跳过：不进 REQUIRE_ALL 的账
    if (missing.every((s) => ALLOW_MISSING.includes(s.key))) {
      console.log(`skip ${f}  缺样例：${missing.map((s) => s.key).join("、")}（XV_E2E_ALLOW_MISSING）`);
      continue;
    }
    console.log(`skip ${f}  缺样例：${missing.map((s) => s.key).join("、")}`);
    for (const s of missing) skippedBySample.set(s.key, [...(skippedBySample.get(s.key) ?? []), f]);
    skipped.add(f);
    continue;
  }
  const r = spawnSync(process.execPath, [`e2e/${f}`], { cwd: process.cwd(), timeout: 420_000, encoding: "utf8" });
  const out = (r.stdout ?? "") + (r.stderr ?? "");
  const bad = r.status !== 0 || /\bFAIL\b/.test(out);
  console.log(`${bad ? "FAIL" : "ok  "} ${f}`);
  if (bad) {
    // 打印失败用例的末尾输出，免得回头单跑一遍才能定位
    const tail = out.trim().split("\n").slice(-20).join("\n  ");
    console.log(`  └─ ${tail}`);
    fails.push(f);
  }
}

if (skippedBySample.size) {
  console.log(`\n因为缺样例跳过 ${skipped.size} 套（一个脚本可能缺好几个样例）：`);
  for (const [key, list] of skippedBySample) console.log(`  ${key}：${list.length} 套`);
}
console.log(
  `\nTOTAL ${files.length}  FAIL ${fails.length}  SKIP ${skipped.size}  RAN ${files.length - skipped.size}${fails.length ? ": " + fails.join(", ") : ""}`,
);
if (REQUIRE_ALL && skipped.size) {
  console.error("XV_E2E_REQUIRE_ALL=1：有脚本因为缺样例被跳过，样例没挂全");
  process.exit(1);
}
process.exit(fails.length ? 1 : 0);
