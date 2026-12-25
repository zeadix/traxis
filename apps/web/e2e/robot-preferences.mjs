// The scene owns shared model preferences. Pose panels can choose an independent
// source. Editing either must support undo, redo and reopening the same recording.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = new URL(process.env.APP_URL || "http://localhost:5183/");
const browser = await chromium.launch();
try {
  const p = await browser.newPage({locale:"zh-CN",viewport:{width:1500,height:942}});
  p.setDefaultTimeout(18000);
  const errors = [];
  p.on("pageerror",err=>errors.push(err.message));
  const toggle=p.locator("[data-robot-toggle]");
  const mode=p.locator("[data-robot-mode]");
  const expectMode=value=>p.waitForFunction(v=>document.querySelector("[data-robot-mode]")?.value===v,value);
  const pose=p.locator("[data-robot-panel=endpose]");
  const bar=pose.locator(".rb-bar").first();
  const ready=()=>pose.locator('[data-robot-status="ready"]').waitFor();
  const topic=async()=>bar.locator("select").evaluate(s=>s.selectedOptions[0]?.textContent ?? "");
  const arm=new URL("?pkg=/samples/arm&lang=zh",base);
  await p.goto(arm.href);
  await ready();
  await toggle.click();
  await mode.selectOption("fk");
  await mode.blur();
  await p.keyboard.press("Control+z");
  await expectMode("auto");
  await p.keyboard.press("Control+Shift+z");
  await expectMode("fk");
  await p.locator("[data-robot-tip]").selectOption("tool0");
  await toggle.click();
  const original=await topic();
  assert.match(original,/tool_pose/);
  await bar.locator("button[aria-expanded]").last().click();
  await pose.getByRole("button",{name:"关节正解",exact:true}).click();
  await ready();
  assert.match(await topic(),/joint_states/);
  await bar.locator("select").selectOption("-1");
  await pose.locator('[data-robot-status="noMatch"]').waitFor();
  await bar.locator("select").blur();
  await p.keyboard.press("Control+z");
  await ready();
  await p.reload();
  await ready();
  assert.match(await topic(),/joint_states/);
  await toggle.click();
  await expectMode("fk");
  assert.equal(await p.locator("[data-robot-tip]").inputValue(),"tool0");
  await toggle.click();
  await bar.locator("button[aria-expanded]").last().click();
  await pose.getByRole("button",{name:"位姿话题",exact:true}).click();
  await ready();
  assert.equal(await topic(),original);
  await p.goto(new URL("?pkg=/samples/humanoid&lang=zh",base).href);
  await p.locator("[data-robot-panel=robotstate]").waitFor();
  await toggle.click();
  await expectMode("auto");
  assert.equal(await p.locator("[data-robot-tip]").inputValue(),"");
  assert.deepEqual(errors,[]);
  console.log("PASS robot motion, FK feedback, missing data, undo/redo, reload and source isolation");
} finally {
  await browser.close();
}
