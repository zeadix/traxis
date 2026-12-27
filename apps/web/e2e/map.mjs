/** Exercise GPS through the browser's MCAP picker, conversion worker and playback clock. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { mapRecording, mapSample } from "./lib/map-recording.mjs";
import { dismissLaunch } from "./lib/launch.mjs";

const url = new URL(process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183");
url.searchParams.set("lang", "en");
const browser = await chromium.launch();
const page = await browser.newPage({viewport:{width:1440,height:900}});
const dir = mkdtempSync(join(tmpdir(), "xv-gps-"));
const path = join(dir, "synthetic.mcap");
page.setDefaultTimeout(12000);
const errors = [];
page.on("pageerror", e => errors.push(e.message));
const requests = [];
let openingGallery = false;
let mockTile;
let tileRequests = 0;
let providerRequests=0;
const catalog="https://traxis.zeadix.com/plugins/";
let snapshots=0;
await page.route(/^https?:/, async route => {
  const req = route.request();
  const target = new URL(req.url());
  // The desktop build asks for the public samples when its gallery opens.
  // Only mock that exact, unauthenticated GET before the recording is selected.
  if (openingGallery && req.method() === "GET" &&
      req.url() === "https://traxis.zeadix.com/samples/catalog.json") {
    assert.equal(await req.headerValue("authorization"), null);
    assert.equal(await req.headerValue("cookie"), null);
    return route.abort();
  }
  if(req.url().startsWith(catalog))return route.abort();
  if(target.hostname==="t0.tianditu.gov.cn"){
    assert.equal(target.searchParams.get("tk"),"mock-tdt");
    providerRequests++;
    return route.fulfill({headers:{"Access-Control-Allow-Origin":"*"},contentType:"image/png",body:mockTile});
  }
  if(req.url()==="http://127.0.0.1:9136/snapshot"){
    snapshots++;
    assert.equal(req.postDataJSON().key,"mock-"+req.postDataJSON().id);
    return route.fulfill({headers:{"Access-Control-Allow-Origin":"*"},contentType:"image/png",body:mockTile});
  }
  if (target.origin !== url.origin || req.method() === "POST") {
    requests.push(req.method());
    return route.abort();
  }
  if (target.pathname.startsWith("/mock-gps-tiles/")) {
    tileRequests++;
    return route.fulfill({contentType:"image/png",body:mockTile});
  }
  return route.continue();
});

const panel = page.locator('[data-panel-type="map"]');
const tile = page.locator(".xv-mosaic-window--panel").filter({has:panel});
const channel = panel.locator("select[data-map-channel]");
const canvas = panel.locator("canvas[data-map-canvas]");
const timeline = page.locator("canvas.xv-timeline");
const drawer = page.locator('[data-editing="map"]');
const primary = drawer.locator('[data-map-source="0"]');
const compare = drawer.locator('[data-map-source="1"]');

async function openRecording() {
  openingGallery = true;
  await page.goto(url.href);
  await dismissLaunch(page);
  openingGallery = false;
  await page.locator(".xv-recording-tools input[type=file]").setInputFiles(path);
  await page.locator(".xv-mcap-nav").waitFor();
  await panel.waitFor();
  assert.equal(await timeline.getAttribute("aria-valuemax"), "30");
}

async function position(i, source = 1, state = "ready") {
  const expected = mapSample(i,source);
  await panel.locator('[data-map-state="'+state+'"][data-map-count="'+(source === 1 ? 241 : 301)+'"]').waitFor();
  const readout = panel.locator("[data-map-readout]");
  await page.waitForFunction(({latitude,longitude}) => {
    const d = document.querySelector("[data-map-readout]")?.dataset;
    return Math.abs(Number(d?.lat)-latitude) < 1e-6 && Math.abs(Number(d?.lon)-longitude) < 1e-6;
  },expected);
  assert.ok(await readout.isVisible());
  assert.equal(await channel.inputValue(), String(source));
}

async function seek(seconds) {
  const bounds = await timeline.boundingBox();
  // Aim halfway between two fixes, so pixel rounding cannot cross a sample boundary.
  await timeline.click({position:{x:bounds.width*(seconds+.05)/30, y:22}});
}

async function seekFromMap() {
  // Project a known on-track point into the current north-up viewport.
  const positionOnCanvas = await canvas.evaluate((el,point) => {
    const mercator = lat => Math.asinh(Math.tan(lat*Math.PI/180));
    const {lat,lon,zoom} = el.dataset;
    const size = 256*2**Number(zoom);
    return {
      x:el.clientWidth/2+size*(point.longitude-Number(lon))/360,
      y:el.clientHeight/2-size*(mercator(point.latitude)-mercator(Number(lat)))/(2*Math.PI),
    };
  },mapSample(60));
  await canvas.click({position:positionOnCanvas});
  await page.waitForFunction(() => Math.abs(Number(document.querySelector(".xv-timeline")?.getAttribute("aria-valuenow"))-6)<.11);
  const t = Number(await timeline.getAttribute("aria-valuenow"));
  await position(Math.round(t*10));
}

async function layers() {
  // Two solid-color images let us distinguish an actual bitmap draw from
  // a successful fetch. Never contact a real map provider during tests.
  const tileImage = async color => Buffer.from(await page.evaluate(color => {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const context = c.getContext("2d");
    context.fillStyle = color;
    context.fillRect(0,0,64,64);
    return c.toDataURL().split(",")[1];
  },color),"base64");
  const drawn = i => page.waitForFunction(i => {
    const c = document.querySelector("[data-map-canvas]");
    const pixel = c.getContext("2d").getImageData(c.width/2,c.height/2,1,1).data;
    return pixel[i]>165 && pixel[1-i]<80;
  },i);
  const folder = join(dir,"tiles");
  const x = join(folder,"8","214");
  mkdirSync(x,{recursive:true});
  writeFileSync(join(x,"104.png"),await tileImage("#f0f"));
  mockTile = await tileImage("#0f0");
  const toggle = panel.locator("[data-map-layers]");
  await toggle.click();
  const menu = panel.locator(".xv-map-layers");
  const base = menu.locator("[data-map-base]");
  assert.equal(await base.inputValue(),"none");
  for(const provider of ["tianditu","amap","baidu","google"]){
    await base.selectOption(provider);
    const action=menu.locator("[data-map-provider-action]");
    await action.click();
    const key=menu.locator("[data-map-key]");
    await key.waitFor();
    assert.equal(await key.inputValue(),"");
    if(provider==="tianditu"){
      await key.fill("mock-tdt");
      assert.equal(providerRequests,0);
      await menu.locator("[data-map-enable]").click();
      await drawn(1);
      assert.ok(providerRequests>0);
    }else{
      await key.fill("mock-"+provider);
      await action.click();
      await menu.locator("[data-map-provider] img").waitFor();
    }
    assert.ok(!await page.evaluate(()=>JSON.stringify(localStorage).includes("mock-")));
  }
  assert.equal(snapshots,3);
  const auto=menu.locator("[data-map-auto]");
  assert.equal(await auto.isChecked(),false);
  const interval=menu.locator('[data-map-policy="interval"]');
  const limit=menu.locator('[data-map-policy="limit"]');
  const distance=menu.locator('[data-map-policy="distance"]');
  await interval.selectOption("30");
  await limit.selectOption("5");
  await distance.selectOption("128");
  assert.equal(snapshots,3);
  await auto.check();
  assert.ok(await interval.isDisabled());
  await menu.locator("[data-map-provider] img").waitFor();
  assert.equal(snapshots,4);
  await toggle.click();
  await panel.locator(".xv-map-view .xv-map-snapshot img").waitFor();
  await toggle.click();
  await auto.uncheck();
  assert.equal(await limit.inputValue(),"5");
  assert.equal(await interval.inputValue(),"30");
  await base.selectOption("local");
  assert.equal(snapshots,4);
  await menu.locator("[data-map-cache]").uncheck();
  await menu.locator("input[type=file]").setInputFiles(folder);
  await drawn(0);
  await base.selectOption("custom");
  await menu.locator("[data-map-input]").fill("/mock-gps-tiles/{z}/{x}/{y}.png");
  const enable = menu.locator("[data-map-enable]");
  await enable.waitFor();
  assert.equal(tileRequests,0);
  await enable.click();
  await drawn(1);
  assert.ok(tileRequests>0);
  await toggle.click();
}

async function pick(control, text, id) {
  await control.click();
  const search = page.locator(".xv-topic-popup input");
  await search.fill(text);
  await search.press("Enter");
  await search.waitFor({state:"detached"});
  assert.equal(await control.inputValue(), String(id));
}

async function settings() {
  await tile.locator(".xv-panel-settings-btn").click();
  await primary.waitFor();
}

async function closeSettings() {
  await page.locator('[data-window-switch="settings"]').click();
  await drawer.waitFor({state:"hidden"});
}

try {
  writeFileSync(path, mapRecording());
  await openRecording();
  await position(0);
  const fit = panel.locator("[data-map-fit]");
  const north = panel.locator("[data-map-north]");
  const follow = panel.locator("[data-map-follow]");
  assert.ok(await north.isDisabled(),"NavSatFix has no reported heading");
  const controls = await panel.locator("[data-map-channel], [data-map-fit], [data-map-follow], [data-map-north], [data-map-canvas]").elementHandles();
  assert.equal(controls.length, 5);
  await seek(13);
  await position(99,1,"stale");
  await seek(18);
  await position(180);
  for (const control of controls) assert.ok(await control.evaluate(el => el.isConnected));
  await seek(27);
  await seek(12);
  await seek(4);
  await position(40);
  const play = page.locator(".xv-player__btn--primary");
  await play.click();
  await page.waitForFunction(lat => Number(document.querySelector("[data-map-readout]")?.dataset.lat) > lat, mapSample(42).latitude);
  await play.click();
  await fit.click();
  await seekFromMap();
  await seek(23);
  await position(230);
  await pick(channel,"   nAVigAtION/fuS   ",2);
  await position(230,2);
  await pick(channel,"  NAV/loc  ",4);
  await position(230,4);
  assert.match(await panel.locator("[data-map-readout]").innerText(),/13\.0 m\/s/);
  await follow.click();
  await north.click();
  await seek(25);
  await position(250,4);
  const location = mapSample(250,4);
  const view = await canvas.evaluate(el => ({...el.dataset}));
  assert.ok(Math.abs(Number(view.lat)-location.latitude) < 1e-6);
  assert.ok(Math.abs(Number(view.lon)-location.longitude) < 1e-6);
  assert.ok(Math.abs(Number(view.bearing)-location.heading) < 1e-6);
  await fit.click();
  assert.equal(await follow.getAttribute("aria-pressed"),"false");
  assert.equal(await north.getAttribute("aria-pressed"),"false");
  await seek(23);
  await pick(channel,"  LoCAL/solUTion ",5);
  await position(230,5);

  // The custom JSON channel has no conventional latitude/longitude aliases.
  await pick(channel," MANuAl ",3);
  await panel.locator('[data-map-state="error"]').waitFor();
  assert.ok(await channel.isEnabled());
  assert.ok(await canvas.isVisible());
  await settings();
  assert.equal(await primary.locator("[data-map-edit-channel]").inputValue(),"3");
  for (const [name, path] of [["lat","custom.north"],["lon","custom.east"]]) {
    const field = primary.locator("[data-map-field="+name+"]");
    assert.equal(await field.inputValue(),"");
    await field.fill("  "+path.toUpperCase()+"  ");
    await field.press("Enter");
    assert.equal(await field.inputValue(),path);
  }
  await position(230,3);
  await drawer.locator("[data-map-add]").click();
  await compare.waitFor();
  await pick(compare.locator("[data-map-edit-channel]"),"  fusED  ",2);
  assert.equal(await compare.locator("[data-map-field=lat]").inputValue(),"position.latitude");
  assert.equal(await compare.locator("[data-map-field=heading]").inputValue(),"heading");
  await closeSettings();
  const delta = panel.locator("[data-map-distance]");
  await delta.waitFor();
  assert.ok(Math.abs(Number(await delta.getAttribute("data-map-distance")) - (1.6+.5*Math.sin(230/16))) < .01);
  await layers();
  const allowed = tileRequests;

  // Local File handles are intentionally ephemeral. Re-select the same file
  // after navigation and verify the layout and field mappings were restored.
  await openRecording();
  await position(0,3);
  await settings();
  assert.equal(await primary.locator("[data-map-field=lon]").inputValue(),"custom.east");
  assert.equal(await compare.locator("[data-map-edit-channel]").inputValue(),"2");
  await closeSettings();
  assert.equal(tileRequests,allowed,"restoring a layout must not silently enable network tiles");
  await tile.locator(".xv-win-controls button").last().click();
  await panel.waitFor({state:"detached"});
  await page.keyboard.press("Control+z");
  await position(0,3);
  await page.keyboard.press("Control+Shift+z");
  await panel.waitFor({state:"detached"});
  if (!await page.locator("[data-panel-dock]").isVisible())
    await page.locator('[data-window-switch="panels"]').click();
  await page.locator("[data-rail-type=map]").click();
  await position(0);
  await channel.selectOption("");
  await panel.locator('[data-map-state="missing"]').waitFor();
  assert.ok(await fit.isDisabled());
  assert.ok(await channel.isEnabled());
  await settings();
  await primary.locator("[data-map-auto]").click();
  await position(0);
  assert.deepEqual(requests,[]);
  assert.deepEqual(errors,[]);
  console.log("OK GPS auto/manual, ROS2, protobuf, JSON, timeline, gaps, comparison, offline and gated XYZ, restore and cleanup");
} catch (error) {
  console.error({errors, time:await timeline.first().evaluateAll(els => els[0]?.getAttribute("aria-valuenow")),
    tracks:await panel.locator(".xv-map").evaluateAll(els => els.map(el => ({...el.dataset})))});
  throw error;
} finally {
  await browser.close();
  rmSync(dir,{recursive:true,force:true});
}
