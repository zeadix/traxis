/** Synthetic devices only. Run against a local dev server. */
import { showSidebar } from "./lib/sidebar.mjs";
import assert from "node:assert/strict";
import {chromium} from "playwright";

const base=process.env.XV_BASE??process.env.APP_URL??"http://localhost:5183";
const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1500,height:960}});
  // Toggling a map layer creates a personal copy. Each fresh deep link
  // should open the stock example instead of the previous test's local copy.
  await page.addInitScript(()=>localStorage.clear());
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(15000);
  const open=(id,lang="en")=>page.goto(new URL("?sample="+id+"&lang="+lang,base).href);
  const at=selector=>page.locator(selector);
  const map=at(".xv-map");
  const selection=at("[data-map-selection]");
  for(const [id,panel,markers,first,second] of [
    ["harbor-ais","M3",2,"000000034","000000021"],
    ["fixed-wing","A2",7,"wp:3","home"],
  ]) {
    const ships=id==="harbor-ais";
    await open(id,ships?"zh":"en");
    await at('[data-map-state=ready][data-map-count="601"]').waitFor();
    const picker=at('[data-nav-kind="'+panel+'"] select');
    const markerCount=n=>at('[data-map-markers="'+n+'"]').waitFor();
    await markerCount(markers);
    await picker.selectOption(first);
    assert.equal(await selection.inputValue(),first);
    await selection.selectOption(second);
    assert.equal(await picker.inputValue(),second);
    if(ships)await at('[data-map-trails="2"]').waitFor();
    else assert.equal(await map.getAttribute("data-map-footprint"),"4");
    await at("[data-map-layers]").click();
    const toggle=at(".xv-map-layers input[type=checkbox]").nth(ships?2:0);
    await toggle.uncheck();
    await markerCount(0);
    await toggle.check();
    await markerCount(markers);
    await page.keyboard.press("Escape");
    if(ships){
      assert.match(await at('[data-nav-kind=M3] canvas').getAttribute("aria-label"),/TCPA · 0\.0 s/);
      await at('[data-moment="2"]').click();
      await markerCount(1);
      await at('[data-map-trails="1"]').waitFor();
      assert.equal(await selection.inputValue(),"");
      await at('[data-moment="1"]').click();
      await markerCount(2);
      assert.equal(await selection.inputValue(),second);
    }
    console.log("PASS",id,"map overlays and linked selection");
  }
  await open("usv");
  const wind=at('[data-nav-kind=C4]');
  await wind.getByRole("button",{name:"Components"}).click();
  assert.match(await wind.locator("canvas").getAttribute("aria-label"),/True to/);
  await wind.getByRole("button",{name:"Speed"}).click();
  await open("usv");
  await showSidebar(page, "layouts");
  await at('[data-demo-layout="demo:usv:1"]').click();
  const drive=at('[data-nav-kind=M2]');
  await drive.locator("select").selectOption("differential");
  assert.match(await drive.locator("canvas").getAttribute("aria-label"),/RPM diff\./);
  const sonar=at('[data-nav-kind=M5]');
  const drawing=sonar.locator("canvas");
  const mode=type=>sonar.locator('[data-sonar="'+type+'"]');
  const cursor=sonar.locator('input[type=range]');
  await mode("fan").click();
  await sonar.locator('canvas[aria-label*="× 9"]').waitFor();
  const start=await drawing.getAttribute("aria-label");
  await cursor.press("Home");
  assert.notEqual(await drawing.getAttribute("aria-label"),start);
  const image=await drawing.evaluate(el=>el.toDataURL());
  await at('[data-moment="2"]').click();
  await at('[data-pro-kind=M5][data-pro-t="23"]').waitFor();
  assert.notEqual(await drawing.evaluate(el=>el.toDataURL()),image);
  await mode("waterfall").click();
  assert.equal(await mode("waterfall").getAttribute("aria-pressed"),"true");
  assert.match(await drawing.getAttribute("aria-label"),/Echo level/);
  await open("harbor-ais");
  await showSidebar(page, "layouts");
  await at('[data-demo-layout="demo:harbor-ais:1"]').click();
  await mode("fan").click();
  await sonar.locator('canvas[aria-label*="Beam angles"]').waitFor();
  assert.ok(await cursor.isDisabled());
  assert.deepEqual(errors,[]);
  console.log("PASS sonar waterfall, explicit beam angles, replay cursor and missing beams");
}finally{await browser.close()}
