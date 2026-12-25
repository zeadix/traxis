/** Exercise the public drive scene at docked panel sizes, independent of viewport. */
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { skinIds } from "./lib/skins.mjs";

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const scene = page.locator("[data-scene-backend]").first();
  const info = scene.locator(".xv-3d-info");
  const tools = scene.locator(".xv-scene-tool");
  const modes = scene.locator(".xv-scene-modes button");
  const preset = scene.locator("[data-view-preset]");
  const sizes = [[790,480], [530,550], [425,315], [325,268], [272,204], [210,178], [252,262], [266,282], [530,296]];
  async function resize(width, height) {
    await scene.evaluate((el,[w,h]) => {
      const tile = el.closest(".mosaic-tile");
      const extraW = tile.offsetWidth - el.clientWidth;
      const extraH = tile.offsetHeight - el.clientHeight;
      Object.assign(tile.style, {
        left:"0", top:"0", right:"auto", bottom:"auto", zIndex:"10",
        width:w+extraW+"px", height:h+extraH+"px"
      });
    }, [width,height]);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  async function geometry(label) {
    const problems = await scene.evaluate(el => {
      const root = el.getBoundingClientRect();
      const nodes = [...el.querySelectorAll(".xv-scene-picker, .xv-scene-modes button, .xv-scene-tool, .xv-3d-info, .xv-gizmo")];
      const bad = [];
      const name = n => n.className + " " + (n.getAttribute("aria-label") ?? "");
      for (const [i, node] of nodes.entries()) {
        const a = node.getBoundingClientRect();
        if (a.left<root.left-1 || a.top<root.top-1 || a.bottom>root.bottom+1 || a.right>root.right+1 ||
            a.width<23 || a.height<23) bad.push(["bounds",name(node),a.toJSON()]);
        if (node.matches("button") && !node.getAttribute("aria-label")) bad.push(["name",name(node)]);
        for (const other of nodes.slice(i+1)) {
          const b = other.getBoundingClientRect();
          if (Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1 &&
              Math.min(a.right,b.right)-Math.max(a.left,b.left)>1) bad.push(["overlap",name(node),name(other)]);
        }
      }
      if (el.querySelector(".xv-scene-bar").getBoundingClientRect().bottom >
          el.querySelector(".xv-scene-canvas").getBoundingClientRect().top+1) bad.push(["header over canvas"]);
      return bad;
    });
    assert.deepEqual(problems,[],label + " " + JSON.stringify(problems));
  }
  for (const lang of ["zh","en"]) {
    await page.goto((process.env.XV_BASE ?? "http://localhost:5183") + "/?pkg=/samples/drive&lang=" + lang);
    await scene.locator("select[data-fixed-frame]").waitFor({state:"attached"});
    assert.equal(await tools.count(),8);
    const grid = scene.getByRole("button", {name: lang === "zh" ? "地面网格与坐标轴" : "Ground grid and axes"});
    assert.equal(await grid.getAttribute("aria-pressed"), "true");
    assert.equal(await scene.locator(".xv-scene-rail [role=group]").count(),3);
    if (!await info.count()) await tools.last().click();
    await info.waitFor();
    await page.waitForFunction(()=>Number(document.querySelector(".xv-scene-fps b")?.textContent)>0);
    for (const skin of skinIds) for (const theme of ["light","dark"]) {
      await page.evaluate(([skin,theme]) => Object.assign(document.documentElement.dataset,{ skin, theme }), [skin,theme]);
      for (const [w,h] of sizes) {
        await resize(w,h);
        await geometry([lang,skin,theme,w,h].join(" "));
      }
    }
    await resize(530,550);
    // Exercise a long topic path without needing a private recording.
    await scene.evaluate(el => {
      for (const span of el.querySelectorAll(".xv-scene-picker > span")) {
        span.dataset.original = span.textContent;
        span.textContent = "sensor/very-long-frame-name/".repeat(8);
      }
    });
    for (const [w,h] of sizes) {
      await resize(w,h);
      await geometry("long labels " + w);
    }
    await scene.evaluate(el => {
      for (const span of el.querySelectorAll(".xv-scene-picker > span")) span.textContent = span.dataset.original;
    });
    await resize(530,550);
    await preset.selectOption("top");
    await scene.locator('.xv-scene-modes button[aria-pressed="true"]').filter({hasText:"2D"}).waitFor();
    assert.equal(await scene.locator(".xv-gizmo").count(),0);
    await preset.selectOption("save");
    await preset.selectOption("iso");
    await scene.locator(".xv-gizmo").waitFor();
    await preset.selectOption("restore");
    await scene.locator(".xv-gizmo").waitFor({state:"detached"});
    await modes.first().click();
    await scene.locator(".xv-gizmo").waitFor();
    await tools.first().click();
    const initial = await page.evaluate(() => window.__xvCamera.yaw);
    const box = await scene.locator(".xv-scene-canvas").boundingBox();
    const x = box.x + box.width/2, y = box.y + box.height/2;
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x+60,y+30,{steps:5});
    await page.mouse.up();
    await page.waitForFunction(yaw => window.__xvCamera.yaw !== yaw,initial);
    await tools.first().click();
    await page.waitForFunction(yaw => window.__xvCamera.yaw === yaw,initial);
    await grid.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__xvSceneRef?.showGrid === false);
    assert.equal(await grid.getAttribute("aria-pressed"), "false");
    await grid.click();
    await page.waitForFunction(() => window.__xvSceneRef?.showGrid === true);
    await scene.getByRole("button", {name: lang === "zh" ? "测量" : "Measure", exact: true}).focus();
    await page.keyboard.press("Enter");
    await scene.locator(".xv-scene-distance").waitFor();
    await page.keyboard.press("Escape");
    await scene.locator(".xv-scene-distance").waitFor({state:"detached"});
    await scene.locator("[data-cloud-toggle]").click();
    await scene.locator(".xv-cloud-tools").waitFor();
    await geometry("cloud open");
    await page.keyboard.press("Escape");
    await scene.locator(".xv-cloud-tools").waitFor({state:"detached"});
    await resize(272,204);
    await info.locator('[aria-expanded="false"]').waitFor();
    await info.locator("button").click();
    await info.locator(".xv-scene-stats").waitFor();
    await geometry("expanded stats in short panel");
    await tools.last().click();
    await info.waitFor({state:"detached"});
  }
  assert.deepEqual(errors,[]);
  console.log("OK 3D layout in", sizes.length*skinIds.length*4, "combinations, view recall, grid, keyboard, compact and expanded telemetry");
} finally {
  await browser.close();
}
