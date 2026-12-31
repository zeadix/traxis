// Test the public header controls and a local, isolated WebSocket, without a ROS installation.
import assert from "node:assert/strict";
import { once } from "node:events";
import { chromium } from "playwright";
import { WebSocketServer } from "ws";
import { skinIds } from "./lib/skins.mjs";

const server = new WebSocketServer({host:"127.0.0.1",port:0});
await once(server,"listening");
const address = "ws://127.0.0.1:" + server.address().port;
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport:{width:1440,height:900}, locale:"zh-CN" });
  page.setDefaultTimeout(10000);
  const errors = [];
  let liveRequests = 0;
  page.on("request", request => {
    if (/\/LivePanel(?:-[\w-]+\.js|\.tsx)$/.test(new URL(request.url()).pathname)) ++liveRequests;
  });
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto((process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183") + "/?pkg=/samples/drive&lang=zh");
  const bar = page.locator("header.xv-appbar");
  const badge = bar.locator(".xv-status");
  const project = badge.locator("[data-source-name]");
  const location = badge.locator("[data-source-location]");
  const details = bar.locator("#xv-project-details");
  const source = bar.locator("#xv-open-menu");
  const pop = bar.locator("#xv-source-list");
  const form = bar.locator("#xv-address-form");
  const field = form.locator(".xv-header__source");
  const settings = bar.locator(".xv-look-toggle");
  const theme = bar.locator(".xv-theme-toggle");
  const language = bar.locator(".xv-theme-toggle + .xv-language > select.xv-language-select");
  const version = bar.locator(".xv-version-button");
  const gear = bar.locator(".xv-look");
  await bar.locator("#xv-appbar-search-btn").waitFor();
  await version.waitFor();
  await language.waitFor();
  assert.equal(await language.getAttribute("aria-label"),"界面语言");
  assert.equal(await language.inputValue(),"zh");
  assert.equal(await theme.getAttribute("aria-label"),"切换到深色主题");
  await settings.focus();
  await page.keyboard.press("Tab");
  assert.ok(await theme.evaluate(el=>el===document.activeElement));
  await page.keyboard.press("Enter");
  assert.equal(await theme.getAttribute("aria-label"),"切换到浅色主题");
  assert.ok(await gear.isHidden());
  await page.keyboard.press("Tab");
  assert.ok(await language.evaluate(el=>el===document.activeElement));
  await page.keyboard.press("Tab");
  assert.ok(await version.evaluate(el=>el===document.activeElement));
  await theme.click();
  assert.equal(await theme.getAttribute("title"),"切换到深色主题");
  assert.equal(await project.textContent(),"多路视频解码");
  assert.equal(await location.textContent(),"/samples/drive");
  assert.equal(await bar.locator("input:visible,select:visible").count(),1);
  assert.equal(await gear.locator("select:not([data-extension-skins])").count(),0);
  assert.equal(await bar.getByRole("button",{name:/^(播放|暂停)$/}).count(),0);
  const checkHeader = async width => {
    await page.setViewportSize({width,height:800});
    const layout = await bar.evaluate(el=>{
      const bounds = (q)=>el.querySelector(q).getBoundingClientRect();
      const toggle = bounds(".xv-theme-toggle");
      const picker = el.querySelector(".xv-language-select");
      const locale = picker.getBoundingClientRect();
      const globe = bounds(".xv-language > svg:first-child");
      // Even in the icon-only layout the select itself must receive the click.
      const clickable = globe.width>0 && locale.width>=24 && locale.height>=24 &&
        document.elementFromPoint(globe.left+globe.width/2,globe.top+globe.height/2)===picker;
      const badge = bounds("#xv-project-button");
      return {height:el.clientHeight, clickable, overlap:bounds("#xv-open-menu").right>badge.left ||
        badge.width<24 || badge.right>bounds("#xv-appbar-search-btn").left ||
        toggle.width < 24 || toggle.left < bounds(".xv-look-toggle").right ||
        toggle.right > locale.left || locale.right > bounds(".xv-version-button").left,
        right:innerWidth-bounds(".xv-version-button").right,overflow:el.scrollWidth-el.clientWidth};
    });
    assert.ok(layout.height>=43 && layout.height<=44 && layout.clickable && !layout.overlap && layout.right>=0 && layout.right<=16 &&
      layout.overflow<=1,JSON.stringify({width,layout}));
  };
  await language.selectOption("en");
  assert.ok(await gear.isHidden());
  assert.equal(await theme.getAttribute("aria-label"),"Switch to the dark theme");
  assert.equal(await project.textContent(),"Multi-stream video decoding");
  for (const width of [1201,1200,1081,976,921,660,541,540,481,390,381,371,320]) await checkHeader(width);
  await language.selectOption("zh");
  assert.equal(await language.getAttribute("aria-label"),"界面语言");
  for(const width of [1920,1366,1024,920,736,660,640,390,320]) {
    await checkHeader(width);
    await badge.click();
    await details.waitFor();
    assert.ok((await details.innerText()).includes("/samples/drive"));
    assert.equal(await source.getAttribute("aria-expanded"), "false");
    const box = await details.boundingBox();
    assert.ok(box.x>=0 && box.x+box.width<=width);
    await page.keyboard.press("Escape");
    assert.ok(await badge.evaluate(el=>el===document.activeElement));
    await source.click();
    await pop.waitFor();
    const menu = await pop.boundingBox();
    const button = await source.boundingBox();
    assert.ok(Math.abs(menu.x-Math.min(button.x, width-menu.width-8))<=1, "Open menu follows its button at "+width);
    await pop.locator("[data-open-url]").click();
    assert.equal(await field.inputValue(),"/samples/drive");
    assert.ok(await field.evaluate(el=>el===document.activeElement));
    await page.keyboard.press("Escape");
    assert.ok(await source.evaluate(el=>el===document.activeElement));
    await settings.click();
    assert.equal(await gear.locator("[role=radio]:visible").count(),skinIds.length);
    await gear.locator("[role=radiogroup]").waitFor();
    assert.ok(await language.isVisible());
    await source.click();
    await gear.waitFor({state:"hidden"});
    await page.keyboard.press("Escape");
  }
  await page.setViewportSize({width:1440,height:900});
  await source.click();
  await page.keyboard.press("ArrowDown");
  assert.ok(await pop.evaluate(el=>el.contains(document.activeElement)));
  await bar.locator('[data-shell-menu="工具"]').click();
  await pop.waitFor({state:"hidden"});
  await source.click();
  await bar.locator(".xv-menu-pop").waitFor({state:"hidden"});
  await pop.locator("[data-open-live]").click();
  assert.equal(await form.locator("option").count(),4);
  assert.equal(await field.getAttribute("placeholder"),"ws://host:9090");
  // Changing the draft protocol must not mark the active file disconnected.
  await form.locator("select").selectOption("foxglove");
  assert.equal(await field.getAttribute("placeholder"),"ws://host:8765");
  assert.equal(await project.textContent(),"多路视频解码");
  assert.equal(await location.textContent(),"/samples/drive");
  await form.locator("select").selectOption("rosbridge");
  assert.equal(liveRequests, 0, "Opening a recording should not download the live protocols");
  await field.fill(address);
  await form.getByRole("button",{name:"连接",exact:true}).click();
  await form.waitFor({state:"hidden"});
  await page.locator(".xv-live-console [data-live-state=open]").filter({hasText:"已连接"}).waitFor();
  assert.equal(liveRequests, 1, "The initial connection survives the lazy load");
  assert.match(await badge.innerText(),/已连接/);
  assert.equal(await project.textContent(),"rosbridge");
  assert.equal(await location.textContent(),address);
  const disconnected = once([...server.clients][0],"close");
  await source.click();
  await pop.locator("[data-disconnect-live]").click();
  await Promise.race([disconnected,page.waitForTimeout(4000)]);
  assert.equal(server.clients.size,0);
  await badge.getByText("多路视频解码",{exact:true}).waitFor();
  assert.equal(await location.textContent(),"/samples/drive");
  // A connection started inside the live window has its own submitted endpoint.
  const live = page.locator(".xv-live-console");
  const endpoint = live.locator('input[placeholder^="ws://"]');
  await endpoint.fill(address+"/bridge?token=private-test");
  await live.getByRole("button",{name:"重新连接",exact:true}).click();
  await live.locator("[data-live-state=open]").waitFor();
  await endpoint.fill("ws://example.invalid:9999/draft");
  assert.equal(await location.textContent(),address+"/bridge");
  assert.doesNotMatch(await badge.evaluate(el=>el.outerHTML),/private-test|draft/);
  await badge.click();
  assert.ok((await details.innerText()).includes(address+"/bridge"));
  assert.doesNotMatch(await details.innerText(),/private-test|draft/);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {value:{writeText:async value => {window.testCopied = value;}}});
  });
  await details.getByRole("button", {name:"复制", exact:true}).click();
  assert.equal(await page.evaluate(()=>window.testCopied),address+"/bridge");
  await page.keyboard.press("Escape");
  await live.getByRole("button",{name:"断开",exact:true}).click();
  await badge.getByText("多路视频解码",{exact:true}).waitFor();
  await source.click();
  assert.equal(await bar.locator(".xv-compare-entry").count(),0);
  await pop.locator("[data-open-compare]").click();
  await bar.locator(".xv-compare-entry").getByRole("textbox",{name:"对比包 URL（B）"}).waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await bar.locator(".xv-compare-entry").count(),0);
  const url = new URL(page.url());
  const remote = url.origin+"/samples/drive";
  url.searchParams.set("pkg", remote);
  await page.goto(url.href);
  await project.filter({hasText:/^drive$/}).waitFor();
  assert.equal(await location.textContent(), remote);
  assert.deepEqual(errors,[]);
  console.log("OK responsive header, menu alignment, keyboard focus, sanitized project details, copy, reconnect and comparison");
} finally {
  await browser.close();
  for(const peer of server.clients) peer.terminate();
  server.close();
}
