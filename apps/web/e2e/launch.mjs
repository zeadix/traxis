/** Start page, topic matching and reversible layout switching with public fixtures. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const base = new URL(process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183");
const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport:{width:1440,height:900},locale:"zh-CN"});
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  let reads = 0;
  page.on("request", r => {
    const path=new URL(r.url()).pathname;
    if (path.startsWith("/samples/drive/") || /\/stream-(light|standard|smooth|stress)\.xvp$/.test(path)) reads++;
  });
  // A source link or desktop launch must never flash the modal, even during loading.
  await page.addInitScript(() => {
    window.sawLaunch = false;
    window.blankFetches = [];
    const fetch = window.fetch;
    window.fetch = (input, ...args) => {
      if (String(input).startsWith("mem:blank")) window.blankFetches.push(String(input));
      return fetch(input,...args);
    };
    const observer = new MutationObserver(() => {
      if (document.querySelector("dialog[data-launch][open]")) {
        window.sawLaunch = true;
        observer.disconnect();
      }
    });
    observer.observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:["open"]});
  });
  const launch = page.locator("dialog[data-launch]");
  const gallery = page.locator("dialog[data-launch=gallery]");
  const dock = page.locator("[data-demo-dock]");
  const search = dock.locator("[data-layout-search]");
  const skip = gallery.locator("[data-launch-skip]");
  const brand = page.locator("[data-launch-home]");
  const project = id => dock.locator(`[data-demo-layout="project:${id}"]`);
  const closed = () => launch.waitFor({state:"hidden"});
  async function focusLayouts() {
    await page.keyboard.press("Control+Shift+k");
    await dock.locator("[data-layout-search]:focus").waitFor();
    assert.equal(await dock.count(),1);
    assert.equal(await page.locator("dialog[open],[data-layout-library]").count(),0);
  }
  const workspace = page.locator("[data-xv-workspace]");
  const sidebar = id => page.locator(`[data-panel-key="${id}"]`);
  async function checkBlankSidebar() {
    await sidebar("panels").locator("[data-panel-dock]").waitFor();
    await sidebar("layouts").locator("[data-demo-dock]").waitFor();
    const tabs=page.locator('[data-dock-tabs]:has([data-dock-tab-id="panels"])');
    const [panels,layouts,center]=await Promise.all([tabs,sidebar("layouts"),workspace].map(el=>el.boundingBox()));
    assert.ok(panels && layouts && center);
    assert.ok(panels.x+panels.width<=layouts.x+1 && layouts.x+layouts.width<=center.x+1);
    assert.ok(Math.abs(panels.y-layouts.y)<=1);
    assert.deepEqual(await tabs.locator("[data-dock-tab-id]").evaluateAll(nodes=>nodes.map(n=>n.dataset.dockTabId)),["panels","topics"]);
    await tabs.locator('[data-dock-tab-id="topics"]').click();
    await sidebar("topics").getByText("没有匹配的话题", {exact:true}).waitFor();
    assert.equal(await sidebar("topics").locator("[data-xv-topic-row]").count(),0);
    assert.ok(await sidebar("layouts").isVisible());
    await tabs.locator('[data-dock-tab-id="panels"]').click();
  }
  const map = page.locator('[data-panel-type="map"] [data-map-state="ready"]');
  const layout = () => page.evaluate(() =>
    JSON.parse(localStorage.getItem("xv-layout:/samples/drive") ?? "null")?.inner);
  async function start() {
    await page.goto(base.href);
    await gallery.waitFor();
  }

  await start();
  assert.equal(await page.title(), "traxis");
  const skinMode = await page.locator("html").getAttribute("data-theme") ?? "light";
  for (const owner of [gallery.locator(".xv-header__brand"), brand]) {
    const image = owner.locator("img:visible");
    assert.equal(await image.count(), 1);
    assert.equal(await image.getAttribute("alt"), "traxis");
    assert.equal(await image.getAttribute("class"), "xv-brand-" + skinMode);
    await image.evaluate(img => img.decode());
  }
  assert.equal(await gallery.locator("[data-launch-project],[data-tpl]").count(),0);
  const sampleIds = () => gallery.locator("[data-sample-id]").evaluateAll(nodes=>nodes.map(n=>n.dataset.sampleId));
  const robots=["quadruped","wheel-leg","tracked","hexapod","bimanual","mobile-pick","quad-load","biped"];
  const scenarios=["tracking","regression","streaming","faults","sequence","gps-recovery","protocols","acoustics"];
  const demos = [
    ...scenarios,
    "aeb","regen","force","can","omni","steering","motorcycle","apa","havp","highway-noa","urban-noa","takeover","lidar","fusion",
    "drive","arm","amr","grasp","humanoid","misc-ros2",...robots,
    "quad-flight","fixed-wing","usv","harbor-ais","gust-flight","shoal",
    "misc-ros2-bundle","markers-ros2","images-ros2","simple-ros1","simple-ros2",
  ];
  assert.deepEqual(await sampleIds(),demos);
  assert.equal(await gallery.locator("[data-launch-previous],[data-launch-next]").count(),0);
  const covers=gallery.locator(".xv-launch-card svg.xv-device-preview");
  assert.equal(await covers.count(),demos.length);
  assert.equal(await covers.evaluateAll((nodes,n)=>new Set(nodes.slice(n,n+9).map(el=>el.innerHTML)).size,scenarios.length),9);
  const shots=gallery.locator(".xv-launch-card img.xv-project-cover");
  assert.equal(await shots.count(),demos.length);
  assert.equal(await shots.evaluateAll(images=>new Set(images.filter(img=>img.loading==="lazy").map(img=>img.src)).size),demos.length);
  const visibleShot=async shot=>{
    await shot.evaluate(img=>img.decode());
    assert.ok(await shot.isVisible());
  };
  await visibleShot(shots.first());
  const level=gallery.locator("[data-stream-level]");
  for (const profile of ["standard","light","smooth","stress","standard"]) {
    await level.selectOption(profile);
    if(profile==="smooth") assert.match(await gallery.locator("[data-sample-id=streaming]").innerText(),/30 FPS · LiDAR 10 Hz/);
    assert.equal(await gallery.locator("[data-sample-id=streaming]").getAttribute("data-launch-sample"),"/showcase/stream-"+profile+".xvp");
  }
  const badge = id => gallery.locator('[data-sample-id="'+id+'"] .xv-sample-art > span').last().innerText();
  for (const id of ["misc-ros2","markers-ros2","images-ros2"]) assert.equal(await badge(id),"静态样本");
  assert.equal(await badge("misc-ros2-bundle"),"XVP · 静态样本");
  for (const id of ["simple-ros1","simple-ros2"]) assert.equal(await badge(id),"00:01");
  const results=gallery.locator(".xv-launch-results");
  const headingY=await gallery.locator(".xv-launch-heading").evaluate(el=>el.getBoundingClientRect().top);
  await gallery.locator("[data-sample-id=simple-ros2]").scrollIntoViewIfNeeded();
  await visibleShot(shots.last());
  assert.ok(await results.evaluate(el=>el.scrollTop>0));
  assert.equal(await gallery.locator(".xv-launch-heading").evaluate(el=>el.getBoundingClientRect().top),headingY);
  const sampleSearch=gallery.locator("[data-launch-search]");
  for (const [query,id] of [["PoseStamped","simple-ros1"],[" 摩 托 ","motorcycle"],["MoTorBike","motorcycle"],["偏载","quad-load"],["  BiPED  ","biped"],["侧风","gust-flight"],["浅滩","shoal"]]) {
    await sampleSearch.fill(query);
    assert.deepEqual(await sampleIds(),[id]);
    assert.equal(await gallery.locator(".xv-device-preview").count(),1);
  }
  for (const q of ["  点 云  ", "LiDAR", "point cloud", "Punktwolke", "nuage de points", "点群"]) {
    await sampleSearch.fill(q);
    assert.deepEqual(await sampleIds(),["tracking","regression","streaming","faults","lidar","fusion","drive"]);
  }
  await sampleSearch.fill("PointCloud2");
  assert.deepEqual(await sampleIds(),["drive"]);
  await sampleSearch.fill("  ca N  ");
  assert.deepEqual(await sampleIds(),["protocols","can"]);
  await sampleSearch.fill("  GPS  ");
  assert.deepEqual(await sampleIds(),["tracking","faults","gps-recovery"]);
  await sampleSearch.fill("  LIFECYCLE ");
  assert.deepEqual(await sampleIds(),["tracking"]);
  await sampleSearch.fill("  电 芯  ");
  assert.deepEqual(await sampleIds(),["regen"]);
  await sampleSearch.fill("nonexistent-project");
  assert.deepEqual(await sampleIds(),[]);
  await gallery.locator("[data-launch-clear]").click();
  assert.deepEqual(await sampleIds(),demos);
  await gallery.locator("[data-launch-filter=energy]").click();
  assert.deepEqual(await sampleIds(),["regen"]);
  await gallery.locator("[data-launch-filter=robot]").click();
  assert.deepEqual(await sampleIds(),["acoustics","force","omni","arm","amr","grasp","humanoid",...robots]);
  await gallery.locator("[data-launch-filter=all]").click();
  assert.equal(await results.evaluate(el=>el.scrollTop),0);
  await gallery.locator("[data-launch-url]").click();
  const address = page.locator("[data-launch-address]");
  await address.fill("file:///invalid.xvp");
  await address.press("Enter");
  await page.locator("dialog[data-launch-picker] [role=alert]").waitFor();
  await address.press("Escape");
  await address.waitFor({state:"hidden"});
  assert.ok(await gallery.isVisible());
  assert.equal(reads,0,"Opening the gallery must not preload a sample");

  // The shortcut reveals the dock and focuses it even when it is already open.
  await gallery.locator("[data-sample-id=drive]").click();
  await workspace.waitFor();
  await closed();
  await focusLayouts();
  await page.locator('.xv-tile-frame[data-panel-key=workspace] [aria-label="最大化面板"]').first().click();
  await dock.waitFor({state:"hidden"});
  await focusLayouts();
  await dock.locator("[data-layout-tab=sample]").click();
  await dock.locator('[data-demo-layout="gallery:minimal-drive"]').waitFor();
  assert.equal(await dock.locator('[data-demo-layout^="project:"] > .xv-layout-preview').count(),10);
  const rows = dock.locator("[data-demo-layout]");
  const ids = await rows.evaluateAll(entries=>entries.map(entry=>entry.dataset.demoLayout));
  assert.equal(new Set(ids).size,ids.length,"A layout should only appear once in the list");
  for (const id of ["template:video","template:remote","template:minimal","template:ros1","template:ros2",
    "gallery:drive-review","gallery:minimal-drive"]) assert.ok(ids.includes(id),id);
  assert.equal(await rows.locator(":scope > .xv-layout-preview").count(),await rows.count());
  assert.equal(await project("gps").locator("[data-panel-preview=map]").count(),1);
  assert.equal(await project("arm").locator("[data-stack=true]").count(),1);
  assert.ok(await rows.evaluateAll(cards=>cards.every(c=>c.scrollHeight<=c.clientHeight+1)));
  await project("gps").click();
  await map.waitFor();
  const gps = await layout();
  const binding = Object.values(gps.windows).find(w => w.type === "map");
  assert.equal(binding.settings.mapPrimary.topic,"/vehicle/gps/fix");
  assert.ok(reads > 0);

  // Moving the search cursor must not apply a layout. Escape clears the search in place.
  await focusLayouts();
  assert.equal(await project("gps").getAttribute("aria-pressed"),"true");
  const cursor = dock.locator("[data-demo-layout][data-highlighted=true]");
  await search.press("ArrowDown");
  const down = await cursor.getAttribute("data-demo-layout");
  await search.press("ArrowUp");
  assert.notEqual(await cursor.getAttribute("data-demo-layout"),down);
  assert.equal(await project("gps").getAttribute("aria-pressed"),"true");
  await search.fill("zzzzzzz");
  assert.equal(await rows.count(),0);
  await search.press("Escape");
  assert.equal(await search.inputValue(),"");
  assert.ok(await project("gps").isVisible());
  assert.deepEqual(await layout(),gps);
  await focusLayouts();
  await search.fill("  pArKiNg  ");
  assert.equal(await cursor.getAttribute("data-demo-layout"),"project:parking");
  assert.equal(await project("parking").getAttribute("aria-pressed"),"false");
  await search.press("Enter");
  await page.locator('[data-panel-type="wall"]').waitFor();
  assert.notDeepEqual(await layout(),gps);
  if (await dock.locator("[data-layout-search]:focus").count()) await search.press("Escape");
  await page.keyboard.press("Control+z");
  await map.waitFor();
  assert.deepEqual(await layout(),gps);

  await start();
  await gallery.locator("[data-launch-recent]").first().click();
  await workspace.waitFor();
  await closed();
  await map.waitFor();
  assert.deepEqual(await layout(),gps);
  console.log("OK gallery, matching, GPS binding, quick switch, undo and recent layout");

  await start();
  await skip.check();
  await page.keyboard.press("Escape");
  await closed();
  await start();
  assert.ok(!await skip.isChecked());
  const empty = gallery.getByRole("button",{name:"进入空工作区",exact:true});
  await empty.press("Enter");
  await closed();
  await workspace.waitFor();
  await checkBlankSidebar();
  assert.equal(await workspace.locator("[data-panel-id]").count(),0);
  assert.equal(await page.locator(".xv-player__btn--primary").count(),0);
  assert.equal(await page.locator(".xv-statusbar__stat").count(),0);
  assert.deepEqual(await page.evaluate(() => window.blankFetches),[]);
  await workspace.locator(".xv-blank-workspace").getByRole("button",{name:"添加面板"}).click();
  await page.locator(".xv-panel-library").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("button",{name:"窗口",exact:true}).click();
  await page.locator(".xv-shell-menus").getByRole("button",{name:"启动页",exact:true}).click();
  await skip.check();
  await gallery.locator("[data-launch-confirm]").click();
  await page.reload();
  await page.locator(".xv-blank-workspace").waitFor();
  await checkBlankSidebar();
  assert.equal(await page.locator("[data-xv-quickstart]").count(),0);
  assert.equal(await page.evaluate(() => window.sawLaunch),false);
  await brand.click();
  assert.ok(await skip.isChecked());
  await skip.uncheck();
  await gallery.locator("[data-launch-confirm]").click();
  await gallery.locator("[data-sample-id=aeb]").click();
  await page.locator('[data-panel-type="demoCockpit"]').waitFor();
  await page.locator('[data-dock-tab-id="layouts"]').waitFor();
  assert.equal(await sidebar("topics").count(),0,"A loaded project keeps its tabbed sidebar");
  await start();
  await gallery.locator("[data-launch-live]").click();
  await closed();
  await page.waitForFunction(() => document.activeElement?.matches(".xv-header__source") &&
    document.activeElement.value.startsWith("ws:"));

  await page.goto(new URL("?sample=arm&lang=zh",base).href);
  await page.locator('[data-panel-type="joints"]').waitFor();
  assert.equal(await page.evaluate(() => window.sawLaunch),false);
  await page.goto(new URL("?sample=arm&rev=unknown&t=2&lang=zh",base).href);
  await page.getByText(/未找到指定示例或版本/).first().waitFor();
  await workspace.locator(".xv-blank-workspace").waitFor();
  assert.equal(await workspace.count(),1);
  assert.equal(await workspace.locator("[data-panel-type]").count(),0);
  assert.deepEqual(await page.evaluate(() => window.blankFetches),[]);
  await page.goto(new URL("?pkg=/samples/drive&sample=arm&lang=en",base).href);
  await map.waitFor();
  assert.equal(await page.evaluate(() => window.sawLaunch),false);
  assert.deepEqual(await layout(),gps);
  await page.keyboard.press("Control+k");
  const command = page.locator(".xv-palette__input");
  await command.fill("Layouts");
  await page.getByRole("option",{name:/Open window · Layouts/}).click();
  await dock.locator("[data-layout-search]:focus").waitFor();
  assert.equal(await dock.count(),1);
  assert.equal(await page.locator("dialog[open],[data-layout-library]").count(),0);
  await search.press("Escape");
  assert.ok(await dock.isVisible());
  assert.equal(await dock.locator("[data-layout-search]:focus").count(),0);
  await page.keyboard.press("Control+k");
  await command.fill("Start page");
  await command.press("Enter");
  await gallery.waitFor();
  assert.doesNotMatch(await gallery.innerText(),/[\u4e00-\u9fff]/);
  console.log("OK blank sidebar, confirmed preference, sample layout, source link and English palette");

  const recording = readFileSync(new URL("../public/convert-fixture.mcap",import.meta.url));
  // Keep interception active across both navigations, including the keyboard shortcut.
  let pickerCount = 0;
  page.on("filechooser", () => { pickerCount++; });
  async function choose(action) {
    const [picker] = await Promise.all([page.waitForEvent("filechooser"),action()]);
    await picker.setFiles({name:"fixture.mcap",mimeType:"application/octet-stream",buffer:recording});
  }
  await start();
  await choose(() => gallery.locator("[data-launch-file]").click());
  await closed();
  await workspace.waitFor();
  await start();
  await choose(() => page.keyboard.press("Control+o"));
  assert.equal(pickerCount, 2);
  await workspace.waitFor();
  assert.equal(await launch.count(),0);
  await start();
  await page.evaluate(bytes => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([Uint8Array.from(bytes)],"dropped.mcap"));
    window.dispatchEvent(new DragEvent("drop",{dataTransfer,cancelable:true}));
  },Array.from(recording));
  await workspace.waitFor();
  assert.equal(await launch.count(),0);

  // Simulate the asynchronous file association handshake without touching desktop files.
  await page.addInitScript(() => {
    const pending = new Promise(resolve => { window.releasePath = resolve; });
    window.__TAURI_INTERNALS__ = {
      invoke:async cmd => cmd === "take_open_path" ? pending : null,
      transformCallback:() => 1,unregisterCallback:() => {},
    };
  });
  await page.goto(base.href);
  await brand.waitFor();
  await page.evaluate(() => window.releasePath(location.origin+"/samples/drive"));
  await workspace.waitFor();
  assert.equal(await page.evaluate(() => window.sawLaunch),false);
  await page.goto(base.href);
  await brand.waitFor();
  assert.equal(await page.evaluate(() => window.sawLaunch),false);
  await page.evaluate(() => window.releasePath(null));
  await gallery.locator("[data-launch-directory]").waitFor();
  await gallery.locator("[data-launch-filter=robot]").click();
  await gallery.locator("[data-sample-id=arm]").click();
  await workspace.waitFor();
  await page.locator('[data-panel-type="scene3d"]').first().waitFor();
  assert.deepEqual(errors,[]);
  console.log("OK source picker, direct Ctrl+O, drop and desktop startup handshake");
} finally {
  await browser.close();
}
