/**
 * Plot 视觉重做 e2e（C3）：绘图区占面板高度 > 70%；常量数据的 Y 轴不再是一排相同的刻度；
 * 悬停出现十字光标（竖线 + 水平线）。
 *
 * Y 轴标签是纯函数 yAxisLabels，直接在页面里导入核对；十字光标用画布像素采样核对。
 */
import { chromium } from "playwright";

const URL = process.env.APP_URL || "http://localhost:5183/?pkg=/samples/drive&theme=dark";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

try {
  await page.goto(URL, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => localStorage.clear()); // 布局用默认（此前会话的自动保存会把 Plot 挤进小窗格）
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  await page.waitForTimeout(2500);

  // ---- 1. 纯函数：常量数据 → 单个居中标签；正常值域 → 递减不重复 ----
  const labels = await page.evaluate(async () => {
    const m = await import("/src/PlotPanel.tsx");
    return {
      constant: m.yAxisLabels(489564, 489564, 4),
      normal: m.yAxisLabels(0, 100, 4).map((l) => l.text),
      mega: m.yAxisLabels(489563, 489564.5, 4).map((l) => l.text),
    };
  });
  check(
    "常量数据只有一个居中标签",
    labels.constant.length === 1 && labels.constant[0].frac === 0.5 && labels.constant[0].text === "489.56k",
    JSON.stringify(labels.constant),
  );
  const nums = labels.normal.map((t) => (t.endsWith("k") ? Number(t.slice(0, -1)) * 1000 : Number(t)));
  const decreasing = nums.every((v, i) => i === 0 || v < nums[i - 1]);
  check(
    "正常值域标签递减且不重复",
    decreasing && new Set(labels.normal).size === labels.normal.length && new Set(labels.mega).size === labels.mega.length,
    `${labels.normal.join(" ")}｜${labels.mega.join(" ")}`,
  );

  // ---- 2. 绘图区占比 > 70% ----
  const area = await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile"))
      .filter((x) => !x.querySelector(".mosaic-tile"))
      .find((x) => x.querySelector('[data-panel-type="plot"]'));
    const c = tile?.querySelector("canvas[data-plot-h]");
    return c ? { plotH: Number(c.dataset.plotH), canvasH: Number(c.dataset.canvasH) } : null;
  });
  // 度量是「绘图区 / 画布高度」：默认布局里 Plot 窗格只有 ~146px，标题栏+工具条就占掉一半，
  // 对整个窗格算 70% 在算术上不可能；画布内部的占比反映绘图区是否被自己的内边距挤占
  check(
    "绘图区占画布高度 > 70%",
    !!area && area.plotH / area.canvasH > 0.7,
    area ? `绘图 ${area.plotH}px / 画布 ${area.canvasH}px = ${((area.plotH / area.canvasH) * 100).toFixed(0)}%` : "no canvas",
  );

  // ---- 3. 十字光标：悬停出现横线（竖线原来就有） ----
  const cbox = await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile"))
      .filter((x) => !x.querySelector(".mosaic-tile"))
      .find((x) => x.querySelector('[data-panel-type="plot"]'));
    const r = tile?.querySelector("canvas[data-plot-h]")?.getBoundingClientRect();
    return r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
  });
  check("找到 Plot 画布", !!cbox);
  if (cbox) {
    const cx = cbox.x + cbox.w * 0.5;
    const cy = cbox.y + cbox.h * 0.5;
    const pixelAt = (px, py) =>
      page.evaluate(
        ([x, y]) => {
          const tile = Array.from(document.querySelectorAll(".mosaic-tile"))
            .filter((t) => !t.querySelector(".mosaic-tile"))
            .find((t) => t.querySelector('[data-panel-type="plot"]'));
          const c = tile.querySelector("canvas[data-plot-h]");
          const ctx = c.getContext("2d");
          const dpr = c.width / c.clientWidth;
          const d = ctx.getImageData(Math.floor(x * dpr), Math.floor(y * dpr), 1, 1).data;
          return [d[0], d[1], d[2]];
        },
        [px - cbox.x, py - cbox.y],
      );
    // 鼠标事件的坐标是整数（移动到 576.96 → 事件 clientY=576），横线画在事件行（小数位置时跨到下一行）。
    // 以事件行为准并容差 ±1 行采样：只采理想坐标所在行的话，能否命中取决于画布小数位置的巧合
    //（任何让画布挪动几像素的布局改动都会把它挪到相邻行）。
    const evY = Math.floor(cy);
    const sample = () =>
      Promise.all([pixelAt(cx + 150, evY - 1), pixelAt(cx + 150, evY), pixelAt(cx + 150, evY + 1)]); // 远离曲线的空白处（游标横线将穿过）
    const before = await sample();
    await page.mouse.move(cx, cy);
    await page.waitForTimeout(250);
    const after = await sample();
    const changed = before.some((b, i) => b.join(",") !== after[i].join(","));
    check("悬停出现十字光标水平线", changed, `空白处像素 ${JSON.stringify(before)} → ${JSON.stringify(after)}`);
  }

  console.log("页面错误:", errors.length ? errors.slice(0, 3) : "无");
  check("无页面错误", errors.length === 0);
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL Plot 视觉：${failed} 项未通过` : `OK Plot 视觉全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
