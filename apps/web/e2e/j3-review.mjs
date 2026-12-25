/**
 * J3 复盘闭环 e2e：
 *  - 深链到时间点：?t=<秒> 打开即定位（时间标签 ≈ 该秒）；
 *  - 点标注 + 区间事件：打点、区间起/止两段式，列表显示「区间」徽标与 a~b；
 *  - sidecar 随包走：包目录旁 annotations.json 自动读入（HTTP 目录包）；
 *  - 导出 JSON（可分享 sidecar）与报告链接（绝对深链 + 每标注 &t=）。
 */
import { chromium } from "playwright";
import fs from "node:fs";

const browser = await chromium.launch({ args: ["--enable-unsafe-webgpu"] });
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
    if (t.includes("VideoFrame was garbage collected")) return;
    errors.push("C: " + t.slice(0, 140));
  });
};

/** 打开 标注 单例窗 */
const openAnnotations = async (page) => {
  await page.locator('[data-window-switch="panels"]').click();
  await page.waitForTimeout(200);
  await page.locator('[data-panel-tool="annotations"]').click();
  await page.waitForTimeout(600);
};

const annotTile = (page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent === "标注",
    ),
  ) !== null;

try {
  // ---- 1. 深链 ?t= 打开即定位 ----
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  watch(page);
  await page.goto("http://localhost:5183/?pkg=/samples/drive&t=5.5&theme=dark", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  await page.waitForTimeout(1500);
  const timeLabel = await page.evaluate(() => {
    // 时间轴当前时间标签（data 属性 or 文本 5.50s / 5.500s）
    const el = document.querySelector("[data-time-label]") ?? null;
    return el?.textContent ?? "";
  });
  const timeOk = await page.evaluate(() => {
    const texts = [];
    document.querySelectorAll(".xv-timeline, [class*=time]").forEach((e) => texts.push(e.textContent ?? ""));
    return texts.join(" ");
  });
  check(
    "深链 ?t=5.5 打开即定位",
    /(^|\s)5\.[45]\d?s(\s|$)/.test(timeLabel) || /(^|\s)5\.[45]\d?s(\s|$)/.test(timeOk),
    `label=${JSON.stringify(timeLabel)} any=${JSON.stringify(timeOk.slice(0, 80))}`,
  );

  // ---- 2. 打点 + 区间事件 ----
  await openAnnotations(page);
  const hasPanel = await annotTile(page);
  check("标注窗打开", hasPanel);
  await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent === "标注",
    );
    const input = tile.querySelector("input.xv-input");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(input, "J3 深链验证点");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent === "标注",
    );
    Array.from(tile.querySelectorAll("button")).find((b) => b.dataset.annot === "point")?.click();
  });
  await page.waitForTimeout(300);
  // 区间：起 → 播 1 秒 → 止
  await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent === "标注",
    );
    Array.from(tile.querySelectorAll("button")).find((b) => b.dataset.annot === "range")?.click();
  });
  await page.evaluate(() => document.querySelector('button[aria-label="播放"]')?.click());
  await page.waitForTimeout(1300);
  await page.evaluate(() => document.querySelector('button[aria-label="暂停"]')?.click());
  await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent === "标注",
    );
    Array.from(tile.querySelectorAll("button")).find((b) => b.dataset.annot === "range")?.click();
  });
  await page.waitForTimeout(500);
  const listState = await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent === "标注",
    );
    const text = tile.textContent;
    // 备注渲染在 input value 里，textContent 看不见
    const notes = Array.from(tile.querySelectorAll("input.xv-input")).map((i) => i.value);
    return {
      point: notes.includes("J3 深链验证点"),
      intervalBadge: text.includes("区间"),
      rangeLabel: /\d+\.\d+s~\d+\.\d+s/.test(text),
    };
  });
  check("点标注入列", listState.point);
  check("区间事件入列（徽标 + a~b）", listState.intervalBadge && listState.rangeLabel, JSON.stringify(listState));

  // ---- 3. 导出 JSON（sidecar 可分享） ----
  const dlP = page.waitForEvent("download", { timeout: 20_000 });
  await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent === "标注",
    );
    Array.from(tile.querySelectorAll("button")).find((b) => b.dataset.annot === "export")?.click();
  });
  const dl = await dlP;
  const exported = JSON.parse(fs.readFileSync(await dl.path(), "utf8"));
  check(
    "导出 sidecar JSON：2 条且含区间字段",
    exported.length === 2 && exported.some((a) => typeof a.t1Ns === "number" && a.t1Ns > a.timeNs) && exported.some((a) => a.note === "J3 深链验证点"),
    JSON.stringify(exported.map((a) => ({ note: a.note, t1: a.t1Ns }))),
  );

  // ---- 5. 报告链接（绝对深链 + 每标注 &t=） ----
  const dlP2 = page.waitForEvent("download", { timeout: 20_000 });
  await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent === "标注",
    );
    Array.from(tile.querySelectorAll("button")).find((b) => b.textContent === "导出审查报告")?.click();
  });
  const dl2 = await dlP2;
  const html = fs.readFileSync(await dl2.path(), "utf8");
  // 深链指向当前包（encodeURIComponent("/samples/drive") = %2Fsamples%2Fdrive）
  check(
    "报告复现链接为应用深链（origin + ?pkg=）",
    html.includes('href="http://localhost:5183/?pkg=%2Fsamples%2Fdrive"') || html.includes("http://localhost:5183/?pkg=%2Fsamples%2Fdrive&"),
    html.slice(html.indexOf("复现布局"), html.indexOf("复现布局") + 200).replace(/\n/g, " ").slice(0, 160),
  );
  check("报告每标注带 &t= 深链", /href="http:\/\/localhost:5183\/\?pkg=%2Fsamples%2Fdrive(&amp;layout=[^"]+)?&amp;t=\d+\.\d{3}"/.test(html));
  await page.close();

  // ---- 4. sidecar 随包走：包目录旁 annotations.json 自动读入 ----
  const sidecarPath = "public/ros-samples/markers-ros2/annotations.json";
  fs.writeFileSync(
    sidecarPath,
    JSON.stringify([{ id: "sc-1", timeNs: 1700000000000000000, note: "sidecar 随包标注", createdAt: 1 }]),
  );
  try {
    const page2 = await browser.newPage({ viewport: { width: 1600, height: 950 } });
    watch(page2);
    await page2.goto("http://localhost:5183/?pkg=/ros-samples/markers-ros2&theme=dark", { waitUntil: "domcontentloaded" });
    await page2.waitForFunction(() => document.body.innerText.includes("轨道"), { timeout: 120_000 });
    await page2.waitForTimeout(1500);
    await openAnnotations(page2);
    const sidecarLoaded = await page2.evaluate(() => {
      const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
        t.querySelector(".mosaic-window-title")?.textContent === "标注",
      );
      const notes = Array.from(tile?.querySelectorAll("input.xv-input") ?? []).map((i) => i.value);
      return notes.includes("sidecar 随包标注");
    });
    check("sidecar（包旁 annotations.json）自动读入", sidecarLoaded);
    await page2.close();
  } finally {
    fs.rmSync(sidecarPath, { force: true });
  }

  check("无 JS 错误", errors.length === 0, errors.slice(0, 2).join(" | "));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL J3 复盘闭环：${failed} 项未通过` : `OK J3 复盘闭环全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
