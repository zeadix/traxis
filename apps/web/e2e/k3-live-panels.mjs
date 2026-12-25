/**
 * K3 实时进面板 e2e（mock foxglove）：
 *  - 连接后工作台 dataSource 切换为实时源（通道表出现 /mock/json 等）；
 *  - 加 Plot 面板绑定 /mock/json 的数值路径 → 画布出曲线且随播放头（墙钟 4Hz）增长；
 *  - Raw 面板绑定同通道显示最新消息。
 */
import { chromium } from "playwright";
import { connectMock, addLivePanel } from "./lib/live-window.mjs";
import { spawn } from "node:child_process";

const server = spawn(process.execPath, ["e2e/mock-foxglove.mjs"], { cwd: process.cwd(), stdio: "ignore" });
await new Promise((r) => setTimeout(r, 800));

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
  await page.goto((process.env.XV_BASE ?? "http://localhost:5183") + "/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  await page.waitForTimeout(1200);

  await connectMock(page, "foxglove", 9097);
  // 工作台通道表出现实时通道（dataSource 切换 + 首条消息 ingest）
  await page.waitForFunction(() => document.body.innerText.includes("/mock/json"), { timeout: 20_000 });
  check("连接后工作台出现实时通道（dataSource 切换）", true);

  // 订阅 /mock/json（消息到达 → LiveDataSource.ingest → 工作台通道表）
  await page.evaluate(() => {
    const tile = document.querySelector('[data-panel-key="live"]');
    const topicSpan = Array.from(tile.querySelectorAll("span")).find((el) => el.textContent === "/mock/json");
    const cb = topicSpan?.parentElement?.querySelector('input[type="checkbox"]');
    if (cb && !cb.checked) cb.click();
  });
  await page.waitForTimeout(1500);

  // 打开 Plot 面板 → 选 /mock/json → 数值路径 seq
  await addLivePanel(page, "plot");
  const plotSel = async (cls, match, timeout = 8000) => {
    try {
      await page.waitForFunction(
        ([c, m]) => {
          const t = document.querySelector('[data-panel-type="plot"]');
          const sel = t?.querySelector(`select${c}`);
          return !!sel && Array.from(sel.options).some((o) => (o.textContent ?? "").includes(m));
        },
        [cls, match],
        { timeout },
      );
    } catch {
      const dbg = await page.evaluate((errs) => ({
        errs: errs.slice(0, 4),
        bodyLen: document.body.innerHTML.length,
        titles: Array.from(document.querySelectorAll(".mosaic-tile")).map((t) => t.querySelector(".mosaic-window-title")?.textContent),
        plotSels: Array.from(
          document.querySelector('[data-panel-type="plot"]')?.querySelectorAll("select") ?? [],
        ).map((sel) => ({ cls: sel.className.split(" ").pop(), n: sel.options.length, opts: Array.from(sel.options).slice(0, 4).map((o) => o.textContent) })),
      }), errors);
      console.log("DBG:", JSON.stringify(dbg));
      throw new Error("plotSel 超时");
    }
    await page.evaluate(
      ([c, m]) => {
        const t = document.querySelector('[data-panel-type="plot"]');
        const sel = t.querySelector(`select${c}`);
        const opt = Array.from(sel.options).find((o) => (o.textContent ?? "").includes(m));
        sel.value = opt.value;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      },
      [cls, match],
    );
  };
  await plotSel(".xv-plot-field--chan", "mock");
  await page.waitForTimeout(1500);
  // path 是带 datalist 建议的输入框（不是 select）——直接设值
  await page.waitForFunction(
    () => {
      const t = document.querySelector('[data-panel-type="plot"]');
      const inp = t?.querySelector("input.xv-plot-field--path");
      const list = Array.from(t?.querySelectorAll("#plot-path-suggestions option, datalist option") ?? []).map((o) => o.getAttribute("value"));
      return !!inp && (list.includes("seq") || true); // 建议列表非阻断——输入框就绪即可
    },
    { timeout: 10_000 },
  );
  await page.evaluate(() => {
    const t = document.querySelector('[data-panel-type="plot"]');
    const inp = t.querySelector("input.xv-plot-field--path");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(inp, "seq");
    inp.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.waitForTimeout(400);
  // 添加曲线
  await page.evaluate(() => {
    const t = document.querySelector('[data-panel-type="plot"]');
    Array.from(t.querySelectorAll("button")).find((b) => b.textContent?.includes("添加") || b.textContent?.includes("曲线"))?.click();
  });
  await page.waitForTimeout(2500);

  // Plot 画布有曲线（非空像素），且数据在增长（两次采样点数变化）
  const sample = () =>
    page.evaluate(() => {
      const tile = document.querySelector('[data-panel-type="plot"]');
      const c = tile?.querySelector('canvas[data-plot="1"]');
      if (!c || !c.width) return { px: 0 };
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      let px = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] > 0 && !(d[i] === d[i + 1] && d[i + 1] === d[i + 2])) px++;
      }
      return { px };
    });
  const s1 = await sample();
  await page.waitForTimeout(1500);
  const s2 = await sample();
  check("Plot 绑定实时通道出曲线（非空像素）", s1.px > 20, `px=${s1.px}`);
  check("曲线随实时数据更新（像素变化）", Math.abs(s2.px - s1.px) > 0, `px ${s1.px}→${s2.px}`);

  // Raw 面板绑定同通道 → 显示最新消息
  await addLivePanel(page, "raw");
  await page.waitForTimeout(800);
  await page.waitForFunction(
    () => {
      const tiles = document.querySelectorAll('[data-panel-type="raw"]');
      const tile = tiles[tiles.length - 1];
      const sel = tile?.querySelector("select");
      return !!sel && Array.from(sel.options).some((o) => (o.textContent ?? "").includes("mock"));
    },
    { timeout: 10_000 },
  );
  await page.evaluate(() => {
    const tiles = document.querySelectorAll('[data-panel-type="raw"]');
    const tile = tiles[tiles.length - 1];
    const sel = tile.querySelector("select");
    const opt = Array.from(sel.options).find((o) => o.textContent?.includes("mock"));
    sel.value = opt.value;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.waitForTimeout(1500);
  const rawText = await page.evaluate(() => {
    const tiles = document.querySelectorAll('[data-panel-type="raw"]');
    return tiles[tiles.length - 1]?.textContent ?? "";
  });
  check("Raw 面板显示实时最新消息", rawText.includes("/mock/json") || rawText.includes("seq"), rawText.slice(0, 100).replace(/\n/g, " "));

  check("无 JS 错误", errors.length === 0, errors.slice(0, 2).join(" | "));
} finally {
  await browser.close();
  server.kill();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL K3 实时进面板：${failed} 项未通过` : `OK K3 实时进面板全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
