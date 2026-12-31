/** Catalog tutorials are transient previews. Exercise the real viewer and the complete ID catalog. */
import { showSidebar } from "./lib/sidebar.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright";
const base = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const browser = await chromium.launch({args:["--enable-unsafe-swiftshader"]});
try {
  const page = await browser.newPage({ viewport:{width:1366,height:768} });
  page.setDefaultTimeout(18000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const at = selector => page.locator(selector);
  const go = query => page.goto(new URL("?" + query,base).href);
  const guide = id => at('[data-panel-guide="'+id+'"]:visible');
  const selected = id => at('.is-selected [data-panel-type="'+id+'"]');
  const saved = () => page.evaluate(()=>localStorage.getItem("xv-layout:/samples/aeb"));
  await page.context().route("**/guide/panels/**", r => r.fulfill({contentType:"text/html",body:"Manual"}));
  await go("sample=fusion&t=14&panel=wall&lang=zh");
  await selected("wall").waitFor();
  assert.equal(await at('[data-panel-type="wall"]').count(),1);
  await at('[data-panel-key="wall"]:focus').waitFor();
  await at('[data-camera] [data-log-ns="14000000000"]').first().waitFor();
  const link = guide("wall");
  assert.equal(await link.getAttribute("rel"), "noopener noreferrer");
  assert.match(await link.getAttribute("title"), /教程/);
  await link.focus();
  const [popup] = await Promise.all([page.waitForEvent("popup"), page.keyboard.press("Enter")]);
  assert.match(popup.url(), /\/zh\/guide\/panels\/wall\.html\?v=\d+\.\d+\.\d+/);
  await popup.close();
  // Enumerate the actual catalog and all public layouts, including empty bindings.
  const summary = await page.evaluate(async () => {
    const {demoIds} = await import("/src/telemetry/projects.ts");
    const {initialDemoLayout} = await import("/src/telemetry/layouts.ts");
    const {tutorialLayout} = await import("/src/layout/tutorialLayout.ts");
    const {buildPanelLibrary,guideTitle} = await import("/src/layout/panelLibrary.ts");
    const {visibleLeaves} = await import("/src/replaySession.ts");
    const {PROJECTS} = await import("/src/layout/layouts.ts");
    const {TEMPLATE_DEFS} = await import("/src/panels/registry.ts");
    const general = [
      ...PROJECTS.map(id=>"project:"+id),
      ...TEMPLATE_DEFS.filter(t=>t.id==="remote" || !PROJECTS.includes(t.id)).map(t=>"template:"+t.id)
    ];
    const seen = new Set(), failures = [];
    let count = 0;
    for (const project of demoIds) {
      const base = initialDemoLayout(project,[]);
      const library = buildPanelLibrary(project,[]);
      const apply = (panel, layout=null, tracks=[0]) => tutorialLayout({panel,layout},base,project,[],tracks,library);
      for (const {type,tool} of library) {
        const id = type || tool;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const {layout, selected, unavailable} = apply(id);
        const visible = type ? layout.inner.windows[selected]?.type === type && visibleLeaves(layout.inner.tree).includes(selected)
          : visibleLeaves(layout.outerTree).includes(tool);
        if (!guideTitle(id) || !visible || unavailable) failures.push(id);
      }
      for (const id of ["demo:"+project+":0","demo:"+project+":1",...general.splice(0)]) {
        const result = apply(null,id);
        if (result.unavailable || result.layout.layoutEntry !== id) failures.push(id);
        count++;
      }
      for (const id of ["extension","__proto__","settings","ext:unsafe","../panel","video"]) {
        if (!apply(id,null,[]).unavailable) failures.push(id);
      }
      if (!apply(null,"template:fake").unavailable) failures.push("unexpected template");
    }
    const base = initialDemoLayout("aeb",[]);
    const tablePreview = channels => {
      const result = tutorialLayout({panel:"table",layout:null},base,"aeb",channels,[],buildPanelLibrary("aeb",[]));
      return result.layout.inner.windows[result.selected].bindId;
    };
    const nonJson = [
      {id:1,topic:"/camera",kind:"image",encoding:"json"},
      {id:2,topic:"/other",encoding:"protobuf",paths:["speed_kph"]},
    ];
    if (tablePreview([])!==null || tablePreview(nonJson)!==null) failures.push("unsupported table source");
    if (tablePreview([...nonJson,{id:3,topic:"/metrics",encoding:"json",paths:["speed_kph"]}])!==3)
      failures.push("table signal");
    base.inner = {version:1, tree:{type:"tabs",tabs:["a","b"],activeTabIndex:0},
      windows:{a:{id:"a",type:"plot",bindId:null},b:{id:"b",type:"raw",bindId:null}}};
    const result = tutorialLayout({panel:"raw",layout:null},base,"aeb",[],[],buildPanelLibrary("aeb",[]));
    if (result.selected!=="b" || result.layout.inner.tree.activeTabIndex!==1 || base.inner.tree.activeTabIndex!==0)
      failures.push("tab focus");
    return {count,seen:seen.size,failures};
  });
  assert.deepEqual(summary, {count:71,seen:81,failures:[]});

  await go("sample=aeb&lang=zh");
  await guide("scene3d").waitFor();
  await page.waitForFunction(()=>localStorage.getItem("xv-layout:/samples/aeb"));
  const draft = await saved();
  await go("sample=aeb&panel=table&t=19.6&lang=zh");
  await selected("table").locator(".xv-tree-row").first().waitFor();
  assert.match(await selected("table").innerText(), /speed_kph/);
  assert.equal(await saved(),draft);
  await go("sample=aeb&panel=raw&lang=de");
  await selected("raw").waitFor();
  assert.match(await guide("raw").getAttribute("title"), /Anleitung/);
  assert.equal(await saved(),draft);
  await at("[data-launch-home]").click();
  await at('dialog[data-launch=gallery] [data-launch-recent]').first().click();
  await guide("scene3d").waitFor();
  assert.equal(await guide("raw").count(),0);
  assert.equal(await saved(),draft);
  await go("sample=aeb&layout=demo:aeb:1&lang=fr");
  await showSidebar(page, "layouts");
  await at('[data-demo-layout="demo:aeb:1"][aria-pressed=true]').waitFor();
  assert.match(await guide("scene3d").getAttribute("title"), /guide/);
  await go("sample=aeb&panel=tf&lang=ja");
  await guide("tf").waitFor();
  assert.match(await guide("tf").getAttribute("title"), /使い方/);
  await go("sample=aeb&lang=en&panel=video");
  await at(".xv-toast").filter({hasText:"does not support"}).waitFor();
  assert.equal(await guide("video").count(),0);
  assert.equal(await saved(),draft);
  await go("sample=omni&lang=zh&panel=raw");
  await selected("raw").waitFor();
  await at('.is-selected button[aria-label="关闭面板"]').click();
  await selected("raw").waitFor({state:"detached"});
  assert.equal(await guide("raw").count(),0);
  // No native process is started here. Simulate the desktop bridge including
  // a missing system browser and check that only a manual link gets copied.
  await page.addInitScript(() => {
    window.guides = [];
    window.__TAURI_INTERNALS__ = {
      invoke:async (cmd,params) => {
        if (cmd === "open_panel_guide") {
          window.guides.push(params);
          if (window.guides.length > 1) throw Error("No handler");
        }
        return null;
      },
      transformCallback:()=>1, unregisterCallback:()=>{},
    };
    Object.defineProperty(navigator,"clipboard",{value:{writeText:async value=>{window.copied=value;}}});
  });
  await go("sample=aeb&lang=fr&panel=demoCockpit");
  await guide("demoCockpit").click();
  assert.deepEqual(await page.evaluate(()=>window.guides),[{panel:"demoCockpit",locale:"fr"}]);
  await guide("demoCockpit").click();
  assert.match(await page.evaluate(()=>window.copied),/^https:\/\/traxis\.zeadix\.com\/docs\/fr\/guide\/panels\/demoCockpit\.html\?v=\d+\.\d+\.\d+$/);
  assert.deepEqual(errors,[]);
  console.log("OK tutorial links, 81 guide targets, 71 layouts, localized help and draft restoration");
} finally {
  await browser.close();
}
