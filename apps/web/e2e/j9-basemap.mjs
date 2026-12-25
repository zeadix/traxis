/**
 * J9 地图底图 e2e：轨迹面板瓦片底图。
 *  - 本地瓦片服务器（SVG 纯绿 256×256）替代外网瓦片源；
 *  - 开启底图 → 画布出现瓦片像素（绿色占比）；
 *  - 关闭 → 底图消失（回到栅格背景）；
 *  - 设置随布局持久化：刷新后底图仍开启。
 */
import { chromium } from "playwright";
import http from "node:http";

const TILE_PORT = 9321;
// 纯绿瓦片（像素断言用 0,128,0），带 CORS 头（canvas 跨源绘制需要）
const tileSvg = (z, x, y) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="rgb(0,128,0)"/><text x="8" y="20" fill="white" font-size="16">${z}/${x}/${y}</text></svg>`;
const tileServer = http.createServer((req, res) => {
  const m = (req.url ?? "").match(/^\/(\d+)\/(\d+)\/(\d+)/);
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (!m) {
    res.writeHead(404).end();
    return;
  }
  res.setHeader("Content-Type", "image/svg+xml");
  res.end(tileSvg(Number(m[1]), Number(m[2]), Number(m[3])));
});
await new Promise((ok) => tileServer.listen(TILE_PORT, ok));

const browser = await chromium.launch();
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};
const errors = [];
const watch = (page) => {
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const t = m.text();
    if (t.includes("element.ref") || t.includes('unique "key" prop')) return;
    errors.push("C: " + t.slice(0, 140));
  });
};

/** 绿色像素占比（轨迹面板画布） */
const greenRatio = (page) =>
  page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent?.includes("轨迹图"),
    );
    const c = tile?.querySelector("canvas");
    if (!c || !c.width) return -1;
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let green = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] < 60 && d[i + 1] > 100 && d[i + 1] < 160 && d[i + 2] < 60) green++;
    }
    return green / (d.length / 4);
  });

try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  watch(page);
  await page.goto("http://localhost:5183/?pkg=/ros-samples/markers-ros2&theme=dark", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("轨道"), { timeout: 120_000 });
  await page.waitForTimeout(1500);

  // 打开轨迹图面板（功能面板窗口）
  await page.locator('[data-window-switch="panels"]').click();
  await page.waitForTimeout(200);
  await page.locator('[data-rail-type="trajectory"]').click();
  await page.waitForTimeout(1000);

  const before = await greenRatio(page);
  check("关闭态：无瓦片像素", before >= 0 && before < 0.02, `green=${(before * 100).toFixed(1)}%`);

  // 开底图 + 指向本地瓦片服务器（不透明度拉满便于断言）
  await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent?.includes("轨迹图"),
    );
    Array.from(tile.querySelectorAll("button")).find((b) => b.dataset.trajectoryBasemap === "toggle")?.click();
  });
  await page.waitForTimeout(400);
  await page.evaluate((port) => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent?.includes("轨迹图"),
    );
    const set = (name, value) => {
      const input = tile.querySelector(`input[data-trajectory-basemap="${name}"]`);
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    set("template", `http://localhost:${port}/{z}/{x}/{y}.svg`);
    set("opacity", "1");
  }, TILE_PORT);
  await page.waitForTimeout(2500);

  const on = await greenRatio(page);
  check("开启后：画布出现瓦片（绿色占比 > 30%）", on > 0.3, `green=${(on * 100).toFixed(1)}%`);

  // 持久化：刷新后仍开启（设置随布局存 localStorage）
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("轨道"), { timeout: 120_000 });
  await page.waitForTimeout(1500);
  const persisted = await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent?.includes("轨迹图"),
    );
    const btn = Array.from(tile?.querySelectorAll("button") ?? []).find((b) => b.dataset.trajectoryBasemap === "toggle");
    return btn?.textContent?.includes("底图开") ?? false;
  });
  check("刷新后底图仍开启（设置持久化）", persisted);
  await page.waitForTimeout(2000);
  const afterReload = await greenRatio(page);
  check("刷新后瓦片仍绘制", afterReload > 0.3, `green=${(afterReload * 100).toFixed(1)}%`);

  // 关闭 → 回到栅格背景
  await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent?.includes("轨迹图"),
    );
    Array.from(tile.querySelectorAll("button")).find((b) => b.dataset.trajectoryBasemap === "toggle")?.click();
  });
  await page.waitForTimeout(800);
  const off = await greenRatio(page);
  check("关闭后瓦片消失", off < 0.02, `green=${(off * 100).toFixed(1)}%`);

  check("无 JS 错误", errors.length === 0, errors.slice(0, 2).join(" | "));
  await page.close();
} finally {
  await browser.close();
  tileServer.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL J9 地图底图：${failed} 项未通过` : `OK J9 地图底图全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
