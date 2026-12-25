/**
 * 令牌门禁：源码里引用的每个 CSS 变量（--xv-*）都必须在 workspace.css 里有定义。
 *
 * 引用未定义的变量不会报错，只是在运行时静默失效（属性回到初始值）——比如内边距悄悄变成 0。
 * 令牌改名、拼接脚本写错名字、用了没定义的令牌，都靠这里抓住。
 *
 * 用法：node scripts/check-tokens.mjs
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../src", import.meta.url));
const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "wasm-pkg" && name !== "gpu") walk(p);
    } else if (/\.(tsx?|css)$/.test(name) && !name.endsWith(".d.ts")) files.push(p);
  }
})(src);

const defined = new Set();
const used = new Map(); // 令牌 → [使用它的文件]
for (const f of files) {
  const text = readFileSync(f, "utf8");
  const rel = f.slice(src.length + 1);
  if (f.endsWith(".css")) for (const m of text.matchAll(/(--xv-[\w-]+)\s*:/g)) defined.add(m[1]);
  for (const m of text.matchAll(/var\((--xv-[\w-]+)/g)) addUse(m[1], rel);
  if (!f.endsWith(".css")) {
    // 组件里以字符串形式出现的令牌名：themeColor("--xv-canvas-bg") 是引用，
    // style={{ "--xv-swatch": … }} 是在元素上定义一个变量
    for (const m of text.matchAll(/["'](--xv-[\w-]+)["'](\s*:)?/g)) {
      if (m[2]) defined.add(m[1]);
      else addUse(m[1], rel);
    }
  }
}
function addUse(token, rel) {
  if (!used.has(token)) used.set(token, new Set());
  used.get(token).add(rel);
}

const missing = [...used.keys()].filter((t) => !defined.has(t)).sort();
const unused = [...defined].filter((t) => !used.has(t) && !t.startsWith("--xv-series")).sort();
for (const t of missing) console.log(`  没有定义  ${t}  用于 ${[...used.get(t)].join("、")}`);
for (const t of unused) console.log(`  没人使用  ${t}`);
if (missing.length) {
  console.log(`FAIL 有 ${missing.length} 个令牌被引用但没有定义`);
  process.exit(1);
}
console.log(`OK 引用的 ${used.size} 个令牌都有定义` + (unused.length ? `（另有 ${unused.length} 个定义了但没人用）` : ""));
