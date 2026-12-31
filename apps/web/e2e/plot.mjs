/** Plot 面板端到端：随包布局播种 3 条曲线 + 添加/移除 + 双色像素渲染验证 + 路径预填。 */
import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
await page.goto((process.env.XV_BASE ?? "http://localhost:5183") + "/?pkg=/samples/drive&theme=dark&lang=zh", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), null, { timeout: 120000 });
const plot = page.locator('.xv-plot').filter({ has: page.locator('canvas[data-plot="1"]') });
const stats = plot.locator("[data-plot-count]").first();
await stats.waitFor();
// The wheel shares the original plot row. Its compact legend shows the cursor
// value, so expand the actual panel to check the complete translated statistics.
const count = await stats.getAttribute("data-plot-count");
const tile = page.locator(".mosaic-window").filter({ has: plot }).last();
await tile.getByRole("button", { name: "最大化面板", exact: true }).click();
await stats.filter({ hasText: "样本数 "+count }).waitFor();

// 图例行数：每条曲线一行色块 + 一个 title="移除" 的删除按钮（窄面板收起文字后 title 仍在）
// 1) 随包布局播种：plot.json 给 Plot 播了 3 条曲线（speed_kph / steering_deg / power_kw），图例 3 行，含 count 统计
const seeded = await page.evaluate(() => {
  const root = document.querySelector('canvas[data-plot="1"]').closest(".xv-plot");
  const stats = root.querySelector("[data-plot-count]")?.textContent;
  return { removeBtns: root.querySelectorAll('button[title="移除"]').length, stats: stats ?? null };
});
console.log("播种曲线:", JSON.stringify(seeded));

// 2) 添加第四条曲线（选一个未绑定的通道），断言图例 4 行
const addBtn = await page.evaluate(() => {
  const root = document.querySelector('canvas[data-plot="1"]').closest(".xv-plot");
  const sel = root.querySelector("select");
  const opts = Array.from(sel.options).filter((o) => o.value !== "");
  // 选一个非首通道（播种用的前几条曲线绑定的是别的通道）
  const opt = opts[opts.length > 1 ? 1 : 0];
  sel.value = opt.value;
  sel.dispatchEvent(new Event("change", { bubbles: true }));
  return opts.length;
});
await page.evaluate(() => {
  const root = document.querySelector('canvas[data-plot="1"]').closest(".xv-plot");
  const btn = Array.from(root.querySelectorAll("button")).find((b) => b.textContent?.includes("添加曲线"));
  btn.click();
});
await page.waitForTimeout(1500);
const legend2 = await page.evaluate(() => {
  const root = document.querySelector('canvas[data-plot="1"]').closest(".xv-plot");
  return root.querySelectorAll('button[title="移除"]').length;
});
console.log("添加后图例行数:", legend2, "(可选通道:", addBtn + ")");

// 3) 双色像素验证：蓝（曲线1）+ 橙（曲线2）
const pixels = await page.evaluate(() => {
  const plot = document.querySelector('canvas[data-plot="1"]');
  const ctx = plot.getContext("2d");
  const d = ctx.getImageData(0, 0, plot.width, plot.height).data;
  let blue = 0;
  let orange = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 2] > 180 && d[i] < 150) blue++; // #4f9cf9 蓝系
    if (d[i] > 200 && d[i + 1] > 120 && d[i + 1] < 200 && d[i + 2] < 140) orange++; // #f9a04f 橙系
  }
  return { blue, orange };
});
console.log("像素采样:", JSON.stringify(pixels));

// 4) 移除第四条：图例回到 3 行
await page.evaluate(() => {
  const root = document.querySelector('canvas[data-plot="1"]').closest(".xv-plot");
  root.querySelectorAll('button[title="移除"]')[3].click();
});
await page.waitForTimeout(400);
const legend3 = await page.evaluate(() => {
  const root = document.querySelector('canvas[data-plot="1"]').closest(".xv-plot");
  return root.querySelectorAll('button[title="移除"]').length;
});
console.log("移除后图例行数:", legend3);

// 5) 转换期预计算：manifest channels[].paths → wasm 透出 → Plot 路径 datalist 预填
const precompute = await page.evaluate(async () => {
  const root = document.querySelector('canvas[data-plot="1"]').closest(".xv-plot");
  const sel = root.querySelector("select");
  const opt = Array.from(sel.options).find((o) => o.textContent?.includes("vehicle/state"));
  sel.value = opt.value;
  sel.dispatchEvent(new Event("change", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 300));
  const datalist = root.querySelector("input.xv-plot-field--path").list;
  return { options: datalist ? datalist.options.length : 0 };
});
const wasmPaths = await page.evaluate(async () => {
  const { loadXvModule } = await import("/src/wasm.ts");
  const { openXvpDirPackage } = await import("/src/loader.ts");
  const g = await loadXvModule();
  const lp = await openXvpDirPackage("/samples/drive", g.XvpPackage);
  const ch = JSON.parse(lp.pkg.channels_json());
  const withPaths = ch.filter((c) => Array.isArray(c.paths) && c.paths.length > 0);
  return { count: withPaths.length, sample: withPaths[0]?.paths?.slice(0, 3) ?? [] };
});
console.log("datalist 预填:", JSON.stringify(precompute), "wasm paths:", JSON.stringify(wasmPaths));

// Switching the UI language must refresh an existing legend and leave the series intact.
const language = page.locator(".xv-appbar .xv-language-select");
await language.selectOption("en");
await stats.filter({ hasText: "Count "+count }).waitFor();
const english = await stats.innerText();
await language.selectOption("zh");
await stats.filter({ hasText: "样本数 "+count }).waitFor();
const translated = /Count \d+ · Min .* · Max .* · Mean/.test(english) &&
  (await stats.innerText()).includes("样本数 "+count) && english.includes("Count "+count);
console.log("中英文统计切换:", translated);

await page.screenshot({ path: "e2e/shot-plot.png" });
if (errors.length) console.log("页面错误:", errors.slice(0, 3));
const ok =
  translated && seeded.removeBtns === 3 && /样本数 \d+ · 最小值 .* · 最大值 .* · 均值/.test(seeded.stats) &&
  legend2 === 4 && pixels.blue > 0 && pixels.orange > 0 &&
  legend3 === 3 && errors.length === 0 &&
  wasmPaths.count > 0 && precompute.options > 0;
console.log(ok ? "OK Plot 面板端到端通过（多曲线 + 路径预填）" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
