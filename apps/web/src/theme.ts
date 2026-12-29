/**
 * 主题（浅色 / 深色）与皮肤（studio / cloud / paper / cockpit）。
 *
 * 实现方式：所有颜色走 CSS 变量（`--xv-*`），`<html data-skin>` 与 `<html data-theme>`
 * 双轴切换变量表。Canvas 无法使用 `var()`，用 `themeColor()` 读取当前变量
 * 解析值（带缓存，任一轴切换时自动失效并通知订阅者重绘）。
 */

export type Theme = "light" | "dark";
export const SKINS = ["studio", "cloud", "paper", "cockpit"] as const;
export type Skin = typeof SKINS[number];
export const DEFAULT_SKIN: Skin = "studio";
/**
 * 皮肤标识：内置皮肤，或扩展贡献的 `<扩展名>.<id>`（扩展装进来后往 <html data-skin> 注入自己的变量表，
 * 皮肤选择、保存、恢复走同一条路）。
 */
export type SkinId = Skin | (string & {});

/** 扩展皮肤的标识形如 `xv-theme-night.night`（两段以上，点分段） */
export const isExtSkin = (s: string): boolean => /^[a-z0-9][a-z0-9.-]*\.[a-z0-9-]+$/.test(s);
const validSkin = (id: string) => SKINS.includes(id as Skin) || isExtSkin(id);

const STORAGE_KEY = "xv-theme";
const SKIN_KEY = "xv-skin";
/** 没有任何偏好时的兜底（C5：跟随系统在 initTheme 里处理，这里只兜 init 之前） */
const DEFAULT_THEME: Theme = "light";

type Listener = (t: Theme) => void;
const listeners = new Set<Listener>();

let current: Theme = DEFAULT_THEME;
let currentSkin: SkinId = DEFAULT_SKIN;
/** 变量解析缓存（canvas 每帧取色，避免重复 getComputedStyle） */
const colorCache = new Map<string, string>();

function readStored(): Theme | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === "light" || v === "dark") return v;
    return null; // 没有本地偏好 → 交给系统偏好
  } catch {
    /* 隐私模式等：忽略 */
  }
  return DEFAULT_THEME;
}

/** 系统偏好（C5：主题跟随系统；URL 参数与本地偏好都优先于它）。 */
function systemTheme(): Theme {
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return DEFAULT_THEME;
  }
}

/** 把主题写到 <html data-theme>（CSS 变量表据此切换）。 */
export function applyTheme(t: Theme): void {
  current = t;
  colorCache.clear();
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = t;
  }
}

/** 启动时调用：?theme= 参数优先（测试/分享用），其次本地偏好，最后默认浅色。 */
export function initTheme(): Theme {
  let forced: Theme | null = null;
  try {
    const q = new URLSearchParams(window.location.search).get("theme");
    if (q === "light" || q === "dark") forced = q;
  } catch {
    /* 忽略 */
  }
  const t = forced ?? readStored() ?? systemTheme();
  applyTheme(t);
  return t;
}

export function getTheme(): Theme {
  return current;
}

export function setTheme(t: Theme): void {
  applyTheme(t);
  try {
    localStorage.setItem(STORAGE_KEY, t);
  } catch {
    /* 忽略 */
  }
  for (const fn of listeners) fn(t);
}

export function toggleTheme(): Theme {
  const next: Theme = current === "light" ? "dark" : "light";
  setTheme(next);
  return next;
}

export function subscribeTheme(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** 把皮肤写到 <html data-skin>（布局令牌 + 颜色表据此切换）；扩展皮肤由扩展自己注入变量表。 */
export function applySkin(s: SkinId): boolean {
  if (!validSkin(s)) return false;
  currentSkin = s;
  colorCache.clear();
  if (typeof document !== "undefined") {
    document.documentElement.dataset.skin = s;
  }
  return true;
}

function skinPreference(value: string | null): SkinId | null {
  if (value === "air") return "cloud";
  return value && validSkin(value) ? value : null;
}

function persistSkin(s: SkinId) {
  try {
    localStorage.setItem(SKIN_KEY, s);
  } catch {
    // 存储不可用时，仍允许在当前会话切换皮肤。
  }
}

function readStoredSkin(): SkinId | null {
  try {
    const v = localStorage.getItem(SKIN_KEY);
    const skin = skinPreference(v);
    if (skin && skin !== v) persistSkin(skin);
    return skin;
  } catch {
    return null;
  }
}

/** 链接优先于已保存的皮肤，首次启动使用 Studio。旧 Air 偏好迁移到云屿。 */
export function initSkin(): SkinId {
  let forced: SkinId | null = null;
  try {
    forced = skinPreference(new URLSearchParams(window.location.search).get("skin"));
  } catch {
    /* 忽略 */
  }
  const s = forced ?? readStoredSkin() ?? DEFAULT_SKIN;
  applySkin(s);
  return s;
}

export function getSkin(): SkinId {
  return currentSkin;
}

export function setSkin(s: SkinId): void {
  if (!applySkin(s)) return;
  persistSkin(s);
  // 皮肤换掉的不只是颜色，还有布局档（字号/圆角/控件高）：
  // 画布面板缓存的取色与量好的布局都要重来，所以走同一组订阅者让它们整体重建
  for (const fn of listeners) fn(current);
}

/**
 * 读取当前主题下某个 CSS 变量的解析值（canvas 绘制用）。
 * 例：themeColor("--xv-bg") → "#f7f8fa"
 */
export function themeColor(name: string, fallback = "#888888"): string {
  const hit = colorCache.get(name);
  if (hit) return hit;
  if (typeof document === "undefined") return fallback;
  let v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  // 一个变量可能是用另一个变量定义的（如 --xv-series-1: var(--xv-accent)）：
  // 浏览器读出自定义属性时不会展开这层引用，跟着引用再读，直到拿到具体的值
  for (let i = 0; i < 8; i++) {
    const m = /^var\((--[\w-]+)\)$/.exec(v);
    if (!m) break;
    v = getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim();
  }
  const out = v || fallback;
  colorCache.set(name, out);
  return out;
}

/**
 * 把可能是 CSS 变量的颜色解析成画布能用的具体颜色。
 * 画布不认 var()：无效赋值会被静默忽略，沿用上一次设的颜色。
 */
export function cssColor(color: string): string {
  const m = /^var\((--[\w-]+)\)$/.exec(color);
  return m ? themeColor(m[1]) : color;
}

const relLum = (r: number, g: number, b: number): number => {
  const f = (x: number) => {
    const v = x <= 1 ? x : x / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};

/** 当前画布背景的相对亮度（0..1）。 */
export function canvasBgLum(): number {
  const { r, g, b } = hexToRgb01(themeColor("--xv-canvas-bg"));
  return relLum(r, g, b);
}

/**
 * 数据自带颜色对当前背景的对比度适配。
 *
 * 场景数据里的文字/线条常用白色（为深色背景设计）；换成浅色背景后
 * 会"白字压白底"看不见。这里按背景亮度把颜色压暗/提亮到至少 2.4:1，
 * 同时尽量保留原色相。已达标则原样返回。
 *
 * @param rgb 分量范围 0..1（与 SceneUpdate 的 color 一致）
 */
export function adaptColor(r: number, g: number, b: number, minRatio = 2.4): [number, number, number] {
  const Lb = canvasBgLum();
  const L = relLum(r, g, b);
  const ratio = (Math.max(L, Lb) + 0.05) / (Math.min(L, Lb) + 0.05);
  if (ratio >= minRatio) return [r, g, b];
  const lightBg = Lb > 0.5;
  // 朝黑（浅底）或朝白（深底）混合，找到刚好达标的最小改动
  for (let i = 1; i <= 10; i++) {
    const t = i / 10;
    const nr = lightBg ? r * (1 - t) : r + (1 - r) * t;
    const ng = lightBg ? g * (1 - t) : g + (1 - g) * t;
    const nb = lightBg ? b * (1 - t) : b + (1 - b) * t;
    const L2 = relLum(nr, ng, nb);
    const r2 = (Math.max(L2, Lb) + 0.05) / (Math.min(L2, Lb) + 0.05);
    if (r2 >= minRatio) return [nr, ng, nb];
  }
  return lightBg ? [0, 0, 0] : [1, 1, 1];
}

/**
 * 文字颜色的主题适配。
 *
 * 场景文字多为中性白（深色背景专用）。浅色主题下直接映射为主题正文字色，
 * 比"把白压成灰"更清晰；彩色文字则保证至少 3:1 对比度。
 */
export function adaptTextColor(r: number, g: number, b: number, a = 1): [number, number, number, number] {
  const sat = Math.max(r, g, b) - Math.min(r, g, b);
  if (sat < 0.15) {
    const t = hexToRgb01(themeColor("--xv-text"));
    return [t.r, t.g, t.b, a];
  }
  const [nr, ng, nb] = adaptColor(r, g, b, 3.0);
  return [nr, ng, nb, a];
}

/** 构建时 #rrggbb 可能被缩写为 #rgb，画布与 GPU 需要相同的 0..1 分量。 */
export function hexToRgb01(hex: string): { r: number; g: number; b: number; a: number } {
  const m = hex.trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return { r: 0.05, g: 0.06, b: 0.08, a: 1 };
  const n = parseInt(m[1].length === 3 ? m[1].replace(/./g, "$&$&") : m[1], 16);
  return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255, a: 1 };
}
