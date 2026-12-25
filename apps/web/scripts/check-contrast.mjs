/**
 * 对比度门禁：四种皮肤 × 明暗共 8 张颜色表，逐表校验——
 *  - 文字色 × 四种界面底色 ≥ 4.5:1（WCAG 1.4.3，agent.md 的标准要求）；
 *  - 画布上的标注文字 ≥ 4.5:1（按画布底色）；按钮文字按各自底色；
 *  - 深色标题栏和应用栏、云屿与素纸的浅色栏文字 ≥ 4.5:1，操作控件的边界与焦点色 ≥ 3:1；
 *  - 文字明度阶梯相邻两档 ≥ 1.25:1（否则看上去是同一档）；
 *  - 数据序列色（曲线/图例）在画布底色上 ≥ 3:1（WCAG 1.4.11 非文字图形）。
 *
 * 用法：node scripts/check-contrast.mjs
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const failed = [];

/** 颜色表的入口选择器，与 workspace.css 里的块一一对应。 */
const BLOCKS = [
  ["云屿·浅", ":root {"],
  ["云屿·深", ':root[data-theme="dark"] {'],
  ["Studio·浅", 'html[data-skin="studio"] {'],
  ["Studio·深", 'html[data-skin="studio"][data-theme="dark"] {'],
  ["素纸·浅", 'html[data-skin="paper"] {'],
  ["素纸·深", 'html[data-skin="paper"][data-theme="dark"] {'],
  ["Cockpit·浅", 'html[data-skin="cockpit"] {'],
  ["Cockpit·深", 'html[data-skin="cockpit"][data-theme="dark"] {'],
];

function readSchema() {
  const file = join(fileURLToPath(new URL(".", import.meta.url)), "..", "src", "workspace.css");
  const css = readFileSync(file, "utf8");
  const globalsStart = css.indexOf("/* 全局兜底");
  if (globalsStart < 0) {
    console.log("FAIL workspace.css 里找不到令牌区结尾标记（/* 全局兜底 */）");
    process.exit(2);
  }
  const starts = BLOCKS.map(([, sel]) => {
    const i = css.indexOf(sel);
    if (i < 0 || i > globalsStart) return null;
    return i;
  });
  if (starts.some((s) => s === null)) {
    console.log(`FAIL workspace.css 里找不到令牌块：${BLOCKS.filter((_, i) => starts[i] === null).map((b) => b[1]).join("、")}`);
    process.exit(2);
  }
  const ends = [...starts.slice(1), globalsStart];
  const parse = (block) => new Map([...block.matchAll(/(--xv-[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  return BLOCKS.map(([name], i) => [name, parse(css.slice(starts[i], ends[i]))]);
}

/** 相对亮度（WCAG）。只接受 #rgb / #rrggbb。 */
function luminance(hex) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex);
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  if (la === null || lb === null) return null;
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** 文字色 × 底色：这些组合里出现的每一对都要达标。 */
const TEXTS = ["--xv-text", "--xv-text-mid", "--xv-text-dim", "--xv-text-faint", "--xv-accent-strong", "--xv-ok", "--xv-warn", "--xv-danger", "--xv-danger-dim"];
const SURFACES = ["--xv-bg", "--xv-bg-elevated", "--xv-bg-hover", "--xv-bg-active"];
/** 画布上的标注文字：只按画布底色算。 */
const CANVAS_TEXTS = ["--xv-canvas-faint", "--xv-canvas-label"];
/** 按钮里的文字：按各自的底色算。 */
const ON_FILL = [["--xv-accent-contrast", "--xv-accent"], ["--xv-accent-contrast", "--xv-accent-strong"]];
/** 文字的明度阶梯：相邻两档之间至少要拉得开。 */
const LADDER = ["--xv-text", "--xv-text-mid", "--xv-text-dim", "--xv-text-faint"];
/** 数据序列色（曲线/图例）对画布底色：非文字图形 3:1。 */
const SERIES = Array.from({ length: 8 }, (_, i) => `--xv-series-${i + 1}`);
const MIN_TEXT = 4.5;
const MIN_STEP = 1.25;
const MIN_GRAPHIC = 3;

for (const [name, tokens] of readSchema()) {
  const get = (t) => {
    const v = tokens.get(t);
    if (!v) { failed.push(`${name}：缺少令牌 ${t}`); return null; }
    return v.startsWith("var(") ? get(v.slice(4, -1)) : v;
  };
  const rows = [];
  for (const text of TEXTS) {
    const worst = Math.min(...SURFACES.map((s) => ratio(get(text), get(s)) ?? 0));
    rows.push({ pair: `${text.slice(5)} / 四种底色`, worst });
  }
  for (const [text, bg] of [...CANVAS_TEXTS.map((t) => [t, "--xv-canvas-bg"]), ...ON_FILL]) {
    rows.push({ pair: `${text.slice(5)} / ${bg.slice(5)}`, worst: ratio(get(text), get(bg)) ?? 0 });
  }
  for (let i = 1; i < LADDER.length; i++) {
    const step = (t) => t.replace("--xv-", "");
    rows.push({ pair: `阶梯 ${step(LADDER[i - 1])} → ${step(LADDER[i])}`, worst: ratio(get(LADDER[i - 1]), get(LADDER[i])) ?? 0, min: MIN_STEP });
  }
  for (const s of SERIES) {
    rows.push({ pair: `${s.slice(5)} / 画布底`, worst: ratio(get(s), get("--xv-canvas-bg")) ?? 0, min: MIN_GRAPHIC });
  }
  const newSkin = name.startsWith("云屿") || name.startsWith("素纸");
  if (name.endsWith("·深") || newSkin) {
    const surfaces = ["--xv-chrome", "--xv-dock-rail", "--xv-dock-panel-bar", "--xv-dock-panel"];
    const labels = ["--xv-text", "--xv-text-mid", "--xv-text-dim", "--xv-accent-strong"];
    if (newSkin) labels.push("--xv-text-faint", "--xv-accent");
    // 云屿的顶栏和状态栏透明，连同两侧的渐变端点一起验证。
    if (name.startsWith("云屿")) surfaces.push("--xv-cloud-sky", "--xv-cloud-mist");
    for (const surface of surfaces) {
      for (const text of labels) {
        rows.push({ pair: `${text.slice(5)} / ${surface.slice(5)}`, worst: ratio(get(text), get(surface)) ?? 0 });
      }
      for (const edge of ["--xv-control-border", "--xv-accent"]) {
        rows.push({ pair: `${edge.slice(5)} / ${surface.slice(5)}`, worst: ratio(get(edge), get(surface)) ?? 0, min: MIN_GRAPHIC });
      }
    }
  }
  const bad = rows.filter((r) => r.worst < (r.min ?? MIN_TEXT));
  if (bad.length) {
    for (const r of bad) failed.push(`${name}：${r.pair} ${r.worst.toFixed(1)}:1（要求 ≥ ${r.min ?? MIN_TEXT}）`);
    console.log(`FAIL ${name}：${bad.length} 项不达标 — ${bad.map((r) => r.pair).join("、")}`);
  } else {
    console.log(`OK   ${name}（${rows.length} 项检查全部达标）`);
  }
}

if (failed.length) {
  console.log(`FAIL 对比度：${failed.length} 项不达标`);
  process.exit(1);
}
console.log(`OK ${BLOCKS.length} 张颜色表对比度全部达标`);
