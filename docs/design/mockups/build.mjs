/**
 * 界面美化方案高保真样张生成器（U 组立项用）。
 *
 *   node docs/design/mockups/build.mjs   → studio.html / air.html / cockpit.html
 *
 * 三个方案共用同一套页面结构与素材（assets/ 里的相机画面是从应用里截的，取自仓库里的合成样例
 * apps/web/public/samples/drive；俯视图是画出来的示意图），
 * 只在设计语言上分化——比较的是风格，不是内容。每个页面右上角可切换明/暗主题，
 * 3D 场景、Plot、时间轴都由画布真实绘制（天空/地面/雾/网格/车模/目标框/轨迹）。
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------- 图标（16px 线性）
const PATHS = {
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  chevron: '<path d="M7 10l5 5 5-5"/>',
  play: '<path d="M8 5.5v13l10-6.5z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M8.5 5.5v13M15.5 5.5v13" stroke-width="2.6"/>',
  skipback: '<path d="M6 5.5v13M18 6.5l-9 5.5 9 5.5z"/>',
  loop: '<path d="M17 4l3 3-3 3"/><path d="M20 7H8a5 5 0 0 0-5 5"/><path d="M7 20l-3-3 3-3"/><path d="M4 17h12a5 5 0 0 0 5-5"/>',
  video: '<rect x="3" y="6" width="12.5" height="12" rx="2.5"/><path d="M15.5 11l5-3v8l-5-3z"/>',
  cube: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>',
  chart: '<path d="M4 19h16"/><path d="M5 15l4-5 3.5 3L17 7l2.5 2"/>',
  code: '<path d="M9 7l-5 5 5 5M15 7l5 5-5 5"/>',
  image: '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="M4.5 17l4.5-4.5 3 3 3-3 4.5 4.5"/>',
  list: '<path d="M8.5 7h12M8.5 12h12M8.5 17h12"/><circle cx="4.5" cy="7" r="1.1" fill="currentColor" stroke="none"/><circle cx="4.5" cy="12" r="1.1" fill="currentColor" stroke="none"/><circle cx="4.5" cy="17" r="1.1" fill="currentColor" stroke="none"/>',
  table: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M3.5 10h17M9.5 10v9M15.5 10v9"/>',
  gauge: '<path d="M4.5 16a7.5 7.5 0 1 1 15 0"/><path d="M12 16l3.5-4.5"/><circle cx="12" cy="16" r="1.2" fill="currentColor" stroke="none"/>',
  query: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5M8.5 11h5M11 8.5v5"/>',
  sliders: '<path d="M5 6h14M5 12h14M5 18h14"/><circle cx="9" cy="6" r="2.1" fill="var(--rail)"/><circle cx="15" cy="12" r="2.1" fill="var(--rail)"/><circle cx="8" cy="18" r="2.1" fill="var(--rail)"/>',
  layout: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 10h17M10 10v9.5"/>',
  pin: '<path d="M12 21s-6.5-5.2-6.5-10a6.5 6.5 0 0 1 13 0c0 4.8-6.5 10-6.5 10z"/><circle cx="12" cy="11" r="2.2"/>',
  tf: '<path d="M5 19V5M5 19h14"/><path d="M5 4l-2.2 3.4h4.4zM20 19l-3.4-2.2v4.4z" fill="currentColor" stroke="none"/>',
  columns: '<rect x="3.5" y="5" width="7" height="14" rx="2"/><rect x="13.5" y="5" width="7" height="14" rx="2"/>',
  live: '<circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/><path d="M7.5 7.5a6.4 6.4 0 0 0 0 9M16.5 7.5a6.4 6.4 0 0 1 0 9"/><path d="M4.5 4.5a10.6 10.6 0 0 0 0 15M19.5 4.5a10.6 10.6 0 0 1 0 15"/>',
  eye: '<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.6"/>',
  eyeoff: '<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><path d="M4 4l16 16"/>',
  handle: '<circle cx="9" cy="6.5" r="1.1" fill="currentColor" stroke="none"/><circle cx="15" cy="6.5" r="1.1" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.1" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.1" fill="currentColor" stroke="none"/><circle cx="9" cy="17.5" r="1.1" fill="currentColor" stroke="none"/><circle cx="15" cy="17.5" r="1.1" fill="currentColor" stroke="none"/>',
  maximize: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5"/><circle cx="12" cy="8" r="1" fill="currentColor" stroke="none"/>',
  target: '<circle cx="12" cy="12" r="6.5"/><path d="M12 3v4M12 17v4M3 12h4M17 12h4"/>',
  ruler: '<path d="M4 18L18 4"/><path d="M4 14l3 3M7 11l3 3M10 8l3 3M13 5l3 3"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4"/>',
  moon: '<path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c3 3 3 14 0 17M12 3.5c-3 3-3 14 0 17"/>',
  more: '<circle cx="5" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.3" fill="currentColor" stroke="none"/>',
  download: '<path d="M12 4v11M7.5 11l4.5 4.5L16.5 11M4.5 19.5h15"/>',
  database: '<ellipse cx="12" cy="6" rx="7.5" ry="3"/><path d="M4.5 6v12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6"/><path d="M4.5 12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3"/>',
  expand: '<path d="M9 4H4v5M15 4h5v5M20 15v5h-5M4 15v5h5"/>',
  collapse: '<path d="M14 6l-6 6 6 6M20 6l-6 6 6 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  home: '<circle cx="12" cy="12" r="7.5"/><path d="M12 7.5v4.5l3 2"/>',
};
const I = (n, cls = "i") => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${PATHS[n]}</svg>`;

// ---------------------------------------------------------------- 三个方案
// 每个方案：明/暗两套界面令牌（键名即 CSS 变量）+ 3D 环境色 + 数据序列色，以及少量结构开关。
const DIRECTIONS = {
  studio: {
    id: "studio",
    name: "A · Studio",
    tagline: "暗色工作室：安静克制，蓝色点缀，信息密度高",
    fs: 12, rPanel: 6, rCtl: 6, ctlH: 28, gap: 4, titleLead: "icon",
    defaultTheme: "dark",
    themes: {
      dark: {
        bg: "#0f1115", surface: "#16191f", raised: "#1d2129", sunken: "#0c0e12", bar: "#13161b", rail: "#13161b",
        border: "#262b35", "border-subtle": "#1e222a", "border-strong": "#3a4150",
        text: "#e7eaf0", mid: "#b4bdc9", dim: "#8791a3",
        accent: "#4f9cf9", "accent-soft": "rgba(79,156,249,.16)", "on-accent": "#06101f", accent2: "#22d3ee",
        ok: "#3fcf8e", warn: "#f0b04f", danger: "#f26d7a", highlight: "#f5a524",
        hover: "rgba(255,255,255,.05)", "float-bg": "rgba(22,25,31,.86)",
        "shadow-float": "0 6px 20px rgba(0,0,0,.45)", "title-bg": "rgba(255,255,255,.02)",
        "plot-grid": "rgba(255,255,255,.07)", "media-bg": "#000",
      },
      light: {
        bg: "#f1f2f5", surface: "#ffffff", raised: "#f5f6f8", sunken: "#e9ebef", bar: "#ffffff", rail: "#ffffff",
        border: "#dcdfe6", "border-subtle": "#eceef2", "border-strong": "#c5cad4",
        text: "#1b1f27", mid: "#4b5563", dim: "#7b8494",
        accent: "#2563eb", "accent-soft": "rgba(37,99,235,.12)", "on-accent": "#ffffff", accent2: "#0891b2",
        ok: "#0f9d6a", warn: "#c77700", danger: "#d92d20", highlight: "#d97706",
        hover: "rgba(15,23,42,.05)", "float-bg": "rgba(255,255,255,.9)",
        "shadow-float": "0 6px 20px rgba(15,23,42,.14)", "title-bg": "#fafbfc",
        "plot-grid": "rgba(15,23,42,.08)", "media-bg": "#000",
      },
    },
    env: {
      dark: { skyTop: "#0a0d14", skyHrz: "#1c2740", ground: "#10141b", groundFar: "#1c2740", gridMajor: [126,144,176], gridMinor: [126,144,176], gridMajorA: 0.8, gridMinorA: 0.42,
        car: [91,141,239], glass: [30,40,58], wheel: [28,30,34], path: [74,222,128], pathCore: [187,247,208], target: [34,211,238], scan: [150,165,190], shadow: [0,0,0], shadowA: 0.55, fogNear: 10, fogFar: 78, horizonGlow: false },
      light: { skyTop: "#d7e3f3", skyHrz: "#f5f8fc", ground: "#eceff4", groundFar: "#f5f8fc", gridMajor: [70,86,115], gridMinor: [70,86,115], gridMajorA: 0.75, gridMinorA: 0.36,
        car: [59,111,216], glass: [28,38,56], wheel: [40,42,46], path: [22,163,106], pathCore: [190,242,220], target: [8,145,178], scan: [100,116,139], shadow: [15,23,42], shadowA: 0.3, fogNear: 10, fogFar: 78, horizonGlow: false },
    },
    series: {
      dark: ["#4f9cf9", "#f9a04f", "#35d0a0", "#e05f8f", "#c88af9"],
      light: ["#2563eb", "#d9600f", "#0f9d6a", "#c2185b", "#7c3aed"],
    },
  },

  air: {
    id: "air",
    name: "B · Air",
    tagline: "轻盈专业：浅色优先，留白呼吸感，彩色面板图标",
    fs: 13, rPanel: 12, rCtl: 8, ctlH: 30, gap: 8, titleLead: "dot",
    defaultTheme: "light",
    themes: {
      light: {
        bg: "#f3f4f7", surface: "#ffffff", raised: "#f6f7f9", sunken: "#eceef2", bar: "#ffffff", rail: "#ffffff",
        border: "#e7e9ee", "border-subtle": "#f0f1f4", "border-strong": "#d2d6de",
        text: "#16181d", mid: "#4a5160", dim: "#808896",
        accent: "#5b5bd6", "accent-soft": "rgba(91,91,214,.12)", "on-accent": "#ffffff", accent2: "#0d9488",
        ok: "#0e9f6e", warn: "#c2410c", danger: "#e11d48", highlight: "#f59e0b",
        hover: "rgba(22,24,29,.045)", "float-bg": "rgba(255,255,255,.86)",
        "shadow-float": "0 10px 30px rgba(22,24,29,.14), 0 2px 6px rgba(22,24,29,.06)", "title-bg": "#ffffff",
        "plot-grid": "rgba(22,24,29,.07)", "media-bg": "#f3f4f7",
      },
      dark: {
        bg: "#0f1013", surface: "#18191d", raised: "#202127", sunken: "#0b0c0f", bar: "#141518", rail: "#141518",
        border: "#282a31", "border-subtle": "#1f2127", "border-strong": "#3b3e48",
        text: "#eceef2", mid: "#b9bdc7", dim: "#878d9b",
        accent: "#7c7af7", "accent-soft": "rgba(124,122,247,.18)", "on-accent": "#ffffff", accent2: "#2dd4bf",
        ok: "#3fcf8e", warn: "#f0b04f", danger: "#f26d7a", highlight: "#f59e0b",
        hover: "rgba(255,255,255,.06)", "float-bg": "rgba(24,25,29,.84)",
        "shadow-float": "0 10px 30px rgba(0,0,0,.5)", "title-bg": "rgba(255,255,255,.02)",
        "plot-grid": "rgba(255,255,255,.07)", "media-bg": "#000",
      },
    },
    env: {
      light: { skyTop: "#d6e6f7", skyHrz: "#ffffff", ground: "#f1f4f8", groundFar: "#ffffff", gridMajor: [92,108,138], gridMinor: [92,108,138], gridMajorA: 0.7, gridMinorA: 0.32,
        car: [214,220,229], glass: [38,46,60], wheel: [45,48,54], path: [20,184,166], pathCore: [204,251,241], target: [124,58,237], scan: [110,125,150], shadow: [15,23,42], shadowA: 0.22, fogNear: 9, fogFar: 70, horizonGlow: false },
      dark: { skyTop: "#090b12", skyHrz: "#1e2438", ground: "#12141a", groundFar: "#1e2438", gridMajor: [146,156,186], gridMinor: [146,156,186], gridMajorA: 0.75, gridMinorA: 0.38,
        car: [140,150,168], glass: [22,26,36], wheel: [30,32,36], path: [45,212,191], pathCore: [210,250,245], target: [167,139,250], scan: [150,160,180], shadow: [0,0,0], shadowA: 0.5, fogNear: 9, fogFar: 70, horizonGlow: false },
    },
    series: {
      light: ["#5b5bd6", "#ea580c", "#0d9488", "#e11d48", "#9333ea"],
      dark: ["#7c7af7", "#fbbf24", "#2dd4bf", "#fb7185", "#c084fc"],
    },
    typeColors: { video: "#f43f5e", scene3d: "#8b5cf6", plot: "#14b8a6", raw: "#64748b", image: "#f59e0b", log: "#3b82f6" },
  },

  cockpit: {
    id: "cockpit",
    name: "C · Cockpit",
    tagline: "驾驭舱：高对比技术感，琥珀 + 青，等宽读数",
    fs: 12, rPanel: 4, rCtl: 4, ctlH: 28, gap: 4, titleLead: "tag",
    defaultTheme: "dark",
    themes: {
      dark: {
        bg: "#07080a", surface: "#0e1013", raised: "#15181c", sunken: "#050607", bar: "#0b0d10", rail: "#0b0d10",
        border: "#1f242a", "border-subtle": "#171b20", "border-strong": "#333a43",
        text: "#e9ecef", mid: "#b3bac4", dim: "#7f8793",
        accent: "#f5a524", "accent-soft": "rgba(245,165,36,.14)", "on-accent": "#1a1200", accent2: "#22d3ee",
        ok: "#34d399", warn: "#fbbf24", danger: "#fb7185", highlight: "#f5a524",
        hover: "rgba(255,255,255,.05)", "float-bg": "rgba(10,12,14,.88)",
        "shadow-float": "0 6px 20px rgba(0,0,0,.6)", "title-bg": "rgba(255,255,255,.02)",
        "plot-grid": "rgba(34,211,238,.09)", "media-bg": "#000",
      },
      light: {
        bg: "#eef0ef", surface: "#fcfcfb", raised: "#f3f4f3", sunken: "#e4e7e5", bar: "#fcfcfb", rail: "#fcfcfb",
        border: "#d5d9d6", "border-subtle": "#e6e8e5", "border-strong": "#b9bfba",
        text: "#15181a", mid: "#454c52", dim: "#767e85",
        accent: "#d97706", "accent-soft": "rgba(217,119,6,.14)", "on-accent": "#ffffff", accent2: "#0e7490",
        ok: "#047857", warn: "#b45309", danger: "#be123c", highlight: "#d97706",
        hover: "rgba(20,24,26,.05)", "float-bg": "rgba(252,252,251,.9)",
        "shadow-float": "0 6px 20px rgba(20,24,26,.16)", "title-bg": "#f7f8f7",
        "plot-grid": "rgba(14,116,144,.1)", "media-bg": "#e4e7e5",
      },
    },
    env: {
      dark: { skyTop: "#03050a", skyHrz: "#0b2233", ground: "#06090d", groundFar: "#0b2233", gridMajor: [34,211,238], gridMinor: [34,211,238], gridMajorA: 0.55, gridMinorA: 0.2,
        car: [245,165,36], glass: [16,20,26], wheel: [20,22,25], path: [34,211,238], pathCore: [207,250,254], target: [251,191,36], scan: [34,211,238], shadow: [0,0,0], shadowA: 0.6, fogNear: 12, fogFar: 85, horizonGlow: true },
      light: { skyTop: "#d5e5ee", skyHrz: "#f7fafb", ground: "#e8eded", groundFar: "#f7fafb", gridMajor: [14,116,144], gridMinor: [14,116,144], gridMajorA: 0.6, gridMinorA: 0.26,
        car: [217,119,6], glass: [20,26,32], wheel: [35,38,40], path: [8,145,178], pathCore: [207,250,254], target: [217,119,6], scan: [14,116,144], shadow: [15,23,42], shadowA: 0.28, fogNear: 12, fogFar: 85, horizonGlow: true },
    },
    series: {
      dark: ["#f5a524", "#22d3ee", "#a3e635", "#fb7185", "#c084fc"],
      light: ["#d97706", "#0e7490", "#4d7c0f", "#be123c", "#7e22ce"],
    },
  },
};

// 环境色里的天空/地面写成 hex 方便读，这里统一转成 [r,g,b]（画布端按数组下标取通道）
for (const c of Object.values(DIRECTIONS)) {
  for (const th of ["dark", "light"]) {
    for (const k of ["skyTop", "skyHrz", "ground", "groundFar"]) {
      const h = c.env[th][k];
      c.env[th][k] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    }
  }
}

// ---------------------------------------------------------------- CSS
function vars(t) {
  return Object.entries(t).map(([k, v]) => `--${k}:${v}`).join(";");
}
/** 一个皮肤的令牌：布局类（字号/圆角/控件高/间距）+ 明暗两套颜色与数据序列色 */
function skinCss(c) {
  const series = (arr) => arr.map((col, i) => `--s${i}:${col}`).join(";");
  return `
html[data-skin=${c.id}]{--fs:${c.fs}px;--r-panel:${c.rPanel}px;--r-ctl:${c.rCtl}px;--ctl-h:${c.ctlH}px;--gap:${c.gap}px}
html[data-skin=${c.id}][data-theme=dark]{${vars(c.themes.dark)};${series(c.series.dark)}}
html[data-skin=${c.id}][data-theme=light]{${vars(c.themes.light)};${series(c.series.light)}}`;
}
function css() {
  return `
*{box-sizing:border-box}
html,body{margin:0;height:100%}
:root{--font:system-ui,-apple-system,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC",sans-serif;
  --mono:ui-monospace,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace;
  --rail-w:56px}
body{background:var(--bg);color:var(--text);font:var(--fs)/1.45 var(--font);-webkit-font-smoothing:antialiased;overflow:hidden;user-select:none}
.num{font-family:var(--mono);font-variant-numeric:tabular-nums}
svg.i{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round;display:block;flex:none}
svg.i.sm{width:14px;height:14px}
svg.i.lg{width:18px;height:18px}
.app{height:100vh;display:grid;grid-template-rows:44px minmax(0,1fr) 96px 24px}

/* 应用栏 */
.appbar{display:flex;align-items:center;gap:8px;padding:0 12px;background:var(--bar);border-bottom:1px solid var(--border)}
.brand{display:flex;align-items:center;margin-right:8px}
.brand img{width:80px}
[data-theme="light"] .dark-logo,[data-theme="dark"] .light-logo{display:none}
.chip{display:inline-flex;align-items:center;gap:6px;height:var(--ctl-h);padding:0 10px;border-radius:var(--r-ctl);border:1px solid var(--border);background:var(--surface);color:var(--text);font:inherit}
.dot{width:7px;height:7px;border-radius:50%;background:var(--ok);box-shadow:0 0 0 3px color-mix(in srgb,var(--ok) 22%,transparent)}
.spacer{flex:1}
.search{display:flex;align-items:center;gap:8px;width:300px;height:var(--ctl-h);padding:0 8px 0 10px;border-radius:var(--r-ctl);border:1px solid var(--border);background:var(--surface);color:var(--dim);font-size:calc(var(--fs) - 1px)}
.search kbd{margin-left:auto;font-family:var(--mono);font-size:10.5px;padding:1px 6px;border-radius:4px;border:1px solid var(--border);background:var(--raised);color:var(--mid)}
.iconbtn{width:var(--ctl-h);height:var(--ctl-h);display:inline-grid;place-items:center;border-radius:var(--r-ctl);border:1px solid transparent;background:transparent;color:var(--mid);cursor:default;padding:0}
.iconbtn.sm{width:22px;height:22px}
.iconbtn:hover{background:var(--hover);color:var(--text)}

/* 主体三栏 */
.body{display:grid;grid-template-columns:var(--rail-w) minmax(0,1fr) 284px;min-height:0}
.rail{background:var(--rail);border-right:1px solid var(--border);display:flex;flex-direction:column;align-items:center;padding:6px 0;gap:2px}
.rail .item{width:48px;height:44px;border-radius:var(--r-ctl);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;color:var(--dim);font-size:10px}
.rail .item:hover{background:var(--hover);color:var(--text)}
.rail .item.active{color:var(--accent);background:var(--accent-soft)}
.rail .item svg.i{width:17px;height:17px}
.rail .sep{width:24px;height:1px;background:var(--border);margin:6px 0}

.workspace{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));grid-template-rows:176px minmax(0,1fr) 272px;gap:var(--gap);padding:var(--gap);min-height:0;background:var(--bg)}
.panel{display:flex;flex-direction:column;min-height:0;background:var(--surface);border:1px solid var(--border);border-radius:var(--r-panel);overflow:hidden;position:relative}
.panel.selected{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent) inset}
.p-cam0,.p-cam1,.p-cam2{grid-column:span 4}
.p-3d{grid-column:span 7}.p-plot{grid-column:span 5}
.p-raw{grid-column:span 5}.p-img{grid-column:span 4}.p-log{grid-column:span 3}
.ptitle{height:28px;flex:none;display:flex;align-items:center;gap:8px;padding:0 6px 0 10px;border-bottom:1px solid var(--border-subtle);background:var(--title-bg)}
.ticon{color:var(--dim);display:grid;place-items:center}.panel.selected .ticon{color:var(--accent)}
.tdot{width:8px;height:8px;border-radius:50%;background:var(--c,var(--dim));flex:none}
.ttag{font-family:var(--mono);font-size:9.5px;letter-spacing:.4px;padding:1px 5px;border:1px solid var(--border-strong);border-radius:3px;color:var(--accent);line-height:1.3}
.pname{font-weight:600;font-size:var(--fs)}
.psub{color:var(--dim);font-size:calc(var(--fs) - 1px);margin-left:-2px}
.pactions{margin-left:auto;display:flex;gap:2px;opacity:0;transition:opacity .12s}
.panel:hover .pactions,.panel.selected .pactions{opacity:1}
.pbody{flex:1;min-height:0;position:relative;overflow:hidden}
.media{background:var(--media-bg)}
.media img{width:100%;height:100%;object-fit:cover;display:block}
.osd{position:absolute;right:8px;bottom:8px;pointer-events:none}
.pill{display:inline-flex;align-items:center;gap:5px;height:20px;padding:0 7px;border-radius:999px;background:var(--float-bg);border:1px solid var(--border);font-size:10.5px;color:var(--mid);white-space:nowrap}
.pill svg.i{width:12px;height:12px}
.ptoolbar{display:flex;align-items:center;gap:8px;height:36px;flex:none;padding:0 8px;border-bottom:1px solid var(--border-subtle)}
.select{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 8px;border:1px solid var(--border);border-radius:var(--r-ctl);background:var(--raised);font-size:calc(var(--fs) - 1px);color:var(--text)}
.select svg.i{width:13px;height:13px;color:var(--dim)}
.seg{display:inline-flex;border:1px solid var(--border);border-radius:var(--r-ctl);overflow:hidden;background:var(--surface)}
.seg span{padding:0 9px;height:24px;display:inline-flex;align-items:center;gap:5px;font-size:calc(var(--fs) - 1px);color:var(--mid);border-right:1px solid var(--border)}
.seg span:last-child{border-right:0}
.seg span.on{background:var(--accent);color:var(--on-accent)}
.seg span svg.i{width:13px;height:13px}

/* 3D 视图与 HUD */
.view3d canvas.scene{position:absolute;inset:0;width:100%;height:100%}
.vtool{position:absolute;top:8px;left:8px;display:flex;align-items:center;gap:4px;padding:4px;border-radius:10px;background:var(--float-bg);border:1px solid var(--border);box-shadow:var(--shadow-float);backdrop-filter:blur(10px)}
.vtool .vseg{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 9px;border-radius:6px;font-size:calc(var(--fs) - 1px);color:var(--mid)}
.vtool .vseg.on{background:var(--accent);color:var(--on-accent)}
.vtool .vseg svg.i{width:13px;height:13px}
.vtool .vsep{width:1px;height:16px;background:var(--border);margin:0 3px}
.hud{position:absolute;pointer-events:none;display:flex;gap:6px;align-items:center}
.crumbs{display:flex;gap:6px;margin-bottom:5px}
.pill.ok{color:var(--ok)}
.hud-br{right:8px;bottom:8px}
.hud-bl{left:8px;bottom:8px;flex-direction:column;align-items:stretch;gap:0;padding:6px 8px;border-radius:10px;background:var(--float-bg);border:1px solid var(--border);backdrop-filter:blur(10px)}
.lrow{display:flex;align-items:center;gap:8px;font-size:calc(var(--fs) - 1px);color:var(--text);height:20px}
.lrow i{width:10px;height:10px;border-radius:3px;background:var(--c)}
.lrow .iconbtn{margin-left:auto;color:var(--dim)}
.gizmo{position:absolute;top:8px;right:8px;width:72px;height:72px;pointer-events:none}
.seltag{position:absolute;left:50%;bottom:8px;transform:translateX(-50%);display:inline-flex;align-items:center;gap:6px;height:22px;padding:0 9px;border-radius:999px;background:var(--highlight);color:#1a1200;font-size:calc(var(--fs) - 1px);font-weight:600;pointer-events:none}
.seltag span{font-weight:400;opacity:.8;font-family:var(--mono);font-size:10.5px}

/* Plot / Raw / Log */
.legend{position:absolute;top:8px;left:8px;display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.lchip{display:inline-flex;align-items:center;gap:6px;height:22px;padding:0 8px;border-radius:999px;background:var(--float-bg);border:1px solid var(--border);font-size:calc(var(--fs) - 1px);color:var(--text)}
.lchip i{width:8px;height:8px;border-radius:50%;background:var(--c)}
.lchip em{font-style:normal;color:var(--dim);font-family:var(--mono);font-size:10.5px}
.lchip.ghost{color:var(--dim)}
#cplot{position:absolute;inset:0;width:100%;height:100%}
.hex{margin:0;padding:8px 10px;font-family:var(--mono);font-size:10.5px;line-height:1.6;color:var(--text);white-space:pre;overflow:hidden}
.hex .addr{color:var(--dim)}
.hex .asc{color:var(--dim)}
.ibar{position:absolute;left:8px;right:8px;bottom:8px;display:flex;align-items:center;gap:8px}
.ibar .pill{margin-left:auto}
.log{padding:4px 0;overflow:hidden}
.lrowlog{display:grid;grid-template-columns:70px 48px 1fr;gap:8px;align-items:center;height:26px;padding:0 10px;font-size:calc(var(--fs) - 1px);border-bottom:1px solid var(--border-subtle)}
.lrowlog .lt{color:var(--dim)}
.lv{display:inline-grid;place-items:center;height:16px;border-radius:4px;font-size:9.5px;font-weight:700;letter-spacing:.4px;padding:0 6px}
.lv.info{color:var(--accent);background:var(--accent-soft)}
.lv.warn{color:var(--warn);background:color-mix(in srgb,var(--warn) 16%,transparent)}
.lv.error{color:var(--danger);background:color-mix(in srgb,var(--danger) 16%,transparent)}
.lmsg{color:var(--mid);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pbody.imgview{display:grid;place-items:center}
.pbody.imgview img{max-width:calc(100% - 16px);max-height:calc(100% - 44px);object-fit:contain;border-radius:4px}

/* 右侧上下文面板 */
.context{background:var(--surface);border-left:1px solid var(--border);display:flex;flex-direction:column;min-height:0;overflow:auto}
.ctx-head{height:40px;flex:none;display:flex;align-items:center;gap:8px;padding:0 10px 0 12px;border-bottom:1px solid var(--border-subtle);font-weight:600;font-size:calc(var(--fs) + 0.5px)}
.ctx-head svg.i{color:var(--accent)}
.ctx-head .iconbtn{margin-left:auto}
.ctx-sec{padding:10px 12px 11px;border-bottom:1px solid var(--border-subtle)}
.ctx-sec h4{margin:0 0 8px;font-size:10.5px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--dim)}
.row{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:26px;font-size:var(--fs)}
.field{display:flex;align-items:center;gap:8px;margin-top:6px}
.field label{width:52px;flex:none;color:var(--dim);font-size:calc(var(--fs) - 1px)}
.field .select{flex:1;min-width:0;white-space:nowrap;overflow:hidden}
.field .select svg.i{margin-left:auto}
.switch{width:30px;height:18px;border-radius:9px;background:var(--border-strong);position:relative;flex:none}
.switch.on{background:var(--accent)}
.switch::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;transition:left .12s}
.switch.on::after{left:14px}
.layer{display:flex;align-items:center;gap:8px;min-height:26px;font-size:var(--fs)}
.layer i{width:10px;height:10px;border-radius:3px;background:var(--c)}
.layer .iconbtn{margin-left:auto;color:var(--dim)}
.chips{display:flex;flex-wrap:wrap;gap:4px}
.chips span{height:22px;padding:0 8px;display:inline-grid;place-items:center;border:1px solid var(--border);border-radius:var(--r-ctl);font-size:calc(var(--fs) - 1px);color:var(--mid)}
.chips span.on{background:var(--accent);color:var(--on-accent);border-color:transparent}
.btnrow{display:flex;gap:6px;margin-top:10px}
.btn{flex:1;height:28px;display:grid;place-items:center;border:1px solid var(--border);border-radius:var(--r-ctl);background:var(--raised);color:var(--text);font-size:calc(var(--fs) - 1px)}

/* 时间轴 + 状态栏 */
.timeline{display:grid;grid-template-rows:20px 40px 36px;background:var(--sunken);border-top:1px solid var(--border)}
.timeline canvas{display:block;width:100%;height:100%}
.transport{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;padding:0 12px;gap:12px;background:var(--sunken)}
.readout{display:flex;align-items:baseline;gap:6px}
.readout .t{font-family:var(--mono);font-variant-numeric:tabular-nums;font-size:18px;font-weight:500;letter-spacing:.3px;color:var(--text)}
.readout .total{font-family:var(--mono);font-size:calc(var(--fs) - 1px);color:var(--dim)}
.tgroup{display:flex;align-items:center;gap:6px}
.tbtn{width:28px;height:28px;border-radius:50%;display:grid;place-items:center;color:var(--text);border:1px solid var(--border);background:var(--surface)}
.tbtn.primary{width:32px;height:32px;background:var(--accent);color:var(--on-accent);border-color:transparent}
.tbtn.on{color:var(--accent);border-color:var(--accent)}
.speed{justify-self:end}
.statusbar{display:flex;align-items:center;gap:14px;padding:0 12px;font-size:11px;color:var(--dim);background:var(--bar);border-top:1px solid var(--border)}
.statusbar .num{color:var(--mid)}
.statusbar .pill{height:17px;font-size:10.5px;padding:0 6px}

/* 皮肤的结构差异（配色/字号/圆角/间距走令牌；这里是不适合做成单个值的几条规则） */
.ticon,.tdot,.ttag{display:none}
html[data-skin=studio] .ticon{display:grid}
html[data-skin=air] .tdot{display:block}
html[data-skin=cockpit] .ttag{display:inline-block}
html[data-skin=air] .panel{box-shadow:0 1px 2px rgba(22,24,29,.04),0 6px 18px rgba(22,24,29,.06)}
html[data-skin=air] .rail .item{color:var(--c)}
html[data-skin=air] .rail .item.active{color:var(--c);background:color-mix(in srgb,var(--c) 12%,transparent)}
html[data-skin=air] .ptitle{height:32px}
html[data-skin=air] .workspace{grid-template-rows:184px minmax(0,1fr) 276px}
html[data-skin=air] .panel.selected{box-shadow:0 0 0 2px color-mix(in srgb,var(--accent) 35%,transparent),0 1px 2px rgba(22,24,29,.04),0 6px 18px rgba(22,24,29,.06)}
html[data-skin=cockpit] .readout .t{color:var(--accent);font-weight:600}
html[data-skin=cockpit] .statusbar{font-family:var(--mono)}
html[data-skin=cockpit] .view3d{outline:1px solid var(--border-strong);outline-offset:-6px}
html[data-skin=cockpit] .pill{border-radius:3px}
/* 过渡：切换时颜色/圆角平滑变化（画布类内容由脚本重绘） */
body,.panel,.appbar,.rail,.context,.statusbar,.ptitle{transition:background-color .18s,color .18s,border-color .18s,box-shadow .18s}
`;
}

// ---------------------------------------------------------------- 页面
function rail(c) {
  const items = [
    ["video", "视频", "camera"], ["cube", "3D", "scene3d"], ["chart", "Plot", "plot"], ["code", "Raw", "raw"], ["image", "图像", "image"], ["list", "Log", "log"],
    ["table", "表格", "table"], ["gauge", "仪表", "gauge"], ["query", "查询", "query"],
  ];
  const views = [["sliders", "设置"], ["layout", "布局"], ["pin", "标注"], ["tf", "TF"], ["columns", "对比"], ["live", "实时"]];
  const tc = DIRECTIONS.air.typeColors;
  const it = ([ic, label, type], active) => `<div class="item${active ? " active" : ""}"${tc[type] ? ` style="--c:${tc[type]}"` : ""}>${I(ic)}<span>${label}</span></div>`;
  return `<nav class="rail">${items.map((x) => it(x, x[1] === "3D")).join("")}<div class="sep"></div>${views.map((x) => it(x, false)).join("")}<div class="spacer"></div><div class="item">${I("collapse")}</div></nav>`;
}

function lead(_c, type, iconName) {
  const tc = DIRECTIONS.air.typeColors;
  const tag = type === "scene3d" ? "3D" : type === "video" ? "CAM" : type.toUpperCase();
  return `<span class="ticon">${I(iconName)}</span><span class="tdot" style="--c:${tc[type] || "var(--dim)"}"></span><span class="ttag">${tag}</span>`;
}
const CAM_NAMES = ["front", "rear", "left", "right"];
const actions = () => `<div class="pactions"><span class="iconbtn sm">${I("download")}</span><span class="iconbtn sm">${I("maximize")}</span><span class="iconbtn sm">${I("close")}</span></div>`;

function camPanel(c, i) {
  return `<section class="panel p-cam${i}"><header class="ptitle">${lead(c, "video", "video")}<span class="pname">camera ${i}</span><span class="psub">/cameras/${CAM_NAMES[i]} · h264</span>${actions()}</header>
  <div class="pbody media"><img src="assets/cam${i}.jpg" alt=""><span class="pill osd">${I("video")}15.0 fps · 640×360</span></div></section>`;
}

function scene3dPanel(c) {
  return `<section class="panel p-3d selected"><header class="ptitle">${lead(c, "scene3d", "cube")}<span class="pname">3D 场景</span><span class="psub">objects</span>${actions()}</header>
  <div class="pbody view3d">
    <canvas id="c3d" class="scene"></canvas>
    <div class="vtool">
      <span class="vseg on">${I("target")}选择</span><span class="vseg">${I("ruler")}测量</span>
      <span class="vsep"></span>
      <span class="vseg">跟随 · 位姿${I("chevron")}</span><span class="vseg">视图 · 后视${I("chevron")}</span>
    </div>
    <canvas id="gizmo" class="gizmo"></canvas>
    <div class="hud hud-bl">
      <div class="crumbs"><span class="pill">${I("cube")}objects</span><span class="pill">tf</span><span class="pill ok">${I("check")}TF 同步</span></div>
      <div class="lrow" style="--c:#5b8def"><i></i>目标框 · 3<span class="iconbtn sm">${I("eye")}</span></div>
      <div class="lrow" style="--c:#4ade80"><i></i>预测轨迹<span class="iconbtn sm">${I("eye")}</span></div>
      <div class="lrow" style="--c:#96a3ba"><i></i>激光雷达<span class="iconbtn sm">${I("eye")}</span></div>
      <div class="lrow" style="--c:#6b7280"><i></i>参考线<span class="iconbtn sm">${I("eyeoff")}</span></div>
    </div>
    <div class="hud hud-br"><span class="pill num">3,904 三角 · 60 fps · WebGL2</span></div>
    <div class="seltag">目标 1<span>dist 8.4 m · conf 0.94</span></div>
  </div></section>`;
}

function plotPanel() {
  return `<section class="panel p-plot"><header class="ptitle"><span class="ticon">${I("chart")}</span><span class="pname">Plot</span><span class="psub">3 条曲线</span>${actions()}</header>
  <div class="pbody"><canvas id="cplot"></canvas>
    <div class="legend"><span class="lchip" style="--c:var(--s0)"><i></i>state.accel_mps2<em>m/s²</em></span><span class="lchip" style="--c:var(--s1)"><i></i>目标 1.dist<em>m</em></span><span class="lchip" style="--c:var(--s2)"><i></i>state.yaw_rate<em>rad/s</em></span><span class="lchip ghost">${I("plus")}添加</span></div>
  </div></section>`;
}

function rawPanel() {
  return `<section class="panel p-raw"><header class="ptitle"><span class="ticon">${I("code")}</span><span class="pname">Raw</span><span class="psub">/vehicle/state</span>${actions()}</header>
  <div class="ptoolbar"><span class="select">state ${I("chevron")}</span><span class="seg"><span class="on">十六进制</span><span>文本</span><span>结构</span></span><span class="pill num" style="margin-left:auto">seq 3,412 · 489,570 B</span></div>
  <div class="pbody"><pre id="hex" class="hex"></pre></div></section>`;
}

function imgPanel() {
  return `<section class="panel p-img"><header class="ptitle"><span class="ticon">${I("image")}</span><span class="pname">图像</span><span class="psub">bev · jpeg</span>${actions()}</header>
  <div class="pbody imgview"><img src="assets/bev.jpg" alt="">
    <div class="ibar"><span class="seg"><span class="on">${I("expand")}适应</span><span>1:1</span></span><span class="pill">标注 2</span><span class="pill num">1656×822 · 39 KB</span></div>
  </div></section>`;
}

function logPanel() {
  const rows = [
    ["+12.301", "info", "INFO", "规划轨迹更新：24 个点，期望速度 1.2 m/s"],
    ["+12.304", "warn", "WARN", "目标 2 置信度下降：0.87 → 0.71"],
    ["+12.310", "info", "INFO", "泊车位姿重估：横向偏差 3 cm"],
    ["+12.318", "info", "INFO", "控制指令：车速 0.8 m/s，曲率 0.04"],
    ["+12.345", "info", "INFO", "感知帧 12,345 已同步（4 路）"],
    ["+12.352", "error", "ERR", "camera_2 时间戳跳变 +18 ms"],
  ];
  return `<section class="panel p-log"><header class="ptitle"><span class="ticon">${I("list")}</span><span class="pname">Log</span><span class="psub">全部通道</span>${actions()}</header>
  <div class="pbody log">${rows.map(([t, lv, lab, m]) => `<div class="lrowlog"><span class="lt num">${t}s</span><span class="lv ${lv}">${lab}</span><span class="lmsg">${m}</span></div>`).join("")}</div></section>`;
}

function contextPanel() {
  const layer = (c, name, on) => `<div class="layer" style="--c:${c}"><i></i>${name}<span class="iconbtn sm">${I(on ? "eye" : "eyeoff")}</span></div>`;
  const sw = (name, on) => `<div class="row"><span>${name}</span><span class="switch${on ? " on" : ""}"></span></div>`;
  return `<aside class="context">
  <div class="ctx-head">${I("cube")}面板设置<span class="psub">3D 场景</span><span class="iconbtn sm">${I("close")}</span></div>
  <div class="ctx-sec"><h4>数据绑定</h4>
    <div class="field"><label>场景话题</label><span class="select">objects · SceneUpdate${I("chevron")}</span></div>
    <div class="field"><label>TF</label><span class="select">tf${I("chevron")}</span></div>
  </div>
  <div class="ctx-sec"><h4>图层</h4>
    ${layer("#5b8def", "目标框 · 3", true)}${layer("#4ade80", "预测轨迹", true)}${layer("#96a3ba", "激光雷达", true)}${layer("#6b7280", "参考线", false)}
  </div>
  <div class="ctx-sec"><h4>显示</h4>
    ${sw("地面网格", true)}${sw("坐标轴", true)}${sw("车模", true)}${sw("距离雾", true)}${sw("接触阴影", true)}
  </div>
  <div class="ctx-sec"><h4>相机</h4>
    <div class="field"><label>跟随</label><span class="seg" style="flex:1"><span>关</span><span>位置</span><span class="on">位姿</span><span>朝向</span></span></div>
    <div class="field"><label>视图</label><div class="chips"><span>前</span><span class="on">后</span><span>左</span><span>右</span><span>俯视</span><span>等轴</span></div></div>
    <div class="btnrow"><span class="btn">${I("home")}回中</span><span class="btn">${I("expand")}适应场景</span></div>
  </div>
</aside>`;
}

function page(c, all = false) {
  const skins = all ? Object.values(DIRECTIONS) : [c];
  const pal = {};
  for (const sk of skins) {
    pal[sk.id] = {};
    for (const th of ["dark", "light"]) pal[sk.id][th] = { env: sk.env[th], series: sk.series[th] };
  }
  const skinSwitch = all
    ? `<div class="seg" id="skinSwitch" title="切换皮肤（配色 / 字号 / 圆角 / 3D 环境）">${skins.map((sk, i) => `<span data-skin="${sk.id}"${i === 0 ? ' class="on"' : ""}>${sk.name}</span>`).join("")}</div>`
    : "";
  return `<!doctype html>
<html lang="zh-CN" data-theme="${c.defaultTheme}" data-skin="${c.id}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>traxis 美化方案 · ${all ? "三皮肤实时切换" : c.name}</title>
<style>${css()}${skins.map(skinCss).join("\n")}
</style>
</head>
<body>
<div class="app">
  <header class="appbar">
    <div class="brand">
      <img class="light-logo" src="../../../apps/web/src/brand/traxis-light.svg" alt="traxis"/>
      <img class="dark-logo" src="../../../apps/web/src/brand/traxis-dark.svg" alt="traxis"/>
    </div>
    <span class="chip"><span class="dot"></span>samples/drive${I("chevron")}</span>
    <span class="chip">${I("layout")}泊车复盘${I("chevron")}</span>
    <div class="spacer"></div>
    ${skinSwitch}
    <div class="search">${I("search")}<span>搜索面板、话题、命令</span><kbd>⌘K</kbd></div>
    <button class="iconbtn" id="themeBtn" title="切换明暗主题">${I("sun")}</button>
    <span class="iconbtn">${I("globe")}</span>
    <span class="iconbtn">${I("more")}</span>
  </header>
  <div class="body">
    ${rail(c)}
    <main class="workspace">
      ${camPanel(c, 0)}${camPanel(c, 1)}${camPanel(c, 2)}
      ${scene3dPanel(c)}${plotPanel()}
      ${rawPanel()}${imgPanel()}${logPanel()}
    </main>
    ${contextPanel()}
  </div>
  <section class="timeline">
    <canvas id="tlRuler"></canvas>
    <canvas id="tlLanes"></canvas>
    <div class="transport">
      <div class="readout"><span class="t">00:12.345</span><span class="total">/ 00:30.000</span></div>
      <div class="tgroup"><span class="tbtn">${I("skipback")}</span><span class="tbtn primary">${I("pause")}</span><span class="tbtn on">${I("loop")}</span></div>
      <div class="speed"><span class="seg"><span>0.5×</span><span class="on">1×</span><span>2×</span><span>4×</span></span></div>
    </div>
  </section>
  <footer class="statusbar">
    <span class="num">6 轨</span><span class="num">39 通道</span><span class="num">11,283 消息</span><span class="num">30.0 s</span>
    <span class="spacer"></span>
    <span>循环 08.0–22.0 s</span>
    <span class="pill">WebGL2</span><span class="pill num">60 fps</span><span class="pill num">wasm 3%</span>
  </footer>
</div>
<script>
window.PAL = ${JSON.stringify(pal)};
(${clientScript.toString()})();
</script>
</body>
</html>`;
}

// ---------------------------------------------------------------- 浏览器端绘制（原样注入页面）
function clientScript() {
  const PAL = window.PAL;
  const $ = (s) => document.querySelector(s);
  const root = document.documentElement;
  // 双轴：皮肤（配色/字号/圆角/3D 环境）× 明暗
  const pal = () => PAL[root.dataset.skin][root.dataset.theme];
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const mono = 'ui-monospace,"SF Mono",Menlo,Consolas,monospace';
  const rgba = (c, a) => (Array.isArray(c) ? `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})` : c);
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  function setup(cv) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = cv.clientWidth, H = cv.clientHeight;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    const ctx = cv.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, W, H };
  }
  function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
  function rr(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }

  // ---- 3D：天空/地面渐变 + 距离雾 + 网格 + 车模 + 目标框 + 轨迹 + 激光点 + 选中括号
  function draw3d() {
    const cv = $("#c3d"); if (!cv) return;
    const { ctx, W, H } = setup(cv);
    const env = pal().env;
    const yaw = 3.42, pitch = 0.36, dist = 14.5, fov = 56, target = [2.4, -1.2, 0.2];
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const eye = [target[0] + dist * cp * Math.cos(yaw), target[1] + dist * cp * Math.sin(yaw), target[2] + dist * sp];
    const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
    const f = norm(sub(target, eye)), r = norm(cross(f, [0, 0, 1])), u = cross(r, f);
    const fpx = (H / 2) / Math.tan((fov * Math.PI) / 360);
    const P = (x, y, z) => { const dx = x - eye[0], dy = y - eye[1], dz = z - eye[2]; const zz = dx * f[0] + dy * f[1] + dz * f[2]; if (zz < 0.1) return null; return [W / 2 + ((dx * r[0] + dy * r[1] + dz * r[2]) / zz) * fpx, H / 2 - ((dx * u[0] + dy * u[1] + dz * u[2]) / zz) * fpx, zz]; };
    const yh = H / 2 - fpx * Math.tan(pitch);
    const fog = (z) => Math.max(0, Math.min(1, 1 - (z - env.fogNear) / (env.fogFar - env.fogNear)));

    // 天空 / 地面
    const y0 = Math.max(0, yh);
    let g = ctx.createLinearGradient(0, 0, 0, Math.max(1, y0));
    g.addColorStop(0, rgba(env.skyTop, 1)); g.addColorStop(1, rgba(env.skyHrz, 1));
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, y0);
    g = ctx.createLinearGradient(0, y0, 0, H);
    g.addColorStop(0, rgba(env.groundFar, 1)); g.addColorStop(0.3, rgba(mix(env.groundFar, env.ground, 0.55), 1)); g.addColorStop(1, rgba(env.ground, 1));
    ctx.fillStyle = g; ctx.fillRect(0, y0, W, H - y0);
    if (env.horizonGlow) {
      g = ctx.createLinearGradient(0, y0 - 14, 0, y0 + 14);
      g.addColorStop(0, rgba(env.gridMajor, 0)); g.addColorStop(0.5, rgba(env.gridMajor, 0.55)); g.addColorStop(1, rgba(env.gridMajor, 0));
      ctx.fillStyle = g; ctx.fillRect(0, y0 - 14, W, 28);
    }

    // 网格（地面 z=0；远处随雾淡出）
    const sample = (a, b, step) => { const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step)); const o = []; for (let i = 0; i <= n; i++) { const t = i / n; o.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, 0]); } return o; };
    const poly = (pts) => { let ok = true; const q = pts.map((p) => { const s = P(p[0], p[1], p[2]); if (!s) ok = false; return s; }); if (!ok) return null; ctx.beginPath(); q.forEach((s, i) => (i ? ctx.lineTo(s[0], s[1]) : ctx.moveTo(s[0], s[1]))); return q; };
    const line = (pts, style, width) => { let prev = null; for (const q of pts) { const a = prev ? P(prev[0], prev[1], prev[2]) : null, b = P(q[0], q[1], q[2]); if (a && b && prev) { ctx.strokeStyle = style(b[2]); ctx.lineWidth = width; ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); } prev = q; } };
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    for (let i = -8; i <= 8; i++) { if (i % 5 === 0) continue; line(sample([i, -8], [i, 8], 1), (z) => rgba(env.gridMinor, env.gridMinorA * fog(z)), 0.8); line(sample([-8, i], [8, i], 1), (z) => rgba(env.gridMinor, env.gridMinorA * fog(z)), 0.8); }
    for (let i = -80; i <= 80; i += 5) { const a = i === 0 ? 1 : 0.85; line(sample([i, -80], [i, 80], 2.5), (z) => rgba(env.gridMajor, env.gridMajorA * a * fog(z)), 1.3); line(sample([-80, i], [80, i], 2.5), (z) => rgba(env.gridMajor, env.gridMajorA * a * fog(z)), 1.3); }
    const axis = (a, b, c) => line([a, b], (z) => rgba(c, 0.95 * fog(z)), 2);
    axis([0, 0, 0], [3, 0, 0], [239, 68, 68]); axis([0, 0, 0], [0, 3, 0], [34, 197, 94]); axis([0, 0, 0], [0, 0, 3], [96, 165, 250]);

    // 车底接触阴影
    ctx.save(); ctx.filter = `blur(${Math.max(3, W / 170)}px)`; ctx.fillStyle = rgba(env.shadow, env.shadowA);
    if (poly([[-2.7, -1.3, 0.02], [2.7, -1.3, 0.02], [2.7, 1.3, 0.02], [-2.7, 1.3, 0.02]])) ctx.fill();
    ctx.restore();

    // 预测轨迹（宽带走 + 中心线 + 方向箭头）
    const path = []; for (let i = 0; i <= 64; i++) { const t = i / 64; path.push([2.4 + 30 * t, -9 * t * t * (3 - 2 * t), 0.02]); }
    const seg = (a, b, style, lw) => { ctx.strokeStyle = style; ctx.lineWidth = lw; ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); };
    for (let i = 1; i < path.length; i++) { const a = P(...path[i - 1]), b = P(...path[i]); if (!a || !b) continue; const z = (a[2] + b[2]) / 2; seg(a, b, rgba(env.path, 0.2 * fog(z)), Math.max(1.5, (fpx * 0.6) / z)); }
    for (let i = 1; i < path.length; i++) { const a = P(...path[i - 1]), b = P(...path[i]); if (!a || !b) continue; const z = (a[2] + b[2]) / 2; seg(a, b, rgba(env.pathCore, 0.9 * fog(z)), Math.max(1, (fpx * 0.07) / z)); }
    for (let k = 6; k < 60; k += 9) { const a = P(...path[k]), b = P(...path[k + 2]), m = P(...path[k + 1]); if (!a || !b || !m) continue; const ang = Math.atan2(b[1] - a[1], b[0] - a[0]); const s = Math.max(4, (fpx * 0.35) / m[2]); ctx.strokeStyle = rgba(env.pathCore, 0.95 * fog(m[2])); ctx.lineWidth = 1.6; ctx.beginPath(); ctx.moveTo(m[0] - Math.cos(ang - 0.5) * s, m[1] - Math.sin(ang - 0.5) * s); ctx.lineTo(m[0], m[1]); ctx.lineTo(m[0] - Math.cos(ang + 0.5) * s, m[1] - Math.sin(ang + 0.5) * s); ctx.stroke(); }

    // 激光点（车头前方扇形）
    const rd = rng(42);
    for (let i = 0; i < 170; i++) { const a = -1.15 + (2.3 * i) / 169; const rad = 4 + rd() * 13; const q = P(2.6 + rad * Math.cos(a), rad * Math.sin(a), 0.25); if (!q) continue; ctx.fillStyle = rgba(env.scan, 0.55 * fog(q[2])); ctx.beginPath(); ctx.arc(q[0], q[1], 1.4, 0, 7); ctx.fill(); }

    // 立体对象（面片按深度由远及近）
    const faces = [];
    const box = (cx, cy, cz, sx, sy, sz, col, wire) => { const x0 = cx - sx / 2, x1 = cx + sx / 2, y0 = cy - sy / 2, y1 = cy + sy / 2, z0 = cz - sz / 2, z1 = cz + sz / 2; const C = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]; const F = [[0, 3, 2, 1, [0, 0, -1]], [4, 5, 6, 7, [0, 0, 1]], [0, 1, 5, 4, [0, -1, 0]], [2, 3, 7, 6, [0, 1, 0]], [1, 2, 6, 5, [1, 0, 0]], [3, 0, 4, 7, [-1, 0, 0]]]; for (const [a, b, c, d, n] of F) { const cen = [(C[a][0] + C[c][0]) / 2, (C[a][1] + C[c][1]) / 2, (C[a][2] + C[c][2]) / 2]; faces.push({ pts: [C[a], C[b], C[c], C[d]], n, col, wire, depth: dot(sub(cen, eye), f) }); } };
    const targets = [[10.5, 2.2, 4.6, 2.0, 1.6, "目标 1 · 0.94"], [17.5, -6.5, 4.4, 1.9, 1.5, "目标 2 · 0.87"], [6.2, 9.8, 1.8, 1.6, 1.4, "目标 3 · 0.79"]];
    for (const [x, y, sx, sy, sz] of targets) box(x, y, sz / 2, sx, sy, sz, env.target, true);
    box(0, 0, 0.62, 4.5, 1.9, 0.74, env.car);
    box(-0.25, 0, 1.26, 2.4, 1.7, 0.54, env.glass);
    box(-0.25, 0, 1.56, 2.5, 1.74, 0.08, env.car);
    for (const wx of [1.45, -1.45]) for (const wy of [0.98, -0.98]) box(wx, wy, 0.33, 0.72, 0.22, 0.62, env.wheel);
    const L = norm([-0.45, -0.35, 0.82]);
    faces.sort((a, b) => b.depth - a.depth);
    for (const fc of faces) {
      const q = poly(fc.pts); if (!q) continue;
      const z = fc.depth; const a = fog(z);
      if (fc.wire) { ctx.fillStyle = rgba(fc.col, 0.1 * a); ctx.fill(); ctx.strokeStyle = rgba(fc.col, 0.95 * a); ctx.lineWidth = 1.2; ctx.stroke(); continue; }
      const br = 0.5 + 0.5 * Math.max(0, dot(fc.n, L)) + 0.14 * Math.max(0, dot(fc.n, [-f[0], -f[1], -f[2]]));
      ctx.fillStyle = rgba(mix(env.ground, fc.col, a).map((v) => v * br), 1); ctx.fill(); ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 1; ctx.stroke();
    }
    // 目标标签
    ctx.font = `10.5px ${mono}`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    for (const [x, y, sx, sy, sz, label] of targets) { const q = P(x, y, sz + 0.5); if (!q) continue; const w = ctx.measureText(label).width + 14; ctx.fillStyle = css("--float-bg"); rr(ctx, q[0] - w / 2, q[1] - 9, w, 18, 5); ctx.fill(); ctx.strokeStyle = rgba(env.target, 0.6 * fog(q[2])); ctx.lineWidth = 1; ctx.stroke(); ctx.fillStyle = css("--text"); ctx.fillText(label, q[0], q[1]); }
    // 选中：四角括号（目标 1）
    const t0 = targets[0]; const corners = []; for (const dx of [-1, 1]) for (const dy of [-1, 1]) for (const dz of [-1, 1]) { const q = P(t0[0] + dx * t0[2] / 2, t0[1] + dy * t0[3] / 2, t0[4] / 2 + dz * t0[4] / 2); if (q) corners.push(q); }
    if (corners.length) { const xs = corners.map((q) => q[0]), ys = corners.map((q) => q[1]); const x0 = Math.min(...xs) - 4, x1 = Math.max(...xs) + 4, y0 = Math.min(...ys) - 4, y1 = Math.max(...ys) + 4; const k = Math.min(12, (x1 - x0) / 3, (y1 - y0) / 3); ctx.strokeStyle = css("--highlight"); ctx.lineWidth = 2; ctx.lineCap = "square"; for (const [x, y, sx, sy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]]) { ctx.beginPath(); ctx.moveTo(x + sx * k, y); ctx.lineTo(x, y); ctx.lineTo(x, y + sy * k); ctx.stroke(); } }
  }

  // ---- 方向 Gizmo
  function drawGizmo() {
    const cv = $("#gizmo"); if (!cv) return;
    const { ctx, W, H } = setup(cv);
    const yaw = 3.42, pitch = 0.36, cp = Math.cos(pitch), sp = Math.sin(pitch), cx = W / 2, cy = H / 2, R = 24;
    const eye = [cp * Math.cos(yaw), cp * Math.sin(yaw), sp]; const f = [-eye[0], -eye[1], -eye[2]]; const r = [f[1], -f[0], 0]; const rl = Math.hypot(r[0], r[1]); r[0] /= rl; r[1] /= rl; const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
    ctx.fillStyle = css("--float-bg"); ctx.beginPath(); ctx.arc(cx, cy, 32, 0, 7); ctx.fill(); ctx.strokeStyle = css("--border"); ctx.lineWidth = 1; ctx.stroke();
    const axes = [[[1, 0, 0], "#ef4444", "X"], [[0, 1, 0], "#22c55e", "Y"], [[0, 0, 1], "#60a5fa", "Z"]].map(([d, c, l]) => ({ d, c, l, z: d[0] * f[0] + d[1] * f[1] + d[2] * f[2] })).sort((a, b) => a.z - b.z);
    ctx.font = `600 9.5px ${mono}`; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.lineWidth = 1.6;
    for (const a of axes) { const sx = cx + (a.d[0] * r[0] + a.d[1] * r[1]) * R, sy = cy - (a.d[0] * u[0] + a.d[1] * u[1] + a.d[2] * u[2]) * R; const nx = cx - (sx - cx), ny = cy - (sy - cy); ctx.strokeStyle = a.c; ctx.globalAlpha = 0.35; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(nx, ny); ctx.stroke(); ctx.globalAlpha = 1; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(sx, sy); ctx.stroke(); ctx.beginPath(); ctx.arc(nx, ny, 2.2, 0, 7); ctx.stroke(); ctx.fillStyle = a.c; ctx.beginPath(); ctx.arc(sx, sy, 3.4, 0, 7); ctx.fill(); ctx.fillStyle = css("--text"); ctx.fillText(a.l, sx + (sx - cx) * 0.22, sy + (sy - cy) * 0.22); }
  }

  // ---- Plot：网格 + 三条曲线 + 面积 + 十字线读数
  function drawPlot() {
    const cv = $("#cplot"); if (!cv) return;
    const { ctx, W, H } = setup(cv);
    const S = pal().series;
    const L = 46, R = 14, T = 42, B = 22, pw = W - L - R, ph = H - T - B;
    const X = (t) => L + (t / 30) * pw, Y = (v) => T + ph - v * ph;
    ctx.strokeStyle = css("--plot-grid"); ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) { const y = Math.round(T + (ph * i) / 4) + 0.5; ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(W - R, y); ctx.stroke(); }
    for (let t = 0; t <= 30; t += 5) { const x = Math.round(X(t)) + 0.5; ctx.beginPath(); ctx.moveTo(x, T); ctx.lineTo(x, T + ph); ctx.stroke(); }
    ctx.fillStyle = css("--dim"); ctx.font = `10px ${mono}`; ctx.textAlign = "right"; ctx.textBaseline = "middle";
    ["2.0", "1.5", "1.0", "0.5", "0"].forEach((s, i) => ctx.fillText(s, L - 8, T + (ph * i) / 4));
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    for (let t = 0; t <= 30; t += 5) ctx.fillText(`${t}s`, X(t), T + ph + 6);
    const rd = rng(7);
    const fns = [(t) => 0.56 + 0.16 * Math.sin(t * 0.55) + 0.05 * Math.sin(t * 2.3) + (rd() - 0.5) * 0.012, (t) => 0.36 + 0.12 * Math.cos(t * 0.8 + 1) + (rd() - 0.5) * 0.03, (t) => 0.22 + 0.1 * Math.sin(t * 0.33 + 2) + 0.035 * Math.sin(t * 1.7 + 0.4) + (rd() - 0.5) * 0.006];
    const pts = fns.map((fn) => { const o = []; for (let t = 0; t <= 30; t += 0.12) o.push([X(t), Y(fn(t)), fn(t)]); return o; });
    // 面积（第一条）
    const g = ctx.createLinearGradient(0, T, 0, T + ph); g.addColorStop(0, S[0] + "40"); g.addColorStop(1, S[0] + "00");
    ctx.fillStyle = g; ctx.beginPath(); ctx.moveTo(pts[0][0][0], Y(0)); for (const p of pts[0]) ctx.lineTo(p[0], p[1]); ctx.lineTo(pts[0][pts[0].length - 1][0], Y(0)); ctx.closePath(); ctx.fill();
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    pts.forEach((ps, i) => { ctx.strokeStyle = S[i]; ctx.lineWidth = 1.7; ctx.beginPath(); ps.forEach((p, k) => (k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.stroke(); });
    // 十字线 + 读数
    const tc = 12.345, x = X(tc);
    ctx.setLineDash([3, 3]); ctx.strokeStyle = css("--dim"); ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x, T); ctx.lineTo(x, T + ph); ctx.stroke(); ctx.setLineDash([]);
    const names = ["state.accel_mps2", "目标 1.dist", "state.yaw_rate"]; const vals = [fns[0](tc), fns[1](tc), fns[2](tc)]; const units = ["m/s²", "m", "rad/s"];
    pts.forEach((ps, i) => { const y = Y(vals[i]); ctx.fillStyle = S[i]; ctx.beginPath(); ctx.arc(x, y, 4, 0, 7); ctx.fill(); ctx.fillStyle = css("--surface"); ctx.beginPath(); ctx.arc(x, y, 1.8, 0, 7); ctx.fill(); });
    // 读数框从图例下面开始：图例（HTML）压在画布上沿，贴着绘图区顶边会叠到它上
    const bw = 150, bh = 16 + vals.length * 17 + 8, bx = Math.min(x + 12, W - R - bw - 6), by = T + 26;
    ctx.fillStyle = css("--float-bg"); rr(ctx, bx, by, bw, bh, 7); ctx.fill(); ctx.strokeStyle = css("--border"); ctx.lineWidth = 1; ctx.stroke();
    ctx.textAlign = "left"; ctx.textBaseline = "middle";
    vals.forEach((v, i) => { const y = by + 16 + i * 17; ctx.fillStyle = S[i]; ctx.beginPath(); ctx.arc(bx + 12, y, 3.4, 0, 7); ctx.fill(); ctx.fillStyle = css("--dim"); ctx.font = `10.5px ${mono}`; ctx.fillText(names[i], bx + 21, y); ctx.fillStyle = css("--text"); ctx.font = `600 11px ${mono}`; ctx.fillText(`${v.toFixed(2)} ${units[i]}`, bx + bw - 10 - ctx.measureText(`${v.toFixed(2)} ${units[i]}`).width, y); });
  }

  // ---- 时间轴：自适应刻度 + 关键帧 / 热度 / 标注 / 循环区 + 播放头
  function drawTimeline() {
    const T1 = 30, cur = 12.345, loop = [8, 22], padL = 16, padR = 16;
    const accent = css("--accent"), hl = css("--highlight"), dim = css("--dim"), mid = css("--mid");
    // 标尺
    const R0 = setup($("#tlRuler"));
    let ctx = R0.ctx, W = R0.W;
    let X = (t) => padL + (t / T1) * (W - padL - padR);
    ctx.fillStyle = css("--sunken"); ctx.fillRect(0, 0, W, 20);
    ctx.strokeStyle = css("--border-strong"); ctx.lineWidth = 1;
    for (let t = 0; t <= T1; t++) { const x = Math.round(X(t)) + 0.5, major = t % 5 === 0; ctx.beginPath(); ctx.moveTo(x, major ? 7 : 13); ctx.lineTo(x, 20); ctx.stroke(); }
    ctx.fillStyle = dim; ctx.font = `10px ${mono}`; ctx.textAlign = "center"; ctx.textBaseline = "top";
    for (let t = 0; t <= T1; t += 5) ctx.fillText(`${t}s`, X(t), 2);
    // 轨道
    const L0 = setup($("#tlLanes"));
    ctx = L0.ctx; W = L0.W;
    const H = L0.H;
    X = (t) => padL + (t / T1) * (W - padL - padR);
    ctx.fillStyle = css("--surface"); ctx.fillRect(0, 0, W, H);
    // 循环区
    const lx0 = X(loop[0]), lx1 = X(loop[1]);
    ctx.fillStyle = css("--accent-soft"); ctx.fillRect(lx0, 0, lx1 - lx0, H);
    ctx.fillStyle = accent; ctx.fillRect(lx0, 0, 1.5, H); ctx.fillRect(lx1 - 1.5, 0, 1.5, H);
    rr(ctx, lx0 - 2.5, 12, 5, 16, 2.5); ctx.fill(); rr(ctx, lx1 - 2.5, 12, 5, 16, 2.5); ctx.fill();
    // 关键帧（视频轨 ×4）
    ctx.fillStyle = accent; ctx.globalAlpha = 0.55;
    const rd = rng(11);
    for (let row = 0; row < 4; row++) { let t = row * 0.17 + rd() * 0.3; while (t < 38.5) { ctx.fillRect(X(t), 4 + row * 3.1, 1.4, 2); t += 0.5 + rd() * 0.04; } }
    ctx.globalAlpha = 1;
    // 消息热度（对称面积）
    const heat = css("--accent2");
    ctx.fillStyle = heat; ctx.globalAlpha = 0.28; ctx.beginPath(); ctx.moveTo(X(0), 25);
    for (let t = 0; t <= T1; t += 0.2) { const v = 0.5 + 0.5 * Math.sin(t * 0.9) * Math.cos(t * 0.23) + (Math.sin(t * 5.1) * 0.08); ctx.lineTo(X(t), 25 - v * 6); }
    for (let t = T1; t >= 0; t -= 0.2) { const v = 0.5 + 0.5 * Math.sin(t * 0.9) * Math.cos(t * 0.23) + (Math.sin(t * 5.1) * 0.08); ctx.lineTo(X(t), 25 + v * 6); }
    ctx.closePath(); ctx.fill(); ctx.globalAlpha = 1;
    // 标注：区间带 + 点旗标
    ctx.fillStyle = css("--warn"); ctx.globalAlpha = 0.4; ctx.fillRect(X(24), 33, X(27) - X(24), 5); ctx.globalAlpha = 1;
    ctx.fillStyle = hl;
    for (const t of [7.2, 19.5, 31]) { const x = X(t); ctx.beginPath(); ctx.moveTo(x, 31); ctx.lineTo(x + 4, 38); ctx.lineTo(x - 4, 38); ctx.closePath(); ctx.fill(); }
    // 播放头
    const xr = Math.round(padL + (cur / T1) * (R0.W - padL - padR)) + 0.5;
    for (const [k, x] of [[R0, xr], [L0, Math.round(X(cur)) + 0.5]]) { k.ctx.strokeStyle = hl; k.ctx.lineWidth = 2; k.ctx.beginPath(); k.ctx.moveTo(x, 0); k.ctx.lineTo(x, k.H); k.ctx.stroke(); k.ctx.fillStyle = hl; k.ctx.beginPath(); k.ctx.moveTo(x - 5, 0); k.ctx.lineTo(x + 5, 0); k.ctx.lineTo(x, 6); k.ctx.closePath(); k.ctx.fill(); }
    void mid;
  }

  function renderRaw() {
    const el = $("#hex"); if (!el) return;
    const rd = rng(1234); let s = "";
    for (let row = 0; row < 9; row++) { let hx = "", asc = ""; for (let i = 0; i < 16; i++) { const b = row === 0 && i < 4 ? [0, 1, 0, 0][i] : Math.floor(rd() * 256); hx += b.toString(16).padStart(2, "0") + (i === 7 ? "  " : " "); const ch = b >= 32 && b < 127 ? String.fromCharCode(b) : "·"; asc += ch === "&" || ch === "<" || ch === ">" ? "·" : ch; } s += `<span class="addr">${(row * 16).toString(16).padStart(8, "0")}</span>  ${hx} <span class="asc">${asc}</span>\n`; }
    el.innerHTML = s;
  }

  function drawAll() { draw3d(); drawGizmo(); drawPlot(); drawTimeline(); renderRaw(); }
  document.getElementById("themeBtn").onclick = () => { root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark"; drawAll(); };
  // 皮肤切换：改一个属性 → 全部 CSS 变量与结构规则随之生效；画布类内容按新令牌重绘
  const skinBtns = Array.from(document.querySelectorAll("#skinSwitch span"));
  if (skinBtns.length) {
    // 支持 ?skin=studio|air|cockpit&theme=dark|light 直达某个组合
    const q = new URLSearchParams(location.search);
    if (q.get("skin") && PAL[q.get("skin")]) root.dataset.skin = q.get("skin");
    if (q.get("theme") === "dark" || q.get("theme") === "light") root.dataset.theme = q.get("theme");
    const sync = () => skinBtns.forEach((b) => b.classList.toggle("on", b.dataset.skin === root.dataset.skin));
    sync();
    for (const b of skinBtns) b.onclick = () => { root.dataset.skin = b.dataset.skin; sync(); drawAll(); };
  }
  window.addEventListener("resize", drawAll);
  drawAll();
}

// ---------------------------------------------------------------- 输出
for (const c of Object.values(DIRECTIONS)) {
  writeFileSync(join(here, `${c.id}.html`), page(c));
  console.log(`写入 ${c.id}.html  ${c.name}`);
}
writeFileSync(join(here, "index.html"), page(DIRECTIONS.studio, true));
console.log("写入 index.html  三皮肤实时切换（顶栏 A / B / C + 明暗按钮）");
