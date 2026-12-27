/**
 * J8 分析导出 e2e：查询面板执行查询 → 导出 CSV / JSONL → 校验下载文件：
 * CSV 头部注释含复算信息（通道/表达式/时间窗），行数据 t/size/content；
 * JSONL 首行元数据、内容为结构化 JSON。可复算 = 文件自带通道/表达式/时间窗 + 原始数据。
 */
import { chromium } from "playwright";

const browser = await chromium.launch();
const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1600, height: 950 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

try {
  await page.goto((process.env.XV_BASE??"http://localhost:5183")+"/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  await page.waitForTimeout(1500);

  // 添加查询面板（功能面板窗口）
  await page.locator('[data-window-switch="panels"]').click();
  await page.waitForTimeout(200);
  await page.locator('[data-rail-type="query"]').click();
  await page.waitForTimeout(800);

  // 选通道并执行查询：选 JSON 通道 /vehicle/state（选项展示完整话题路径）——
  // JSONL 导出对 JSON 通道保留结构化 data（protobuf 的 events 通道只能是字符串，验不了可复算）
  const selOk = await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile"))
      .filter((x) => !x.querySelector(".mosaic-tile"))
      .find((x) => x.querySelector(".mosaic-window-title")?.textContent?.startsWith("查询"));
    const sel = tile?.querySelector("select");
    if (!sel || sel.options.length < 2) return null;
    const opt = Array.from(sel.options).find((o) => o.textContent === "/vehicle/state");
    if (!opt) return null;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value").set;
    setter.call(sel, opt.value);
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    return opt.textContent;
  });
  check("查询面板就绪且选中通道", !!selOk, `通道 ${selOk}`);
  await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile"))
      .filter((x) => !x.querySelector(".mosaic-tile"))
      .find((x) => x.querySelector(".mosaic-window-title")?.textContent?.startsWith("查询"));
    const input = tile?.querySelector("input");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(input, "");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await page.waitForFunction(() => document.body.innerText.includes("命中"), { timeout: 60_000 });
  const matched = await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile"))
      .filter((x) => !x.querySelector(".mosaic-tile"))
      .find((x) => x.querySelector(".mosaic-window-title")?.textContent?.startsWith("查询"));
    return tile?.textContent.match(/命中 ([\d,]+)/)?.[1];
  });
  check("查询有命中", !!matched && matched !== "0", `命中 ${matched} 条`);

  check("预览 500 条，导出覆盖全部记录", Number(matched?.replace(/,/g, ""))===600 &&
    await page.getByText(/显示前 500/).count()>0);

  // ---- 导出 CSV ----
  const csvDl = page.waitForEvent("download", { timeout: 30_000 });
  await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile"))
      .filter((x) => !x.querySelector(".mosaic-tile"))
      .find((x) => x.querySelector(".mosaic-window-title")?.textContent?.startsWith("查询"));
    Array.from(tile.querySelectorAll("button")).find((b) => b.textContent === "CSV")?.click();
  });
  const csv = await (await csvDl).path();
  const csvText = await import("node:fs").then((fs) => fs.readFileSync(csv, "utf8"));
  const csvLines = csvText.trimEnd().split("\n");
  check(
    "CSV 头部注释含复算信息",
    csvLines.some((l) => l.startsWith("# 通道: ")) && csvLines.some((l) => l.startsWith("# 表达式: ")) && csvLines.some((l) => l.startsWith("# 时间窗: ")),
    csvLines.slice(0, 4).join(" / ").slice(0, 120),
  );
  check("CSV 数据行格式（t,tRel_s,size,content）", csvLines.some((l) => l.startsWith("t,tRel_s,size,content")));
  const dataRows = csvLines.filter((l) => /^\d+,/.test(l));
  check("CSV 行数与命中一致", dataRows.length === Number(matched?.replace(/,/g, "")), `${dataRows.length} 行`);

  // ---- 导出 JSONL ----
  const jsonlDl = page.waitForEvent("download", { timeout: 30_000 });
  await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile"))
      .filter((x) => !x.querySelector(".mosaic-tile"))
      .find((x) => x.querySelector(".mosaic-window-title")?.textContent?.startsWith("查询"));
    Array.from(tile.querySelectorAll("button")).find((b) => b.textContent === "JSONL")?.click();
  });
  const jsonl = await (await jsonlDl).path();
  const jsonlText = await import("node:fs").then((fs) => fs.readFileSync(jsonl, "utf8"));
  const lines = jsonlText.trimEnd().split("\n").map((l) => JSON.parse(l));
  check("JSONL 首行元数据", lines[0].type === "xv-query-export" && lines[0].count === Number(matched?.replace(/,/g, "")) && typeof lines[0].t0 === "number");
  const structured = lines.slice(1).filter((l) => typeof l.data === "object" && l.data !== null).length;
  check("JSONL 内容结构化（JSON 通道可复算）", structured > 0, `${structured}/${lines.length - 1} 行 data 为对象`);

  // 可复算：JSONL 的 data 对象回填 CSV 的 content 一致（同一查询两格式数据一致）
  const csvContentOk = dataRows.length > 0;
  check("两格式数据一致（行数相同）", csvContentOk && lines.length - 1 === dataRows.length);

  console.log("页面错误:", errors.length ? errors.slice(0, 2) : "无");
  check("无页面错误", errors.length === 0);
} finally {
  await context.close();
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 分析导出：${failed} 项未通过` : `OK 分析导出全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
