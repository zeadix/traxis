/** Window actions on the built-in AEB project and on the empty workspace. */
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport:{width:1440,height:900},locale:"zh-CN"});
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const at = s => page.locator(s);
  const launch = async (sample = "") => {
    await page.goto(new URL("?lang=zh&theme=dark"+sample,base).href);
    if (!sample) await at("[data-launch-manual]").click();
    await at("[data-xv-workspace]").first().waitFor();
  };
  const tools = async name => {
    await at('[data-shell-menu="工具"]').click();
    await at(".xv-menu-pop").getByRole("button",{name,exact:true}).click();
  };
  const openPanelTool = async id => {
    if (!await at("[data-panel-dock]").isVisible()) await at('[data-window-switch="panels"]').click();
    await at(`[data-panel-tool="${id}"]`).click();
    await at(`[data-dock-leaf="${id}"]`).waitFor();
  };
  await launch();
  await tools("运行信息");
  const runtime = at(".xv-preferences");
  await runtime.waitFor();
  assert.doesNotMatch(await runtime.innerText(), /mem:blank|清除当前布局缓存/);
  await tools("批量转换");
  await at(".xv-batch-web > button").click();
  await at("dialog[data-xv-quickstart]").waitFor();
  await page.keyboard.press("Escape");
  await at("dialog[data-xv-quickstart]").waitFor({state:"hidden"});
  await tools("扩展");
  const help = at(".xv-ext-manager__how");
  await help.waitFor();
  assert.equal(await help.locator("p").isVisible(),false);
  await help.locator("summary").click();
  assert.match(await help.locator("p").innerText(), /xvdata ext pack/);

  await launch("&sample=aeb");
  const gear = at(".xv-panel-settings-btn:visible").first();
  await gear.click();
  const target = at(".xv-settings-target");
  await target.waitFor();
  assert.ok(await target.locator("strong").innerText());
  await target.getByRole("button",{name:"取消选择"}).click();
  await at(".xv-settings-empty").waitFor();
  assert.equal(await target.count(),0);
  await gear.click();
  await target.waitFor();
  await at('[data-window-switch="settings"]').click();
  await target.waitFor({state:"hidden"});
  await openPanelTool("datasource");
  const summary = at(".xv-data-info");
  await summary.waitFor();
  assert.match(await summary.innerText(), /城市紧急制动/);
  assert.doesNotMatch(await summary.innerText(), /mem:|undefined/);
  assert.ok(await summary.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await openPanelTool("compare");
  await at(".xv-compare-prompt button").click();
  await at(".xv-compare-entry input:focus").first().waitFor();
  await page.keyboard.press("Escape");
  await at(".xv-compare-entry").waitFor({state:"hidden"});
  assert.deepEqual(errors,[]);
  console.log("OK runtime, batch guide, extensions, data source details and comparison entry");
} finally { await browser.close(); }
