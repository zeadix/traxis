/**
 * Plot 跟随播放头 + 多面板游标同步 e2e。
 *
 * 像素判定不猜绝对阈值，而是**对比触发前后新增的整列**（画布本来就有曲线
 * 与坐标文字，绝对值判定在小画布上会误判）。
 *
 * 两个 Plot 面板用 localStorage 布局注入成并排（菜单新增的面板只有 65/35
 * 的窄条，画布太矮，像素判定不可靠）。
 */
import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(1800);

// 注入布局：两个 Plot 面板 50/50 并排
await page.evaluate(() => {
  const key = "xv-layout:/samples/drive";
  const raw = localStorage.getItem(key);
  if (!raw) return;
  const l = JSON.parse(raw);
  const plotId = Object.keys(l.inner.windows).find((k) => l.inner.windows[k].type === "plot");
  if (!plotId) return;
  const second = "plot-sync-b";
  l.inner.windows[second] = { id: second, type: "plot", bindId: null, title: "Plot B" };
  // 原树里的 plot-2 必须摘掉，否则 mosaic 报 Duplicate IDs
  const strip = (n) => {
    if (typeof n === "string") return n === plotId ? null : n;
    if (n.type === "tabs") {
      const tabs = n.tabs.filter((t) => t !== plotId);
      return tabs.length === 0 ? null : tabs.length === 1 ? tabs[0] : { ...n, tabs, activeTabIndex: 0 };
    }
    const children = n.children.map(strip).filter(Boolean);
    return children.length === 0 ? null : children.length === 1 ? children[0] : { ...n, children };
  };
  const rest = strip(l.inner.tree);
  // 上方 60%：两个 Plot 并排；下方 40%：其余面板
  l.inner.tree = {
    type: "split",
    direction: "column",
    splitPercentages: [60, 40],
    children: [
      { type: "split", direction: "row", children: [plotId, second], splitPercentages: [50, 50] },
      rest ?? second,
    ],
  };
  localStorage.setItem(key, JSON.stringify(l));
});
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(2000);

/** 返回满足颜色谓词、竖向覆盖 ≥ minFrac 的列（CSS px，相邻列合并） */
const colsOf = (idx, pred, minFrac = 0.2) =>
  page.evaluate(
    ([i, p, f]) => {
      const PREDS = {
        bright: (r, g, b) => r > 200 && g > 200 && b > 200, // 播放头 rgba(230,233,239,.85)
        blueish: (r, g, b, a) => a > 30 && b > 180 && b - r > 50, // 联动线 rgba(79,156,249,.4)
      };
      const canvas = document.querySelectorAll('canvas[data-plot="1"]')[i];
      if (!canvas) return [];
      const dpr = window.devicePixelRatio || 1;
      const d = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
      const hits = [];
      for (let x = 0; x < canvas.width; x++) {
        let hit = 0;
        for (let y = 0; y < canvas.height; y++) {
          const o = (y * canvas.width + x) * 4;
          if (PREDS[p](d[o], d[o + 1], d[o + 2], d[o + 3])) hit++;
        }
        if (hit / canvas.height >= f) hits.push(x / dpr);
      }
      const lines = [];
      for (const x of hits) {
        if (lines.length && x - lines[lines.length - 1] <= 2) lines[lines.length - 1] = x;
        else lines.push(x);
      }
      return lines;
    },
    [idx, pred, minFrac],
  );

const added = (a, b) => a.filter((x) => !b.some((y) => Math.abs(x - y) <= 3));

const plotCount = await page.evaluate(() => document.querySelectorAll('canvas[data-plot="1"]').length);
const sizes = await page.evaluate(() =>
  Array.from(document.querySelectorAll('canvas[data-plot="1"]')).map((c) => {
    const r = c.getBoundingClientRect();
    return { width: Math.round(r.width), height: Math.round(r.height) };
  }),
);
console.log("Plot 面板:", plotCount, JSON.stringify(sizes));

const toggles = await page.evaluate(() => {
  const root = document.querySelector('canvas[data-plot="1"]')?.closest(".xv-plot");
  return {
    follow: !!Array.from(root.querySelectorAll("button")).find((b) => b.textContent?.includes("跟随")),
    sync: !!Array.from(root.querySelectorAll("button")).find((b) => b.textContent?.includes("同步")),
  };
});

// ---- 1) 点击图表 = seek，播放头竖线随之移动 ----
const before1 = await colsOf(0, "bright");
const canvasBox = sizes[0];
await page.evaluate(() => {
  const c = document.querySelector('canvas[data-plot="1"]');
  const r = c.getBoundingClientRect();
  c.dispatchEvent(new MouseEvent("click", { clientX: r.left + r.width * 0.5, clientY: r.top + 10, bubbles: true }));
});
await page.waitForTimeout(700);
const after1 = await colsOf(0, "bright");
const timeLabel = await page.evaluate(() => document.querySelector(".xv-player__time")?.textContent ?? null);
const movedLine = added(after1, before1);
console.log("播放头竖线:", before1.map(Math.round), "→", after1.map(Math.round), " 时间:", timeLabel);

// ---- 2) 悬停面板1 → 面板2 出现联动竖线 ----
const before2 = await colsOf(1, "blueish");
await page.evaluate((f) => {
  const c = document.querySelectorAll('canvas[data-plot="1"]')[0];
  const r = c.getBoundingClientRect();
  const cy = r.top + Math.min(10, r.height / 2);
  c.dispatchEvent(new MouseEvent("mousemove", { clientX: r.left + r.width * f, clientY: cy, bubbles: true }));
}, 0.7);
await page.waitForTimeout(500);
const after2 = await colsOf(1, "blueish");
const remoteAdded = added(after2, before2);
const PADL = 48, PADR = 12;
const expectX = PADL + 0.7 * (sizes[1].width - PADL - PADR);
console.log("面板2联动竖线:", remoteAdded.map(Math.round), "（期望 ≈", Math.round(expectX), "）");

// ---- 3) 关掉面板2的同步 → 联动线消失 ----
await page.evaluate(() => {
  const root = document.querySelectorAll('canvas[data-plot="1"]')[1].closest(".xv-plot");
  Array.from(root.querySelectorAll("button")).find((b) => b.textContent?.includes("同步"))?.click();
});
await page.evaluate((f) => {
  const c = document.querySelectorAll('canvas[data-plot="1"]')[0];
  const r = c.getBoundingClientRect();
  const cy = r.top + Math.min(10, r.height / 2);
  c.dispatchEvent(new MouseEvent("mousemove", { clientX: r.left + r.width * f, clientY: cy, bubbles: true }));
}, 0.7);
await page.waitForTimeout(400);
const remoteAfterOff = added(await colsOf(1, "blueish"), before2);
console.log("关同步后新增列:", remoteAfterOff.map(Math.round));

console.log("JS 错误:", errors.length ? errors.slice(0, 3) : "无");
const ok =
  plotCount === 2 &&
  toggles.follow && toggles.sync &&
  before1.length > 0 &&
  movedLine.some((x) => Math.abs(x - canvasBox.width * 0.5) < 20) &&
  (() => { const m = timeLabel?.match(/([\d.]+)s/); return m && +m[1] > 5 && +m[1] < 14; })() &&
  remoteAdded.some((x) => Math.abs(x - expectX) < 20) &&
  remoteAfterOff.length === 0 &&
  errors.length === 0;
console.log(ok ? "OK Plot 跟随播放头 + 游标同步通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
