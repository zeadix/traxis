// Both workspace modes use the same data, playback clock and layout handlers.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { skinIds } from "./lib/skins.mjs";

const browser = await chromium.launch();
const page = await browser.newPage({viewport:{width:1440,height:900}, locale:"zh-CN"});
const errors = [];
page.setDefaultTimeout(12000);
page.on("pageerror", err=>errors.push(err.message));
const url = new URL(process.env.APP_URL || "http://localhost:5183");
url.searchParams.set("pkg","/samples/drive");
// A desk can shadow the skin on .xv-app while :root still looks correct.
const checkPalette = async () => {
  const {skin, theme, desk, expected, actual} = await page.locator(".xv-desk").evaluate(el => {
    const root = document.documentElement;
    const keys = ["accent","accent-strong","accent-soft","accent-contrast","ok","warn","danger",
      ...Array.from({length:8}, (_,i) => "series-" + (i+1))];
    const palette = node => {
      const style = getComputedStyle(node);
      return Object.fromEntries(keys.map(key => [key, style.getPropertyValue("--xv-" + key).trim()]));
    };
    return {skin:root.dataset.skin, theme:root.dataset.theme, desk:el.dataset.desk,
      expected:palette(root), actual:palette(el)};
  });
  assert.ok(expected.accent);
  assert.deepEqual(actual, expected, [skin, theme, desk, "should inherit the skin palette"].join(" "));
};
const mode = async name => {
  await page.locator('[data-shell-menu="窗口"],[data-shell-menu="Window"]').click();
  await page.locator('[data-desk-switch="'+name+'"]').click();
  await page.locator('[data-desk="'+name+'"]').waitFor();
  await checkPalette();
  assert.equal(await page.locator(".xv-timeline").count(),1);
};
const pane = name=>page.locator('[data-panel-type="'+name+'"]').last();
const open = async name => {
  if (!await page.locator("[data-panel-dock]").isVisible())
    await page.locator('[data-window-switch="panels"]').click();
  await page.locator('[data-rail-type="'+name+'"]').click();
  await pane(name).waitFor();
  await page.locator('.xv-panel-kind--'+name+' .xv-panel-settings-btn').last().click();
  await page.locator('[data-editing="'+name+'"]').waitFor();
};
const drawer = page.locator(".xv-settings-drawer");
const original = ()=>page.locator("[data-panel-id]").evaluateAll(ns=>ns.map(n=>n.dataset.panelId).sort());
try {
  url.searchParams.set("lang","zh");
  await page.goto(url.href);
  await page.waitForSelector("canvas[data-plot]");
  const originalIds = await original();
  await mode("engineering");
  await page.waitForSelector(".xv-topic-group");
  await page.waitForSelector(".xv-wall [data-camera]");
  await page.waitForSelector("canvas[data-plot]");
  assert.equal(await page.locator(".xv-wall [data-camera]").count(),6);
  const tabs=page.locator(".xv-mosaic--inner .mosaic-tab-button");
  await tabs.first().focus();
  await page.keyboard.press("ArrowRight");
  await pane("raw").waitFor();
  await page.locator(".xv-mosaic--inner .mosaic-tab-toolbar-controls .xv-panel-settings-btn").click();
  await page.locator('[data-editing="raw"]').waitFor();
  await drawer.locator("button").first().click();
  await tabs.nth(1).focus();
  await page.keyboard.press("ArrowLeft");
  await pane("log").waitFor();
  const levels=pane("log").locator(".xv-seg button");
  await levels.nth(1).click();
  await levels.nth(2).click();
  assert.equal(await pane("log").locator('.xv-seg button[aria-pressed=true]').count(),2);
  await mode("focus");
  const cams=page.locator(".xv-wall [data-camera]");
  await cams.nth(5).waitFor();
  const key=await cams.nth(1).getAttribute("data-camera");
  await cams.nth(1).click();
  assert.equal(await page.locator(".xv-wall .is-main").getAttribute("data-camera"),key);
  await page.locator(".xv-panel-kind--wall .xv-panel-settings-btn").click();
  await drawer.waitFor();
  const bounds=await drawer.boundingBox();
  for(const type of ["wall","scene3d","plot"]){
    const rect=await pane(type).boundingBox();
    assert.ok(rect.y+rect.height<=bounds.y+1);
  }
  await drawer.locator("button").first().click();
  await mode("engineering");
  await pane("log").locator(".xv-seg button").first().waitFor();
  assert.equal(await pane("log").locator('.xv-seg button[aria-pressed=true]').count(),2);
  await mode("original");
  assert.deepEqual(await original(),originalIds);
  await page.locator('[data-window-switch="panels"]').click();
  const search=page.locator("[data-panel-dock] input[type=search]");
  await search.fill("Query");
  assert.equal(await page.locator(".xv-lib-row").count(),1);
  await search.fill("zzz_none");
  assert.equal(await page.locator(".xv-lib-row").count(),0);
  await page.keyboard.press("Escape");
  for(const name of ["query","states","trajectory","gauge"]) {
    await open(name);
    const select=drawer.locator("select").first();
    await select.selectOption("12");
    const inner=pane(name).locator("select").first();
    assert.equal(await inner.inputValue(),"12",name+" drawer → panel");
    await inner.selectOption("18");
    assert.equal(await select.inputValue(),"18",name+" panel → drawer");
    if(name==="query"){
      const csv=pane(name).getByRole("button",{name:"CSV"});
      await pane(name).getByRole("button",{name:"执行"}).click();
      await page.waitForFunction(()=>!document.querySelector('[data-panel-type="query"] button:nth-of-type(2)')?.disabled);
      assert.ok(await csv.isEnabled());
      await pane(name).locator("input").first().fill("objects_static == 99");
      assert.ok(await csv.isDisabled());
      assert.equal(await drawer.locator('input[type=text]').inputValue(),"objects_static == 99");
    }
  }
  await open("markdown");
  assert.equal(await drawer.locator("select option[value='12']").count(),0);
  await drawer.locator("textarea").fill("# panel test");
  await pane("markdown").locator("h2").waitFor();
  await open("audio");
  assert.equal(await drawer.locator('select option[value="12"]').count(),0);
  for (const skin of skinIds) {
    for (const theme of ["light","dark"]) {
      const lang=theme==="light"?"en":"zh";
      url.searchParams.set("skin",skin);
      url.searchParams.set("theme",theme);
      url.searchParams.set("lang",lang);
      await page.goto(url.href);
      await page.waitForSelector(".xv-rail");
      assert.equal(await page.locator("html").getAttribute("data-skin"),skin);
      assert.equal(await page.locator("html").getAttribute("data-theme"),theme);
      await checkPalette();
      await mode("engineering");
      await mode("focus");
      for(const width of [1600,1280,1024,850,760,420]){
        await page.setViewportSize({width,height:790});
        const overflow=await page.locator(".xv-header").evaluate(h=>h.scrollWidth-h.clientWidth);
        assert.ok(overflow<=1,skin+" "+theme+" "+width+" overflow "+overflow);
        await page.waitForFunction(()=>{
          const el = document.querySelector(".xv-player__btn--primary");
          if (!el) return false;
          const r=el.getBoundingClientRect();
          return r.left>=0 && r.right<=window.innerWidth && r.bottom<=window.innerHeight &&
            el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        });
        if (width===420) {
          await page.waitForFunction(()=>document.querySelector(".xv-wall")?.clientWidth>300);
          await page.locator(".xv-compact-speed").selectOption("2");
          await page.locator(".xv-compact-speed").selectOption("1");
        }
      }
      await page.setViewportSize({width:1440,height:900});
    }
  }
  // Start directly in a preset, close its drawer and play every feed on the same clock.
  for(const name of ["engineering", "focus"]) {
    url.searchParams.set("desk", name);
    await page.goto(url.href);
    await page.locator('[data-desk="'+name+'"]').waitFor();
    await checkPalette();
    if(name==="focus") assert.equal(await page.locator(".xv-wall .is-main").getAttribute("data-camera"),key);
    const wall = page.locator(".xv-panel-kind--wall .xv-panel-settings-btn");
    const paneWidth = (await pane("wall").boundingBox()).width;
    await wall.click();
    await drawer.waitFor();
    // Deselecting the panel keeps an empty settings window docked. Close the
    // window itself to restore the topic list and original panel dimensions.
    await page.locator('[data-window-switch="settings"][aria-pressed="true"]').click();
    await drawer.waitFor({state:"hidden"});
    if(name==="engineering") await page.waitForSelector(".xv-topic-group");
    assert.ok(Math.abs((await pane("wall").boundingBox()).width-paneWidth)<2);
    const frames = () => [...document.querySelectorAll(".xv-wall [data-camera] [data-pts-us]")].map(n=>Number(n.dataset.ptsUs));
    await page.waitForFunction(()=>document.querySelectorAll(".xv-wall [data-camera] [data-pts-us]").length===6);
    const start=await page.evaluate(frames);
    assert.ok(start.every(Number.isFinite));
    const toggle=page.locator(".xv-player__btn--primary");
    await toggle.click();
    await page.waitForFunction(before=>{
      const current=[...document.querySelectorAll(".xv-wall [data-camera] [data-pts-us]")];
      return current.length===6 && current.every((el,i)=>Number(el.dataset.ptsUs)-before[i]>=500000);
    },start);
    await toggle.click();
    assert.equal(await page.locator("[data-scene-backend]").count(),1);
    assert.equal(await page.locator(".xv-timeline").count(),1);
    console.log("OK",name,"6 feeds advanced", (await page.evaluate(frames)).map((x,i)=>Math.round((x-start[i])/1000)), "ms");
  }
  url.searchParams.set("layout","default");
  await page.goto(url.href);
  await page.locator('[data-desk="original"]').waitFor();
  assert.deepEqual(errors,[]);
  console.log("OK workbench presets, independent layouts, query ownership, binding, shortcuts,", skinIds.length*2, "appearances and header sizes");
} finally { await browser.close(); }
