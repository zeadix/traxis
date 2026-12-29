/**
 * 主题（浅色 / 深色）e2e。
 *
 * 验证：
 * 1. 默认是浅色（无 ?theme、无本地偏好）；
 * 2. 通过顶栏按钮切换时，皮肤的 CSS 变量与页面计算样式同步；
 * 3. 刷新后保持选择（localStorage）；
 * 4. 两套主题下的文字对比度均达标（无"黑字压黑底/白字压白底"）。
 */
import { chromium } from "playwright";
import { skinIds } from "./lib/skins.mjs";

const BASE = (process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183") + "/?pkg=/samples/drive&lang=zh";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));

const snapshot = () =>
  page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    const g = (n) => cs.getPropertyValue(n).trim();
    const parse = (c) => {
      // Chromium serializes color-mix(in srgb, …) this way, including selected tabs.
      const mixed = c.match(/^color\(srgb ([^/)]+)(?:\/ ([\d.]+))?\)$/);
      if (mixed) {
        const [r,g,b] = mixed[1].trim().split(/\s+/).map(v => Number(v) * 255);
        return {r,g,b,a:Number(mixed[2] ?? 1)};
      }
      const m = c.match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const v = m[1].split(",").map(Number);
      return { r: v[0], g: v[1], b: v[2], a: v[3] ?? 1 };
    };
    const lum = ({ r, g, b }) => {
      const f = (x) => {
        x /= 255;
        return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const bgOf = (el) => {
      let n = el;
      while (n && n !== document.documentElement) {
        const c = parse(getComputedStyle(n).backgroundColor);
        if (c && c.a > 0.5) return c;
        n = n.parentElement;
      }
      return parse(getComputedStyle(document.body).backgroundColor) ?? { r: 255, g: 255, b: 255, a: 1 };
    };
    // 低对比文本扫描
    const low = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const t = node.textContent.trim();
      if (!t) continue;
      const el = node.parentElement;
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const st = getComputedStyle(el);
      if (st.visibility === "hidden" || +st.opacity < 0.5) continue;
      const fg = parse(st.color);
      if (!fg || fg.a < 0.5) continue;
      const bg = bgOf(el);
      const L1 = lum(fg);
      const L2 = lum(bg);
      const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
      if (ratio < 4.5) low.push(`"${t.slice(0, 16)}" ${st.color} on rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)})`);
    }
    return {
      theme: document.documentElement.dataset.theme,
      skin: document.documentElement.dataset.skin,
      bg: g("--xv-bg"),
      text: g("--xv-text"),
      bodyBg: getComputedStyle(document.body).backgroundColor,
      bodyColor: getComputedStyle(document.body).color,
      lowContrast: [...new Set(low)].slice(0, 6),
    };
  });

const menu = page.locator(".xv-look-toggle");
const settings = page.locator("#xv-app-settings");
const toggle = page.locator(".xv-appbar .xv-theme-toggle");
const switchTheme = async () => {
  const current = await page.locator("html").getAttribute("data-theme");
  await toggle.click();
  await page.waitForFunction(before => window.__xvSceneRef?.appearance?.mode === document.documentElement.dataset.theme &&
    document.documentElement.dataset.theme !== before, current);
  await page.waitForTimeout(500);
};

// ---- 1) 默认浅色 ----
await page.goto(BASE, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(1800);
const light = await snapshot();
console.log("默认:", JSON.stringify(light));

// ---- 2) 切到深色 ----
await switchTheme();
const dark = await snapshot();
console.log("切换后:", JSON.stringify(dark));

// Keep the menu open to include its selected and inactive controls in the contrast scan.
await menu.click();
const darkSkins = [];
const darkBackground = {
  studio: "rgb(41, 50, 62)", cloud: "rgb(37, 49, 66)",
  paper: "rgb(47, 43, 40)", cockpit: "rgb(41, 50, 62)",
};
for (const skin of skinIds) {
  const radio = settings.locator(`[data-skin-option="${skin}"]`);
  await radio.click();
  await settings.locator(`[data-skin-option="${skin}"][aria-checked="true"]`).waitFor();
  await page.waitForFunction(bg => getComputedStyle(document.body).backgroundColor === bg, darkBackground[skin]);
  const s = await snapshot();
  console.log(skin, JSON.stringify(s));
  darkSkins.push(s.skin === skin && s.theme === "dark" && s.bodyBg === darkBackground[skin] && !s.lowContrast.length);
}
await settings.locator('[data-skin-option="studio"]').click();
await menu.click();

// ---- 3) 刷新保持 ----
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(1200);
const persisted = await page.evaluate(() => document.documentElement.dataset.theme);
console.log("刷新后主题:", persisted);

// ---- 3.5) 场景文字/线条颜色随主题适配（数据里的白色文字在浅色下应变深） ----
const adaptIn = async () => {
  // Inspect the rendered label buffer in both the dev server and production build.
  await page.waitForFunction(() => window.__xvSceneRef?.texts?.vertexCount > 0);
  return page.evaluate(() => {
    const sc = window.__xvSceneRef;
    return {
      theme: sc.appearance.mode,
      text: Array.from(sc.texts.vertexData.slice(5,8)),
      label: sc.texts.labels[0],
    };
  });
};
const darkAdapt = await adaptIn();
await switchTheme();
const lightAdapt = await adaptIn();
console.log("深色下白色文字 →", JSON.stringify(darkAdapt), " 浅色下 →", JSON.stringify(lightAdapt));

// ---- 4) 切回浅色 ----
const backToLight = await snapshot();

console.log("页面错误:", errors.length ? errors.slice(0, 3) : "无");
const ok =
  light.theme === "light" &&
  light.skin === "studio" &&
  light.bg.toLowerCase() === "#f1f2f5" &&
  light.bodyBg === "rgb(241, 242, 245)" &&
  light.lowContrast.length === 0 &&
  dark.theme === "dark" &&
  dark.skin === "studio" &&
  dark.bg.toLowerCase() === "#29323e" &&
  dark.bodyBg === darkBackground.studio &&
  dark.lowContrast.length === 0 &&
  darkSkins.every(Boolean) &&
  persisted === "dark" &&
  // 深色：白字保持白；浅色：白字被映射成深色（通道均值明显变暗）
  darkAdapt.label === lightAdapt.label &&
  darkAdapt.text.every((v) => v > 0.85) &&
  lightAdapt.text.every((v) => v < 0.35) &&
  backToLight.theme === "light" &&
  backToLight.bodyBg === light.bodyBg &&
  backToLight.bodyColor === light.bodyColor &&
  backToLight.lowContrast.length === 0 &&
  errors.length === 0;
console.log(ok ? "OK 主题切换（默认浅色 + 双向切换 + 持久化 + 对比度）通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
