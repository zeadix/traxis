/** Synthetic examples only. Exercise real playback, panel selection and editable copies. */
import { showSidebar } from "./lib/sidebar.mjs";
import assert from "node:assert/strict";
import {chromium} from "playwright";

const base = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport:{width:1320,height:850},locale:"zh-CN"});
  page.setDefaultTimeout(12000);
  const errors = [], network = [];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{
    const path=new URL(r.url()).pathname;
    if (/^\/samples\/(aeb|regen|force|can|omni|steering|motorcycle)(?:\/|$)/.test(path)) network.push(path);
  });
  const go = path => page.goto(new URL(path,base).href);
  const at = s => page.locator(s);
  const layout = key => at('[data-demo-layout="'+key+'"]');
  const moment = i => at('[data-moment="'+i+'"]');
  const choice = (key,n) => at('[data-telemetry-control="'+key+'"] [data-option="'+n+'"]');
  const play = at(".xv-player__btn--primary");
  const switchLanguage = lang => at(".xv-appbar .xv-language-select").selectOption(lang);
  const time = () => at(".xv-player__time").textContent();
  const waitForTime = seconds => page.waitForFunction(t =>
    document.querySelector(".xv-player__time")?.textContent === t.toFixed(2)+"s", seconds);
  const verify = async kinds => {
    await page.waitForFunction(expected => {
      const visible = [...document.querySelectorAll('[data-telemetry-status="ready"]')];
      return visible.length===expected.length && expected.every(k => visible.some(p =>
        Number(p.dataset.telemetryKind)===k && p.querySelector("canvas[aria-label]")?.width>0));
    },kinds);
  };
  const cases = [
    ["aeb",[0,1,2,3],[0,3,2],19.6,24],
    ["regen",[0,4,5,6,17],[0,5,4,17],19.8,22.6],
    ["force",[8,11,14],[8,14,11],12.48,18.32],
    ["can",[0,12,13,18,7],[0,12,13,18],12.48,20.2],
    ["omni",[9,15,10,16],[9,15,10,16],4.28,18.7],
    ["steering",[0,1,2],[1,0,2],11.95,15.92],
    ["motorcycle",[0,1],[0,1],11.95,19.6],
  ];
  await go("?lang=zh");
  for (const [id,first,second,initial,last] of cases) {
    const home = at('dialog[data-launch] [data-sample-id="'+id+'"]');
    await home.click();
    await verify(first);
    await waitForTime(initial);
    const control=at('[data-telemetry-kind="'+(id==="force"?8:id==="omni"?9:0)+'"] canvas');
    const reading=await control.getAttribute("aria-label");
    if(id==="regen" || id==="can")assert.match(reading,/\d+\.\d+° D .*km\/h/);
    assert.ok(await at("[data-panel-dock]").isVisible(), id+" opens Panels");
    await showSidebar(page, "layouts");
    const dock=at("[data-demo-dock]");
    assert.equal(await dock.locator('[data-demo-layout^="demo:'+id+':"] > svg').count(),2);
    assert.equal(await dock.locator('[data-demo-layout^="project:"]:visible').count(),10);
    assert.ok(await dock.locator('[data-demo-layout^="template:"]:visible').count()>0);
    assert.equal(await at("[data-demo-more],[data-layout-library]").count(),0);
    assert.doesNotMatch(await dock.innerText(),/更多示例布局|更多布局与管理/);
    assert.equal(await at("[data-moment]").count(),3);
    assert.equal(await layout("demo:"+id+":0").getAttribute("aria-pressed"),"true");
    if(id==="can"||id==="omni") {
      const canvas=at('[data-telemetry-kind="'+(id==="can"?13:10)+'"] canvas');
      const zh=id==="can"?/小端序/:/横滚.*俯仰.*航向/;
      const en=id==="can"?/Little endian/:/Roll.*Pitch.*Yaw/;
      const before=await canvas.getAttribute("data-sample-time");
      const readout=()=>canvas.getAttribute("aria-label");
      assert.match(await readout(),zh);
      assert.doesNotMatch(await readout(),en);
      await switchLanguage("en");
      assert.match(await readout(),en);
      assert.doesNotMatch(await readout(),/\p{Script=Han}/u);
      await switchLanguage("zh");
      assert.match(await readout(),zh);
      assert.equal(await canvas.getAttribute("data-sample-time"),before);
    }
    await play.click();
    await page.waitForFunction(start=>parseFloat(document.querySelector(".xv-player__time").textContent)>start+.12,initial);
    for (const index of [0,1,2]) {
      const expected=Number((await moment(index).locator("time").textContent()).slice(3));
      await moment(index).click();
      await waitForTime(expected);
      await page.waitForFunction(i => document.querySelector('[data-moment="'+i+'"]')?.getAttribute("aria-pressed")==="true",index);
    }
    await waitForTime(last);
    await page.waitForFunction(seconds => [...document.querySelectorAll("[data-telemetry-kind] canvas")].every(c=>
      c.dataset.sampleTime && Math.abs(Number(c.dataset.sampleTime)-seconds)<.001),last);
    assert.equal(await at(".xv-player__btn--primary.is-active").count(),0);
    if (id==="can") {
      for(const [key,n] of [["frame",1],["signal",2],["gauges",0]])
        assert.equal(await choice(key,n).getAttribute("aria-pressed"),"true");
      await choice("frame",2).click();
      assert.equal(await choice("signal",0).getAttribute("aria-pressed"),"true");
    }
    if (id==="force") assert.equal(await choice("joint",4).getAttribute("aria-pressed"),"true");
    if (id==="regen") await choice("cell",46).click();
    await layout("demo:"+id+":1").click();
    await verify(second);
    assert.notEqual(await control.getAttribute("aria-label"),reading,id+" control follows the playhead");
    if(id==="motorcycle")assert.ok(await at('[data-steering-control="handlebar"]').isVisible());
    assert.equal(await time(),last.toFixed(2)+"s");
    if (id==="regen") assert.equal(await choice("cell",46).getAttribute("aria-pressed"),"true");
    if (id==="can") assert.equal(await choice("frame",2).getAttribute("aria-pressed"),"true");
    await at("[data-launch-home]").click();
  }
  // Start fresh to check deep links and persistence without an existing auto-save.
  await page.evaluate(()=>localStorage.clear());
  await go("?sample=aeb&t=0&lang=zh");
  await verify(cases[0][1]);
  await waitForTime(0);
  // The untouched preset should reflow at both breakpoints without creating a copy.
  await page.setViewportSize({width:390,height:800});
  await verify([0]);
  const scene=at('[data-world="road"]');
  await scene.waitFor();
  for(const [id,kind] of [["demoWheels",1],["demoTracking",2],["demoAssist",3],["demoCockpit",0]]) {
    await at('[data-dock-tab-id="'+id+'"]').click();
    await verify([kind]);
    assert.ok(await scene.isVisible());
    assert.ok(await at('[data-telemetry-kind="'+kind+'"]').evaluate(el=>el.clientWidth>=el.scrollWidth));
  }
  await page.setViewportSize({width:1320,height:850});
  await verify(cases[0][1]);
  assert.equal(await at("[data-demo-save]").count(),0);
  await page.keyboard.press("Control+Shift+k");
  await at("[data-demo-dock] [data-layout-search]:focus").waitFor();
  assert.equal(await at("dialog[open]").count(),0);
  await layout("demo:aeb:1").click();
  await verify(cases[0][2]);
  const title = await layout("demo:aeb:1").locator("b").textContent();
  async function resize() {
    const handle=at("[data-xv-workspace] .mosaic-split.-row").first();
    const rect=await handle.boundingBox();
    assert.ok(rect);
    const x=rect.x+rect.width/2, y=rect.y+rect.height/2;
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x+60,y,{steps:6});
    await page.mouse.up();
  }
  await resize();
  const firstCopy=layout("local:"+title);
  await firstCopy.waitFor();
  assert.equal(await firstCopy.getAttribute("aria-pressed"),"true");
  const preview = await firstCopy.locator(":scope > svg").innerHTML();
  await at('[data-demo-tab="0"]').click();
  const recent=()=>page.evaluate(()=>JSON.parse(localStorage.getItem("traxis.layoutRecent:/samples/aeb")??"[]"));
  const beforeSwitch=await recent();
  assert.equal(beforeSwitch[0],"demo:aeb:1");
  await layout("demo:aeb:0").click();
  const guard=at("dialog.xv-demo-prompt");
  await guard.waitFor();
  await page.keyboard.press("Escape");
  await guard.waitFor({state:"hidden"});
  assert.deepEqual(await recent(),beforeSwitch,"Cancelling a change must leave recent layouts untouched");
  await layout("demo:aeb:0").click();
  await guard.locator("[data-demo-save]").click();
  await verify(cases[0][1]);
  assert.equal((await recent())[0],"demo:aeb:0");
  await at('[data-demo-tab="1"]').click();
  await firstCopy.click();
  await page.reload();
  await firstCopy.waitFor();
  assert.equal(await firstCopy.locator(":scope > svg").innerHTML(),preview);
  assert.equal(await at("[data-demo-save]").count(),0);
  await at('[data-demo-tab="0"]').click();
  await layout("demo:aeb:1").click();
  await resize();
  await layout("local:"+title+" 1").waitFor();
  await at('[data-demo-tab="0"]').click();
  await layout("demo:aeb:0").click();
  await guard.locator("[data-demo-discard]").click();
  await verify(cases[0][1]);
  await at('[data-demo-tab="2"]').click();
  await layout("auto").click();
  await at('[data-panel-type="signals"]').waitFor();
  await showSidebar(page, "panels");
  await at('[data-rail-type="raw"]').click();
  await at('[data-panel-type="raw"] .xv-message-meta span[title]').waitFor();
  await at('[data-rail-type="plot"]').click();
  await at('[data-panel-type="plot"] .xv-plot[data-empty=false]').waitFor();
  await page.setViewportSize({width:390,height:810});
  await go("?sample=can&lang=en&theme=dark&layout=default");
  await verify([0]);
  await at('[data-dock-tab-id="demoBus"]').click();
  await verify([12]);
  await scene.waitFor();
  await at('[data-dock-tab-id="demoDbc"]').click();
  await verify([13]);
  assert.ok(await scene.isVisible());
  assert.match(await at('[data-telemetry-kind="13"] canvas').getAttribute("aria-label"),/Little endian/);
  assert.equal(await at("[data-moment]").count(),3);
  assert.equal(await at("dialog[data-launch]").count(),0);
  await go("?sample=unknown-telemetry");
  await at("[data-demo-project]").waitFor({state:"detached"});
  assert.deepEqual(network,[]);
  assert.deepEqual(errors,[]);
  console.log("OK seven projects, fourteen layouts, playback, linked controls, save/discard, collision suffixes, compact view");
} finally {
  await browser.close();
}
