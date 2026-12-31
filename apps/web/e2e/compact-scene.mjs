/** Short windows must leave a usable 3D canvas beside the instruments and transport. */
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport:{width:680,height:410},locale:"zh-CN"});
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const scene = page.locator(".xv-scene-canvas");
  const play = page.locator(".xv-player__btn--primary");
  const readout = page.locator(".xv-player__time");
  const checkScene = async (minHeight, side) => {
    await page.waitForFunction(([minHeight,side]) => {
      const canvas = document.querySelector(".xv-scene-canvas");
      const gauge = document.querySelector('[data-telemetry-status="ready"]');
      const rect = canvas?.getBoundingClientRect();
      const box = gauge?.getBoundingClientRect();
      if (!rect || !box || !window.__xvScene?.lines.vertexCount) return false;
      if (rect.width < 220 || rect.height < minHeight || box.height < 70) return false;
      if (gauge.matches('[data-telemetry-kind="0"],[data-telemetry-kind="9"]')) {
        const dial = gauge.querySelector("canvas[aria-label]")?.getBoundingClientRect();
        if (!dial || dial.width>box.width+1 || dial.height>box.height+1) return false;
      }
      if (side ? box.left < rect.right : box.top < rect.bottom) return false;
      // Intermediate splits can briefly pass the scene checks during a rotation.
      // The fixed timeline must also have reached the bottom of the resized dock.
      const timeline = document.querySelector('[data-dock-leaf="timeline"]');
      const root = timeline?.closest(".mosaic-root");
      if (!timeline?.classList.contains("xv-fixed-height-tile") || !root) return false;
      const bottom = timeline.getBoundingClientRect().bottom + parseFloat(getComputedStyle(timeline).marginBottom);
      if (Math.abs(root.getBoundingClientRect().bottom - bottom) >= 1) return false;
      return document.elementFromPoint(rect.x + rect.width/2,rect.y + rect.height/2) === canvas;
    }, [minHeight,side]);
    assert.equal(await scene.count(),1);
    const center = box => box.x + box.width/2;
    const tile = await page.locator('[data-panel-key="timeline"]').boundingBox();
    assert.ok(Math.abs(center(await play.boundingBox()) - center(tile)) < 2);
  };

  for (const [id,lang] of [["aeb","zh"],["omni","en"]]) {
    await page.goto(new URL("?lang="+lang,base).href);
    await page.locator(`dialog[data-launch] [data-sample-id="${id}"]`).click();
    await checkScene(100,true);
    const initial = await readout.textContent();
    await play.click();
    await page.waitForFunction(time => document.querySelector(".xv-player__time").textContent !== time,initial);
    await play.click();
    await page.locator('[data-moment="2"]').click();
    await page.locator('[data-moment="2"][aria-pressed="true"]').waitFor();
    await page.locator("[data-xv-workspace] [data-dock-tab-id]").nth(1).click();
    await checkScene(100,true);
    await page.setViewportSize({width:390,height:810});
    await checkScene(160,false);
    await page.setViewportSize({width:600,height:368});
    await checkScene(60,true);
    await page.setViewportSize({width:680,height:410});
    await checkScene(100,true);
    assert.deepEqual(errors,[]);
  }
  console.log("PASS compact demo scenes, tab switching, playback, events and rotation");
} finally {
  await browser.close();
}
