import { showSidebar } from "./lib/sidebar.mjs";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const base = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport:{width:1350,height:840},locale:"zh-CN"});
  const errors = [];
  page.on("pageerror", e=>errors.push(e.message));
  page.setDefaultTimeout(6500);
  const el = s=>page.locator(s);
  const visibleButtons = s=>el(s+":visible");
  const space = id=>el('[data-workspace-id="'+id+'"]');
  const tab = id=>el('[data-dock-tab-id="'+id+'"]');
  const click = s=>visibleButtons(s).first().click();
  const read = ()=>page.evaluate(()=>JSON.parse(localStorage.getItem("xv-layout:/samples/aeb")));
  await page.goto(new URL("?sample=aeb&lang=zh",base).href);
  await space("workspace").waitFor();
  assert.equal((await el("header.xv-appbar").boundingBox()).height,44);
  assert.equal(await el("[data-window-switch]").count(),5);
  assert.equal(await el(".xv-header__source").isVisible(),false);
  const menuOrder = ["编辑","窗口","工具"];
  await el("#xv-appbar-search-btn").waitFor();
  const row = await el("header.xv-appbar").locator("[data-shell-menu]:visible, #xv-open-menu, .xv-status, #xv-appbar-search-btn")
    .evaluateAll(nodes => nodes.map(node => {
      const {left,right} = node.getBoundingClientRect();
      const name = node.matches(".xv-status") ? "status" : node.dataset.shellMenu ?? node.id;
      return {name,left,right};
    }));
  assert.deepEqual(row.map(item => item.name),[...menuOrder,"xv-open-menu","status","xv-appbar-search-btn"]);
  assert.ok(row.every((item,i) => i===0 || row[i-1].right<=item.left+1),JSON.stringify(row));
  await el('[data-shell-menu="工具"]').focus();
  await page.keyboard.press("Tab");
  assert.ok(await el("#xv-open-menu").evaluate(button => document.activeElement===button));
  await click("#xv-open-menu");
  await click("[data-open-url]");
  await el(".xv-header__source").waitFor();
  await page.keyboard.press("Escape");
  for (const label of menuOrder) {
    const trigger=el('[data-shell-menu="'+label+'"]');
    await trigger.click();
    await el(".xv-shell-menus .xv-menu-pop").waitFor();
    await trigger.click();
    assert.equal(await el(".xv-shell-menus .xv-menu-pop").count(),0);
  }
  await click("#xv-appbar-search-btn");
  await el(".xv-palette__input").fill("cockpit");
  assert.ok(await el(".xv-palette__item").count());
  await page.keyboard.press("Escape");
  await click("[data-workspace-copy]");
  await space("workspace-2").waitFor();
  assert.equal(await space("workspace-2").locator("[data-panel-id]").count(),5);
  await space("workspace-2").locator("canvas.xv-scene-canvas").waitFor();
  const saved=await read();
  assert.equal(Object.keys(saved.inner.windows).length,10);
  assert.ok(saved.extraWorkspaces.workspace);
  await tab("workspace").click();
  await space("workspace").waitFor();
  assert.equal(await space("workspace").locator("[data-panel-id]").count(),5);
  await click("[data-workspace-add]");
  await space("workspace-3").locator(".xv-blank-workspace").waitFor();
  await showSidebar(page, "panels");
  await click("[data-rail-type=raw]");
  assert.equal(await space("workspace-3").locator('[data-panel-type="raw"]').count(),1);
  await page.reload();
  await space("workspace-3").locator('[data-panel-type="raw"]').waitFor();
  await tab("workspace-2").click();
  await space("workspace-2").waitFor();
  const close=id=>tab(id).locator("..").locator(".mosaic-tab-close-button").click();
  await close("workspace-3");
  await el("[data-close-workspace]").waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await tab("workspace-3").count(),1);
  await close("workspace-3");
  await click("[data-confirm-close]");
  await tab("workspace-3").waitFor({state:"detached"});
  await page.keyboard.press("Control+z");
  await tab("workspace-3").waitFor();
  await page.keyboard.press("Control+Shift+z");
  await tab("workspace-3").waitFor({state:"detached"});
  // Drag a tab over its own content, then over another window's tab strip.
  const src=await tab("workspace-2").boundingBox();
  const target=await space("workspace-2").boundingBox();
  const other=await tab("layouts").boundingBox();
  await page.mouse.move(src.x+src.width/2,src.y+src.height/2);
  await page.mouse.down();
  for(const [x,y] of [[target.x+10,target.y+40],[other.x+5,other.y+10]]) {
    await page.mouse.move(x,y,{steps:8});
    await page.waitForTimeout(70);
    assert.equal(await el(".xv-dock-preview").count(),0);
  }
  await page.mouse.up();
  assert.equal(await tab("workspace").count(),1);
  await click('.mosaic-tab-bar:has([data-dock-tab-id="workspace"]) .xv-win-controls .xv-btn:last-child');
  await space("workspace").waitFor();
  await space("workspace-2").waitFor();
  assert.equal(await el("[data-xv-workspace]").count(),2);
  await space("workspace").locator("[data-panel-id]").first().click({position:{x:6,y:6}});
  assert.equal((await read()).activeWorkspace,"workspace");
  await page.reload();
  await space("workspace-2").waitFor();
  assert.equal(await el("[data-xv-workspace]").count(),2);
  await click('[data-panel-key="workspace"] > .xv-mosaic-window--workspace > .mosaic-window-toolbar .xv-win-controls button:last-child');
  await click("[data-confirm-close]");
  await space("workspace-2").waitFor({state:"detached"});
  assert.equal(await space("workspace").locator("[data-panel-id]").count(),5);
  assert.ok(await el('[data-panel-key=workspace] > .xv-mosaic-window--workspace > .mosaic-window-toolbar .xv-win-controls button:last-child').isDisabled());
  await click("[data-window-switch=timeline]");
  await page.reload();
  await space("workspace").waitFor();
  assert.equal(await el('[data-panel-key=timeline]').count(),0);
  await click("[data-window-switch=timeline]");
  await el('.xv-player__btn--primary').waitFor();
  for(const width of [320,390,650,720,970,1280]){
    await page.setViewportSize({width,height:768});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    assert.equal(await visibleButtons("[data-shell-menu]").count(),width<660?1:3);
    if (width===650) {
      await click('[data-shell-menu="all"]');
      const categories = await el(".xv-shell-menus .xv-menu-category").allTextContents();
      assert.deepEqual(categories.filter(label=>menuOrder.includes(label)),menuOrder);
      await page.keyboard.press("Escape");
    }
  }
  // Previously saved desktop splits must remain usable on a phone.
  await page.setViewportSize({width:1260,height:790});
  await click("[data-window-switch=layouts]");
  const dock=el("[data-demo-dock]");
  const wide=await dock.boundingBox();
  await page.setViewportSize({width:390,height:760});
  await page.waitForFunction(()=>document.querySelector("[data-demo-dock]")?.clientWidth>=175);
  await page.setViewportSize({width:1260,height:790});
  await page.waitForFunction(w=>Math.abs(document.querySelector("[data-demo-dock]").getBoundingClientRect().width-w)<1,wide.width);
  assert.deepEqual(errors,[]);
  console.log("OK single source menu, docks, independent workspaces, tab guards, undo, persistence and responsive header");
}finally{await browser.close()}
