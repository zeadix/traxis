// Layouts must remain navigable at narrow widths and across all eight palettes.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { skinIds } from "./lib/skins.mjs";

const base = new URL(process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183");
const browser = await chromium.launch();
try {
  const page = await browser.newPage({locale:"zh-CN"});
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const gallery=page.locator("dialog[data-launch]");
  const dock=page.locator("[data-demo-dock]");
  const dockParts="nav,.xv-demo-scroll,[data-demo-layout],[data-dock-form],[role=group],[role=group] button,footer";
  const fit=async (root,selector)=>{
    for(const [width,height] of [[1400,860],[390,750]]){
      await page.setViewportSize({width,height});
      await root.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      const clipped=await root.evaluate((container,selector)=>
        [container,...container.querySelectorAll(selector)].filter(el=>el.scrollWidth>el.clientWidth+1)
          .map(el=>[el.className,el.scrollWidth,el.clientWidth]),selector);
      assert.deepEqual(clipped,[],String(width));
    }
    await page.setViewportSize({width:1400,height:860});
  };
  for(const skin of skinIds)for(const theme of ["light","dark"]){
    const lang=theme==="light"?"zh":"en";
    await page.goto(new URL("?lang="+lang+"&skin="+skin+"&theme="+theme,base).href);
    await gallery.waitFor();
    assert.equal(await page.locator("html").getAttribute("data-theme"),theme);
    assert.equal(await page.locator("html").getAttribute("data-skin"),skin);
    assert.equal(await gallery.locator(".xv-launch-card").first().evaluate(el=>getComputedStyle(el).borderRadius),"0px");
    await fit(gallery,".xv-launch-gallery-body,main,.xv-launch-card,footer");
    await gallery.locator("[data-launch-manual]").click();
    await page.locator("[data-xv-workspace]").waitFor();
    await page.keyboard.press("Control+Shift+k");
    await dock.locator("[data-layout-search]:focus").waitFor();
    assert.equal(await page.locator("dialog[open],[data-layout-library]").count(),0);
    assert.deepEqual(await dock.locator("[data-demo-tab]").allTextContents(),
      lang==="zh"?["我的布局","示例布局","自动"]:["My layouts","Example layouts","Auto"]);
    assert.equal(await dock.locator("[data-layout-tab=user]").getAttribute("aria-pressed"),"true");
    await dock.locator("[data-layout-tab=sample]").click();
    await dock.locator('[data-demo-layout="project:parking"]').waitFor();
    await fit(dock,dockParts);
    await dock.locator("[data-layout-transfer]").click();
    await dock.getByRole("group").getByRole("button").first().waitFor();
    await fit(dock,dockParts);
    await dock.locator("[data-layout-save]").click();
    assert.equal(await dock.locator("[data-layout-transfer]").getAttribute("aria-expanded"),"false");
    const name="demo"+skin+theme+"x".repeat(60);
    await dock.locator("[data-dock-form] input").fill(name);
    await fit(dock,dockParts);
    await dock.locator("[data-dock-form] button[type=submit]").click();
    await dock.locator('[data-demo-layout="local:'+name+'"]').waitFor();
    assert.equal(await dock.locator("[data-layout-tab=user]").getAttribute("aria-pressed"),"true");
    await fit(dock,dockParts);
    console.log("PASS start page and layout dock",skin,theme,lang);
  }
  assert.deepEqual(errors,[]);
}finally{await browser.close();}
