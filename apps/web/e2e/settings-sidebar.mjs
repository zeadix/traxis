/**
 * 统一设置侧栏 e2e（B2）。
 *
 * 覆盖：点面板即切换设置；`,` 打开设置（输入框里打逗号不触发）；
 * 字段类型：number（线宽）、select（Raw 显示格式）、multiselect + text（Log 级别/关键字）、
 * color（图像标注颜色）、series（Plot 曲线列表的增删）；设置随布局持久化（刷新后仍在）。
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

/** 外层叶子窗格（按标题找） */
const tileText = (title) =>
  page.evaluate((t) => {
    const el = Array.from(document.querySelectorAll(".mosaic-tile"))
      .filter((x) => !x.querySelector(".mosaic-tile"))
      .find((x) => x.querySelector(".mosaic-window-title")?.textContent === t);
    return el ? (el.querySelector(".mosaic-window-body")?.textContent ?? "") : null;
  }, title);
/** 点面板（设置窗口应切到它） */
const clickPanel = (title) =>
  page.evaluate((t) => {
    const el = Array.from(document.querySelectorAll(".mosaic-tile"))
      .filter((x) => !x.querySelector(".mosaic-tile"))
      .find((x) => x.querySelector(".mosaic-window-title")?.textContent === t);
    el?.querySelector("[data-panel-id]")?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  }, title);
const settingsFor = () =>
  page.evaluate(() => {
    const d = document.querySelector(".xv-settings-drawer");
    if (!d) return null;
    return d.querySelector(".xv-section-title")?.nextElementSibling?.textContent ?? d.textContent.slice(0, 60);
  });
const setWinOpen = () =>
  page.evaluate(() => Array.from(document.querySelectorAll(".mosaic-window-title")).some((t) => t.textContent === "面板配置"));
/** 设置窗口里的控件（按 aria-label / 文本找） */
const drawerSelect = (label) =>
  page.evaluate((l) => {
    const d = document.querySelector(".xv-settings-drawer");
    const row = Array.from(d.querySelectorAll(".xv-settings-row")).find((r) => r.textContent.includes(l));
    return row?.querySelector("select") ?? null;
  }, label);

try {
  await page.goto(URL, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  // ---- 1. 初始显示功能面板，打开面板配置后显示空状态提示 ----
  await page.locator('[data-window-switch="panels"][aria-pressed="true"]').waitFor();
  await page.locator('[data-window-switch="settings"]').click();
  await page.locator(".xv-settings-empty").waitFor();
  const hint = await page.locator(".xv-settings-empty").getByText(/点击工作区中的面板/).isVisible();
  check("设置窗口显示空状态提示", hint && (await setWinOpen()));

  // ---- 2. 点面板即切换 ----
  await clickPanel("曲线图");
  await page.locator('.xv-settings-drawer[data-editing="plot"]').waitFor();
  let drawer = await tileText("面板配置");
  check("点 Plot → 设置切到 Plot", drawer?.includes("绘制") && drawer.includes("线宽") && drawer.includes("曲线"), drawer?.slice(0, 50));
  const sceneTitle = await page.evaluate(() =>
    Array.from(document.querySelectorAll(".mosaic-window-title")).map((t) => t.textContent).find((t) => t?.startsWith("3D 场景")),
  );
  await clickPanel(sceneTitle);
  await page.locator('.xv-settings-drawer[data-editing="scene3d"]').waitFor();
  drawer = await tileText("面板配置");
  check("点 3D → 设置切到 3D", drawer?.includes("物体可见性") && drawer.includes("场景通道"));
  await clickPanel("曲线图");
  await page.locator('.xv-settings-drawer[data-editing="plot"]').waitFor();

  // ---- 3. number：线宽（持久化到刷新后） ----
  await page.fill('.xv-settings-drawer input[type="number"]', "3");
  await page.waitForTimeout(200);
  const swatches = () => page.evaluate(() => {
    const el = Array.from(document.querySelectorAll(".mosaic-tile"))
      .filter((x) => !x.querySelector(".mosaic-tile"))
      .find((x) => x.querySelector(".mosaic-window-title")?.textContent === "曲线图");
    return el ? el.querySelectorAll(".xv-swatch").length : -1;
  });
  // 目录包 layout.json 给 Plot 播了 3 条曲线（speed_kph / steering_deg / power_kw）
  check("Plot 初始三条曲线（随包布局播种写入设置）", (await swatches()) === 3, `图例 ${await swatches()} 条`);

  // ---- 4. series：曲线列表增删 ----
  await page.evaluate(() => Array.from(document.querySelectorAll(".xv-settings-drawer button")).find((b) => b.textContent === "添加曲线")?.click());
  await page.waitForTimeout(300);
  const afterAdd = await swatches();
  check("添加曲线 → 图例四条", afterAdd === 4, `图例 ${afterAdd} 条`);
  await page.evaluate(() => document.querySelector('.xv-settings-drawer button[aria-label="删除曲线 2"]')?.click());
  await page.waitForTimeout(300);
  check("删除曲线 → 图例回到三条", (await swatches()) === 3);

  // ---- 5. select：Raw 显示格式 ----
  await clickPanel("原始消息 · state");
  await page.waitForTimeout(300);
  drawer = await tileText("面板配置");
  check("点 Raw → 设置切到 Raw", drawer?.includes("数据绑定") && drawer.includes("显示格式"));
  const rawSel = await drawerSelect("显示格式");
  await page.evaluate((sel) => {
    const d = document.querySelector(".xv-settings-drawer");
    const row = Array.from(d.querySelectorAll(".xv-settings-row")).find((r) => r.textContent.includes("显示格式"));
    const s = row.querySelector("select");
    s.value = "text";
    s.dispatchEvent(new Event("change", { bubbles: true }));
  }, rawSel);
  await page.waitForTimeout(300);
  const rawBtn = await page.evaluate(() => {
    const el = Array.from(document.querySelectorAll(".mosaic-tile"))
      .filter((x) => !x.querySelector(".mosaic-tile"))
      .find((x) => x.querySelector(".mosaic-window-title")?.textContent === "原始消息 · state");
    const b = Array.from(el.querySelectorAll("button")).find((x) => ["文本", "十六进制"].includes(x.textContent));
    return b?.textContent ?? null;
  });
  check("原始消息切到文本视图", rawBtn === "十六进制", `面板内按钮显示「${rawBtn}」（对侧视图名）`);

  // ---- 6. 刷新：设置随布局持久化 ----
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  await page.waitForTimeout(2000);
  await clickPanel("曲线图");
  await page.waitForTimeout(300);
  const lw = await page.inputValue('.xv-settings-drawer input[type="number"]');
  await clickPanel("原始消息 · state");
  await page.waitForTimeout(300);
  const rawVal = await page.evaluate(() => {
    const d = document.querySelector(".xv-settings-drawer");
    const row = Array.from(d.querySelectorAll(".xv-settings-row")).find((r) => r.textContent.includes("显示格式"));
    return row?.querySelector("select")?.value ?? null;
  });
  check("刷新后线宽保持 3", lw === "3", `线宽 ${lw}`);
  check("刷新后 Raw 仍是文本视图", rawVal === "text", `显示格式 ${rawVal}`);

  // ---- 7. `,` 打开 / 输入框里不触发 ----
  const setTile = await page.evaluateHandle(() =>
    Array.from(document.querySelectorAll(".mosaic-tile"))
      .filter((x) => !x.querySelector(".mosaic-tile"))
      .find((x) => x.querySelector(".mosaic-window-title")?.textContent === "面板配置"),
  );
  await setTile.asElement().evaluate((el) => Array.from(el.querySelectorAll("button")).find((b) => b.title === "关闭面板")?.click());
  await page.waitForTimeout(400);
  check("关闭设置窗口", !(await setWinOpen()));
  await page.keyboard.press(",");
  await page.waitForTimeout(400);
  check("按 `,` 重新打开设置窗口", await setWinOpen());
  await page.keyboard.press("Alt+o");
  await page.click(".xv-header__source");
  await page.keyboard.press(",");
  await page.waitForTimeout(200);
  const inputComma = await page.evaluate(() => document.querySelector(".xv-header__source").value.includes(","));
  check("输入框里打逗号是普通字符", inputComma && (await setWinOpen()));

  // ---- 8. 功能面板菜单加一个 Log，multiselect + text ----
  await page.keyboard.press("Escape");
  const logCount = await page.locator('[data-panel-type="log"]').count();
  if(!await page.locator("[data-panel-dock]").isVisible())await page.locator('[data-window-switch="panels"]').click();
  await page.locator('[data-rail-type="log"]').click();
  if(!await page.locator(".xv-settings-drawer").isVisible())await page.locator('[data-window-switch="settings"]').click();
  await page.waitForTimeout(600);
  const logTitle = await page.evaluate(() =>
    Array.from(document.querySelectorAll(".mosaic-window-title")).map((t) => t.textContent).find((t) => t?.startsWith("日志")),
  );
  check("菜单加出 Log 面板", !!logTitle && await page.locator('[data-panel-type="log"]').count()===logCount+1, logTitle ?? "");
  await clickPanel(logTitle);
  await page.waitForTimeout(300);
  drawer = await tileText("面板配置");
  check("Log 设置：级别多选 + 关键字", drawer?.includes("显示级别") && drawer.includes("关键字"));
  const logPanelInput = () =>
    page.evaluate((t) => {
      const el = Array.from(document.querySelectorAll(".mosaic-tile"))
        .filter((x) => !x.querySelector(".mosaic-tile"))
        .find((x) => x.querySelector(".mosaic-window-title")?.textContent === t);
      return el?.querySelector(".xv-input")?.value ?? null;
    }, logTitle);
  // 设置里的关键字 → 面板内输入框同步
  await page.fill('.xv-settings-drawer input[type="text"]', "abc");
  await page.waitForTimeout(300);
  const kwInPanel = await logPanelInput();
  check("设置里的关键字同步到面板", kwInPanel === "abc", `面板输入框「${kwInPanel}」`);
  // 输入框里按逗号：字符进输入框，设置窗口不闪
  await page.click('.xv-settings-drawer input[type="text"]');
  await page.keyboard.press(",");
  await page.waitForTimeout(200);
  const kwComma = await logPanelInput();
  check("设置关键字输入框里可打逗号", kwComma === "abc," || kwComma === "abc,," , `「${kwComma}」`);
  await page.fill('.xv-settings-drawer input[type="text"]', "abc");
  // multiselect：勾 error → 面板下拉显示 error；全不勾 → 全部级别
  await page.evaluate(() => {
    const d = document.querySelector(".xv-settings-drawer");
    const box = Array.from(d.querySelectorAll('input[type="checkbox"]')).find((c) => c.closest("label")?.textContent.trim() === "错误");
    box.click();
  });
  await page.waitForTimeout(300);
  const lvSel = await page.evaluate((t) => {
    const el = Array.from(document.querySelectorAll(".mosaic-tile"))
      .filter((x) => !x.querySelector(".mosaic-tile"))
      .find((x) => x.querySelector(".mosaic-window-title")?.textContent === t);
    // Level filters are independently toggled, including when two levels are checked.
    const chips = el?.querySelectorAll(".xv-seg [aria-pressed]");
    const on = chips ? Array.from(chips).find((c) => c.getAttribute("aria-pressed") === "true") : null;
    return on?.textContent?.trim() ?? null;
  }, logTitle);
  check("勾选 error → 面板级别多选同步", (lvSel ?? "").startsWith("错误"), `面板芯片 ${lvSel}`);

  // ---- 9. color：图像标注颜色 ----
  // 目录包布局把图像面板收在标签组里（Raw · state / Table · info / 图像 · image_color）：
  // 标签激活走 pointerdown+pointerup 对（dock 引擎判点击 vs 拖拽），要用真实鼠标点击
  await page.locator(".mosaic-tab-button", { hasText: "图像" }).first().click();
  await page.waitForTimeout(600);
  const imgTitle = await page.evaluate(() =>
    Array.from(document.querySelectorAll(".mosaic-window-title")).map((t) => t.textContent).find((t) => t?.startsWith("图像")),
  );
  await clickPanel(imgTitle);
  await page.waitForTimeout(300);
  drawer = await tileText("面板配置");
  check("图像设置里有标注颜色", drawer?.includes("标注颜色"));
  await page.evaluate(() => {
    const input = document.querySelector('.xv-settings-drawer input[type="color"]');
    // React 受控组件：直接赋值不走它的 value 跟踪，要用原型上的原生 setter
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(input, "#ff0000");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.waitForTimeout(300);
  const annotateVar = await page.evaluate((t) => {
    const el = Array.from(document.querySelectorAll(".mosaic-tile"))
      .filter((x) => !x.querySelector(".mosaic-tile"))
      .find((x) => x.querySelector(".mosaic-window-title")?.textContent === t);
    // 变量设在图像面板自己的根节点（data-panel-id 的第一个子元素）
    return getComputedStyle(el.querySelector("[data-panel-id]").firstElementChild).getPropertyValue("--xv-annotate-color").trim();
  }, imgTitle);
  check("标注颜色写进面板根节点的变量", annotateVar === "#ff0000", annotateVar);
  // 刷新后保持
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  await page.waitForTimeout(2000);
  const annotateAfter = await page.evaluate((t) => {
    const el = Array.from(document.querySelectorAll(".mosaic-tile"))
      .filter((x) => !x.querySelector(".mosaic-tile"))
      .find((x) => x.querySelector(".mosaic-window-title")?.textContent === t);
    return el ? getComputedStyle(el.querySelector("[data-panel-id]").firstElementChild).getPropertyValue("--xv-annotate-color").trim() : null;
  }, imgTitle);
  check("刷新后标注颜色保持", annotateAfter === "#ff0000", annotateAfter);

  console.log("页面错误:", errors.length ? errors.slice(0, 3) : "无");
  check("无页面错误", errors.length === 0);
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 统一设置侧栏：${failed} 项未通过` : `OK 统一设置侧栏全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
