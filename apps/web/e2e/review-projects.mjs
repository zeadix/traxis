import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.APP_URL ?? "http://127.0.0.1:5183";
const browser=await chromium.launch({args:["--enable-unsafe-swiftshader"]});
try {
  const page=await browser.newPage({viewport:{width:1500,height:950}});
  page.setDefaultTimeout(15000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const open=async id=>{
    const url=new URL(base);
    url.search=new URLSearchParams({sample:id,lang:"en"});
    await page.goto(url.href);
  };
  await open("tracking");
  const person=page.locator('[data-entity="crosswalk"]').first();
  await person.press("Enter");
  await page.locator('[data-map-target$=":crosswalk"]').waitFor();
  await page.locator('[data-plot-target="crosswalk"]').filter({hasText:"/tracking/targets · distance_m"}).waitFor();
  await page.getByRole("button",{name:"Selection details",exact:true}).click();
  await page.locator("[data-target-lifecycle]").click();
  const life=page.locator(".xv-target-life");
  for (const topic of ["/perception/objects","/tracking/ros1","/tracking/ros2","/tracking/protobuf"]) {
    await life.getByLabel("Target history topic").selectOption(topic);
    assert.equal(await life.getByLabel("Observation mode").inputValue(),"snapshot");
    await life.getByRole("button",{name:"Scan entire recording"}).click();
    await life.locator("[data-target-summary]").filter({hasText:/Recording scanned · Messages 301 · Lifecycle intervals 2 · Observation gaps 0 · Invalid messages 0/}).waitFor();
    const runs=await life.locator("[data-target-run]").evaluateAll(rows=>rows.map(row=>
      [...row.querySelectorAll("td[title]")].map(cell=>cell.title)));
    assert.equal(runs[0][2],"12000000000");
    assert.equal(runs[1][0],"13500000000");
  }
  console.log("OK Crosswalk image → target map and plot → two lifecycle intervals on JSON, ROS1, ROS2 and Protobuf");

  await open("regression");
  await page.locator('[data-compare-scene="A"] canvas').first().waitFor();
  await page.locator('[data-compare-scene="B"] canvas').first().waitFor();
  assert.equal(await page.locator("[data-compare-offset]").inputValue(),"-120");
  await page.locator("[data-compare-delta]").filter({hasText:"50/301"}).waitFor();
  const viewport=await page.locator('[data-compare-scene="B"]').boundingBox();
  const transport=await page.locator('.xv-player__center').boundingBox();
  assert.ok(viewport.height>=220 && viewport.y+viewport.height<=transport.y,"Paired view must fit above playback controls");
  await page.getByRole("button",{name:"Detection comparison",exact:true}).click();
  await page.getByRole("button",{name:"Compare current messages",exact:true}).click();
  await page.getByLabel("A is complete ground truth").check();
  await page.locator("[data-detection-score]").filter({hasText:"False positives 1 · Missed detections 1"}).waitFor();
  const comparison=page.locator(".xv-detection-rows");
  await comparison.locator("li").filter({hasText:/crosswalk.*A only/}).waitFor();
  await comparison.locator("li").filter({hasText:/phantom.*B only/}).waitFor();
  assert.deepEqual(errors,[]);
  console.log("OK A/B dual scenes, 120 ms correction, 50 changed samples, one missed pedestrian and one false alarm");
} finally {await browser.close();}
