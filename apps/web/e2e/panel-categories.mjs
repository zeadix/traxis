/** Synthetic projects only. The same robotics tree hosts built-in, demo and device panels. */
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1320, height: 830 }, locale: "zh-CN" });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const dock = page.locator("[data-panel-dock]");
  const search = dock.locator("input[type=search]");
  const robot = dock.locator('[data-panel-category="robot"]');
  const sections = robot.locator(".xv-panel-subgroup");
  const panel = type => dock.locator(`[data-rail-type="${type}"]`);
  const pin = type => panel(type).locator("..").locator(".xv-dock-pin");
  const labels = async buttons => (await buttons.allTextContents()).map(value => value.replace(/\s*\d+\s*$/, "").trim());
  const types = root => root.locator("[data-rail-type]").evaluateAll(rows => rows.map(row => row.dataset.railType));
  async function open(sample, lang) {
    await page.goto(new URL(`?sample=${sample}&lang=${lang}`, base).href);
    await page.locator(`[data-panel-type="${sample === "aeb" ? "demoCockpit" : "demoArm"}"]`).waitFor();
    if (!await dock.isVisible()) await page.locator('[data-window-switch="panels"]').click();
    await robot.waitFor();
    const all = await types(dock);
    assert.equal(new Set(all).size, all.length, "Each panel should appear only once");
    const robotics = await types(robot);
    for (const type of ["joints", "gripper", "proR1", "proR6", "demoChassis", "navigation", "episode"]) {
      assert.ok(robotics.includes(type), `${sample} is missing ${type} under robotics`);
    }
  }

  await open("aeb", "zh");
  const categories = await labels(dock.locator(".xv-panel-group"));
  const order = ["视觉", "空间", "信号分析", "通信与总线", "消息与诊断", "数据复盘"];
  if (categories.includes("扩展")) order.push("扩展");
  order.push("汽车", "机器人", "飞行器", "航海与水下", "能源与动力", "控制与环境");
  assert.deepEqual(categories, order);
  assert.deepEqual(await labels(sections), ["关节与运动", "机械臂与操作", "足式机器人", "移动与导航", "训练与学习"]);
  assert.equal(await panel("demoArm").count(), 0);
  await dock.getByRole("button", { name: "收起全部分类" }).click();
  assert.equal(await dock.locator(".xv-lib-row").count(), 0);
  await robot.locator(".xv-panel-group").click();
  assert.equal(await sections.count(), 5);
  await dock.getByRole("button", { name: "收起全部分类" }).click();
  await dock.getByRole("button", { name: "展开全部分类" }).click();
  assert.ok(await panel("demoCockpit").isVisible());
  await search.fill("机器人与运动");
  assert.deepEqual(await labels(dock.locator(".xv-panel-group")), ["机器人"]);
  await search.fill("足式与操作");
  assert.deepEqual(await labels(sections), ["机械臂与操作", "足式机器人"]);
  await search.press("Escape");

  // A search temporarily reveals folded branches. Clearing it restores the user's choices.
  const legs = sections.filter({ hasText: "足式机器人" });
  await legs.click();
  assert.equal(await legs.getAttribute("aria-expanded"), "false");
  await panel("proR2").waitFor({ state: "hidden" });
  assert.ok(await panel("proR6").isVisible());
  await search.fill("  GaIt   TiMiNg  ");
  await panel("proR2").waitFor();
  await search.press("Escape");
  assert.equal(await search.inputValue(), "");
  assert.equal(await legs.getAttribute("aria-expanded"), "false");
  await legs.click();

  await pin("proR2").click();
  assert.deepEqual(await labels(dock.locator(".xv-panel-group").first()), ["常用"]);
  assert.equal(await panel("proR2").getAttribute("data-pinned"), "true");
  assert.ok(!(await types(robot)).includes("proR2"));
  await search.fill("足式机器人");
  await panel("proR2").waitFor();
  await pin("proR2").click();
  assert.deepEqual((await types(robot)).sort(), ["proR1", "proR2", "proR3", "proR4", "proR5"]);
  await search.fill("双臂协作");
  await search.press("Enter");
  await page.locator('[data-panel-type="proR6"]').waitFor();

  await open("force", "en");
  const english = await labels(dock.locator(".xv-panel-group"));
  const expected = ["Visual", "Spatial", "Signal analysis", "Communication & buses",
    "Messages & diagnostics", "Data review", "Automotive", "Robotics", "Aircraft",
    "Marine & underwater", "Energy & power", "Control & environment"];
  assert.deepEqual(english.filter(label => label !== "Extensions"), expected);
  assert.deepEqual(await labels(sections), ["Joints & motion", "Arms & manipulation", "Legged robots",
    "Mobility & navigation", "Training & learning"]);
  const forceTypes = await types(robot);
  for (const type of ["demoArm", "demoWrench", "demoJointCurve"]) assert.ok(forceTypes.includes(type), type);
  await search.fill("  步态时序  ");
  await panel("proR2").waitFor();
  assert.equal((await panel("proR2").textContent()).trim(), "Gait timing");
  await page.keyboard.press("Control+k");
  const input = page.locator(".xv-palette__input");
  await input.fill("Panels");
  const hints = await page.locator(".xv-palette__hint").allTextContents();
  const groups = hints.filter(text => text.startsWith("Panels · ")).map(text => text.split(" · ")[1]);
  assert.deepEqual(groups.filter((value, i) => value !== groups[i - 1]), expected);
  await input.fill("四足");
  const command = page.getByRole("option").filter({ hasText: "Gait timing" });
  await command.waitFor();
  assert.match(await command.innerText(), /Robotics · Legged robots/);
  await command.click();
  await page.locator('[data-panel-type="proR2"]').waitFor();
  assert.deepEqual(errors, []);
  console.log("OK panel category order, robotics subgroups, bilingual search, pins and keyboard insertion");
} finally {
  await browser.close();
}
