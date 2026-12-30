/**
 * J1 对比回放 e2e：
 *  - 时间偏移对齐：偏移输入把 B 的取数窗口平移（offset > 包时长 → B 无点；复位 0 → Δmean 回 0.0000）；
 *  - 并排图像对比：A | B 两侧各选图像通道，随播放头出图（同包载入两次，两幅都应渲染）。
 */
import { chromium } from "playwright";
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

/** 顶栏载入对比包（输入折叠，先展开） */
const loadCompare = async (page, url) => {
  await page.locator("#xv-open-menu").click();
  await page.locator("[data-open-compare]").click();
  await page.waitForTimeout(300);
  await page.evaluate((u) => {
    const input = Array.from(document.querySelectorAll("input")).find((i) => i.placeholder?.includes("对比包"));
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(input, u);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, url);
  await page.waitForTimeout(300);
  await page.evaluate(() => Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.includes("载入"))?.click());
  await page.waitForFunction(
    () => Array.from(document.querySelectorAll("button")).find((b) => b.title?.includes("对比包"))?.getAttribute("aria-pressed") === "true",
    { timeout: 120_000 },
  );
  await page.waitForTimeout(1500);
};

/** 打开 多包对比 单例窗 */
const openCompareWindow = async (page) => {
  await page.keyboard.press("Escape");
  if (!await page.locator("[data-panel-dock]").isVisible()) await page.locator('[data-window-switch="panels"]').click();
  await page.locator('[data-panel-tool="compare"]').click();
  await page.locator("[data-compare-offset]").waitFor({ state: "visible" });
};

try {
  // ---- Part 1：数值对比 + 偏移对齐（/samples/drive 同包两次） ----
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  watch(page);
  await page.goto((process.env.XV_BASE ?? "http://localhost:5183") + "/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  await page.waitForTimeout(2000);
  await loadCompare(page, "/samples/drive");
  await openCompareWindow(page);

  // Hold the first cold track read until both units have been entered. A page
  // fault replaces the query facade, but must preserve edits to this recording.
  const tile = page.locator(".mosaic-tile").filter({ has: page.locator("[data-compare-offset]") });
  const units = tile.locator("[data-overlap] input.xv-unit");
  const tracks = "**/samples/drive/tracks/**";
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const hold = async route => {
    await gate;
    await route.continue();
  };
  await page.route(tracks, hold);
  try {
    await tile.locator("select").nth(0).selectOption("/vehicle/state");
    await Promise.all([
      page.waitForRequest(tracks, { timeout: 15000 }),
      tile.locator("select").nth(1).selectOption("speed_kph"),
    ]);
    await units.first().fill("km/h");
    await units.last().fill("km/h");
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }
  await tile.locator("[data-delta-mean]").waitFor({ state: "visible", timeout: 15000 });

  const baseline = await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent === "多包对比",
    );
    return {
      selected: [...tile.querySelectorAll("select")].slice(0,2).map(s => s.value),
      mean: tile.querySelector("[data-delta-mean]")?.textContent,
      points: [...tile.querySelectorAll("span")].map(s=>s.textContent).filter(t=>t.startsWith("drive: ") || t.startsWith("A: ")),
      offsetInput: !!tile.querySelector("input[data-compare-offset]"),
      deltaZero: /均值差 0\.0000/.test(tile.textContent),
      bPts: /drive: \d+ 点/.test(tile.textContent),
      imgs: tile.querySelectorAll("[data-compare-image]").length,
    };
  });
  check("偏移输入存在（J1）", baseline.offsetInput);
  check("图像对比区就位（A|B 两侧）", baseline.imgs === 2, `sides=${baseline.imgs}`);
  check("偏移 0 基线：Δmean 0.0000 且 B 有点", baseline.deltaZero && baseline.bPts, JSON.stringify(baseline));

  check("缺页取回后 A/B 单位保留", await units.first().inputValue() === "km/h" && await units.last().inputValue() === "km/h");
  await units.first().fill("m/s");
  await units.last().fill("km/h");
  const alert = tile.locator("[data-overlap]").getByRole("alert");
  check("异单位不计算差值", await alert.isVisible() && !(await tile.locator("[data-delta-mean]").count()),
    JSON.stringify(await units.evaluateAll(fields => fields.map(field => field.value))));
  await units.last().fill("m/s");
  await tile.locator('[data-delta-mean="0.0000"]').waitFor({ state: "visible" });
  await page.locator("[data-compare-offset]").fill("-1000");
  await page.locator("[data-clock-pair]").filter({hasText:"B 1.000 s"}).waitFor({timeout:5000});
  check("负偏移下 B 提前取下一秒",true);

  // 偏移 35s（> 包时长 29.98s）→ B 窗口完全移出包外 → B 无点
  await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent === "多包对比",
    );
    const input = tile.querySelector("input[data-compare-offset]");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(input, "35000");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await tile.locator("[data-delta-mean]").waitFor({ state: "detached" });
  const shifted = await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent === "多包对比",
    );
    return { bEmpty: /drive: (—|0 点)/.test(tile.textContent), deltaGone: !tile.querySelector("[data-delta-mean]") };
  });
  check("偏移 35s：B 窗口移出包外 → B 无点、Δ 消失", shifted.bEmpty && shifted.deltaGone, JSON.stringify(shifted));

  // 复位 0 → Δmean 0.0000 恢复
  await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent === "多包对比",
    );
    const input = tile.querySelector("input[data-compare-offset]");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(input, "0");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await tile.locator("[data-delta-mean]").waitFor({ state: "visible", timeout: 15000 });
  const restored = await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent === "多包对比",
    );
    return /均值差 0\.0000/.test(tile.textContent);
  });
  check("偏移复位 0：Δmean 0.0000 恢复", restored);
  await tile.getByLabel("单独绑定 B 侧").check();
  await tile.getByLabel("B 侧字段").selectOption("speed_kph");
  await tile.locator('[data-delta-mean="0.0000"]').waitFor({ state: "visible" });
  await tile.getByRole("button", { name:"差值曲线 B − A" }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    tile.getByRole("button", { name:"CSV", exact:true }).click(),
  ]);
  const body = await (await import("node:fs/promises")).readFile(await download.path(), "utf8");
  check("独立字段绑定与带时钟、偏移的差异 CSV", body.includes("B − A") && body.includes("offset (ms)") && body.includes("speed_kph"));
  await tile.getByRole("button", { name:"3D 对比视口" }).click();
  await tile.locator("[data-compare-scene=A] canvas").first().waitFor();
  await tile.locator("[data-compare-scene=B] canvas").first().waitFor();
  check("双 3D 视口与独立相机同步组", await tile.getByLabel("同步视口旋转与缩放").isChecked());
  await tile.getByRole("button", { name:"感知目标对比" }).click();
  const detection = tile.getByRole("region", { name:"感知目标对比" });
  for (const side of ["A", "B"])
    await detection.getByLabel(side + " · 目标话题").selectOption("6");
  await detection.getByRole("button", { name:"对照当前消息" }).click();
  const paired = detection.locator('[data-detection-count="paired"]');
  await paired.waitFor();
  const targetCounts = await detection.locator("[data-detection-count]").allTextContents();
  check("同源对照中所有目标匹配", /^匹配 [1-9]\d*$/.test((await paired.textContent()).trim()) &&
    targetCounts.slice(1).every(count => / 0$/.test(count)), targetCounts.join(" / "));
  await detection.getByRole("button", { name:"高亮图元" }).first().click();
  await tile.locator("[data-compare-scene=A] [data-inspector]").waitFor();
  await tile.locator("[data-compare-scene=B] [data-inspector]").waitFor();
  await detection.getByLabel("A 侧是完整真值").check();
  check("显式指定真值后显示评分", /误报 0.*漏检 0.*精确率 100%.*召回率 100%/.test(
    await detection.locator("[data-detection-score]").textContent()));
  const [targets] = await Promise.all([page.waitForEvent("download"),
    detection.getByRole("button", { name:"CSV", exact:true }).click()]);
  const targetCsv = await (await import("node:fs/promises")).readFile(await targets.path(), "utf8");
  check("双视口目标高亮并导出来源时间和结果", targetCsv.includes("Business ID") && targetCsv.includes("/planning/scene/objects") && targetCsv.includes("Ground truth"));
  await page.close();

  // ---- Part 2：并排图像对比（images-ros2 同包两次） ----
  const page2 = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  watch(page2);
  await page2.goto((process.env.XV_BASE ?? "http://localhost:5183") + "/?pkg=/ros-samples/images-ros2&theme=dark", { waitUntil: "domcontentloaded" });
  await page2.waitForFunction(() => document.body.innerText.includes("轨道"), { timeout: 120_000 });
  await page2.waitForTimeout(1500);
  await loadCompare(page2, "/ros-samples/images-ros2");
  await openCompareWindow(page2);
  await page2.waitForFunction(() => {
    const images = document.querySelectorAll("[data-compare-image] img");
    return images.length === 2 && [...images].every(img => img.complete && img.naturalWidth > 0);
  }, null, { timeout: 15000 });

  const imgs = await page2.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent === "多包对比",
    );
    // B 侧 label 是包名（compare.label），不能用字面 "B" 定位——按位置取：第 1 个框 = A，第 2 个 = B
    const boxes = tile.querySelectorAll("[data-compare-image]");
    const side = (box) => {
      const img = box?.querySelector("img");
      return { hasImg: !!img, w: img?.naturalWidth ?? 0, h: img?.naturalHeight ?? 0 };
    };
    return { a: side(boxes[0]), b: side(boxes[1]) };
  });
  check(
    "并排图像：A、B 两侧都渲染出图",
    imgs.a.hasImg && imgs.a.w > 0 && imgs.b.hasImg && imgs.b.w > 0,
    JSON.stringify(imgs),
  );
  await page2.close();

  check("无 JS 错误", errors.length === 0, errors.slice(0, 2).join(" | "));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL J1 对比回放：${failed} 项未通过` : `OK J1 对比回放全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
