/**
 * F3 Web 直开 e2e：拖入 .mcap → wasm 转换（懒加载模块）→ 虚拟目录 → 完整工作台回放。
 * 通过 window.__xvOpenConvertedFile 钩子走与拖放完全相同的路径。
 * 断言：工作台打开、通道 /cmd 出现、Plot 绑定出曲线（数值来自 CDR 解码的转换包）。
 */
import { chromium } from "playwright";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

try {
  await page.goto((process.env.XV_BASE ?? "http://localhost:5183") + "/?theme=dark", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(800);

  // 启动页（无 ?pkg）——通过转换钩子打开 .mcap
  const opened = await page.evaluate(async () => {
    const bytes = new Uint8Array(await (await fetch("/convert-fixture.mcap")).arrayBuffer());
    const hook = window.__xvOpenConvertedFile;
    if (!hook) return { hooked: false };
    await hook("fixture.mcap", bytes);
    return { hooked: true };
  });
  check("转换钩子就位", opened.hooked);

  // 工作台打开：通道 /cmd 出现
  await page.waitForFunction(() => document.body.innerText.includes("/cmd"), { timeout: 60_000 });
  check("转换包打开且通道 /cmd 出现", true);

  // 加 Plot → 绑定 /cmd → 路径 v（数值路径来自转换期预计算）。
  // 认菜单开出来的那一个（按面板 id 找新出现的）：布局里本来就可能有别的 Plot，落点规则不保证它在 DOM 里排最前
  const plotsBefore = await page.evaluate(() => Array.from(document.querySelectorAll('[data-panel-type="plot"]')).map((el) => `[data-panel-id="${el.getAttribute("data-panel-id")}"]`));
  const PLOT = `[data-panel-type="plot"]${plotsBefore.map((sel) => `:not(${sel})`).join("")}`;
  await page.locator('[data-window-switch="panels"]').click();
  await page.waitForTimeout(200);
  await page.locator('[data-rail-type="plot"]').click();
  await page.locator(PLOT+" select.xv-plot-field--chan").waitFor({state:"attached",timeout:6000});
  const addedPlots = await page.evaluate((sel) => document.querySelectorAll(sel).length, PLOT);
  check("菜单开出了一个新 Plot", addedPlots === 1, `${addedPlots} 个`);
  await page.evaluate((root) => {
    const tile = document.querySelector(root)?.closest(".mosaic-tile");
    const sel = tile.querySelector("select.xv-plot-field--chan");
    const opt = Array.from(sel.options).find((o) => o.textContent?.includes("/cmd"));
    sel.value = opt.value;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  }, PLOT);
  await page.waitForTimeout(1200);
  await page.evaluate((root) => {
    const tile = document.querySelector(root)?.closest(".mosaic-tile");
    const inp = tile.querySelector("input.xv-plot-field--path");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(inp, "v");
    inp.dispatchEvent(new Event("input", { bubbles: true }));
  }, PLOT);
  await page.waitForTimeout(400);
  await page.evaluate((root) => {
    const tile = document.querySelector(root)?.closest(".mosaic-tile");
    Array.from(tile.querySelectorAll("button")).find((b) => b.textContent?.includes("曲线") || b.textContent?.includes("添加"))?.click();
  }, PLOT);
  await page.waitForTimeout(1500);

  // 曲线非空像素（50 点 v=0..24.5，需要 seek 后渲染——点播放）
  await page.evaluate(() => document.querySelector('button[aria-label="播放"]')?.click());
  await page.waitForTimeout(1500);
  await page.evaluate(() => document.querySelector('button[aria-label="暂停"]')?.click());
  const px = await page.evaluate((root) => {
    const tile = document.querySelector(root)?.closest(".mosaic-tile");
    const c = tile?.querySelector("canvas");
    if (!c || !c.width) return 0;
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] > 0 && !(d[i] === d[i + 1] && d[i + 1] === d[i + 2])) n++;
    }
    return n;
  }, PLOT);
  check("Plot 绑定转换包出曲线（CDR 数值解码生效）", px > 20, `px=${px}`);

  check("无 JS 错误", errors.length === 0, errors.slice(0, 2).join(" | "));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL F3 Web 直开：${failed} 项未通过` : `OK F3 Web 直开全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
