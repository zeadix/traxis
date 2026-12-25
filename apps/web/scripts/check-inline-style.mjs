/**
 * 行内样式基线门禁：TSX 源码里硬编码的颜色（#hex / rgb() / 具名 color 字面量）不许再增加。
 *
 * 背景：界面美化前组件里散落着大量写死的颜色，它们不跟随主题/皮肤切换。
 * 全部存量记在本目录 inline-style-baseline.json；某文件修好后把条目删掉或调低，
 * 但任何文件超出基线、或出现新的带色文件，门禁立刻红。
 * 新代码一律用 --xv-* 令牌（var(...) 不算硬编码）。
 *
 * 用法：node scripts/check-inline-style.mjs [--update]（--update 重写基线，仅在有意接受存量时用）
 */
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const baselineFile = join(fileURLToPath(new URL(".", import.meta.url)), "inline-style-baseline.json");
const update = process.argv.includes("--update");

// 一个颜色字面量：#rgb/#rrggbb/#rrggbbaa、rgb()/rgba()/hsl()、CSS 具名色（限定常见集，避免误伤英文单词）
const COLOR_RE = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(\s*\d[^)]*\)|\b(?:white|black|red|green|blue|yellow|orange|gray|grey|transparent)\b(?=\s*[;,}"])/g;

const src = fileURLToPath(new URL("../src", import.meta.url));
const counts = {};
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "wasm-pkg" && name !== "gpu") walk(p);
    } else if (/\.tsx$/.test(name)) {
      const text = readFileSync(p, "utf8");
      // 只看 JSX 花括号里的样式对象与字符串颜色赋值，注释里的色值不算
      const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      const n = (code.match(COLOR_RE) ?? []).length;
      if (n > 0) counts[join("src", p.slice(src.length + 1))] = n;
    }
  }
})(src);

if (update) {
  writeFileSync(baselineFile, JSON.stringify(counts, null, 2) + "\n");
  console.log(`OK 基线已更新：${Object.keys(counts).length} 个文件，共 ${Object.values(counts).reduce((a, b) => a + b, 0)} 处`);
  process.exit(0);
}

let baseline = {};
try {
  baseline = JSON.parse(readFileSync(baselineFile, "utf8"));
} catch {
  console.log("FAIL 缺少基线文件 scripts/inline-style-baseline.json（先跑 node scripts/check-inline-style.mjs --update 生成）");
  process.exit(2);
}

const problems = [];
for (const [file, n] of Object.entries(counts)) {
  if (!(file in baseline)) problems.push(`新出现硬编码颜色 ${file}（${n} 处）——改用 --xv-* 令牌，或有意接受时更新基线`);
  else if (n > baseline[file]) problems.push(`${file} ${baseline[file]} → ${n} 处，超出基线`);
}
for (const [file, n] of Object.entries(baseline)) {
  if (!(file in counts) && n > 0) console.log(`  已清零：${file}（原 ${n} 处）——记得从基线里删除`);
}

if (problems.length) {
  for (const p of problems) console.log(`  ${p}`);
  console.log(`FAIL 行内颜色：${problems.length} 个文件超出基线`);
  process.exit(1);
}
const total = Object.values(counts).reduce((a, b) => a + b, 0);
console.log(`OK 行内颜色未超基线（${Object.keys(counts).length} 个文件 / ${total} 处存量）`);
