/** The gallery, full tutorial and timeline must resolve the same synthetic project. */
import assert from "node:assert/strict";
import {chromium} from "playwright";

const base=new URL(process.env.XV_BASE??process.env.APP_URL??"http://localhost:5183");
const browser=await chromium.launch({args:["--enable-unsafe-swiftshader"]});
try {
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];
  page.setDefaultTimeout(12000);
  page.on("pageerror",error=>errors.push(error.message));
  const gallery=page.locator("dialog[data-launch=gallery]");
  const ids=()=>gallery.locator("[data-sample-id]").evaluateAll(rows=>rows.map(row=>row.dataset.sampleId));
  const guide=id=>page.locator('dialog[open][data-guide-for="'+id+'"]');
  const open=id=>gallery.locator('[data-sample-guide="'+id+'"]').click();
  await page.goto(new URL("?lang=zh",base).href);
  await gallery.waitFor();
  assert.equal(await gallery.locator(".xv-header__brand img:visible").count(),1);
  const projects=await ids();
  assert.equal(projects.length,47);
  for(const id of projects) {
    await open(id);
    const dialog=guide(id);
    await dialog.waitFor();
    const href=await dialog.locator("a").getAttribute("href");
    assert.ok(href.endsWith("/zh/guide/projects.html#case-"+id),href);
    for(const selector of ["section>p","section>div>p"]) {
      const description=await dialog.locator(selector).first().innerText();
      assert.ok(description.trim()&&!/undefined|[~|]/.test(description),id+" "+description);
    }
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"hidden"});
    assert.ok(await gallery.isVisible());
  }
  await gallery.locator("[data-gallery-mode=featured]").click();
  assert.deepEqual(await ids(),["tracking","regression","streaming","faults"]);
  await gallery.locator("[data-gallery-mode=topics]").click();
  await gallery.locator("[data-gallery-feature=driving]").click();
  assert.deepEqual((await ids()).sort(),["aeb","apa","havp","highway-noa","takeover","urban-noa"]);
  await gallery.locator("[data-launch-search]").fill("  hAvP  ");
  assert.deepEqual(await ids(),["havp"]);
  await open("havp");
  await guide("havp").locator('[data-guide-time="22"]').click();
  await page.locator('[data-demo-project="havp"] [data-moment="2"][aria-pressed=true]').waitFor();
  await page.locator('[data-panel-type="driveParking"] [data-slot="B23"][data-target="true"]').waitFor();
  await page.locator("[data-analysis-view]").click();
  await page.locator('[data-panel-type="driveEvents"]').waitFor();
  await page.locator('[data-panel-type="driveTimeline"]').waitFor();
  await page.locator("[data-launch-home]").click();
  await gallery.locator("[data-gallery-mode=topics]").click();
  await gallery.locator("[data-gallery-feature=routes]").click();
  assert.ok((await ids()).includes("gps-recovery"));
  await gallery.locator("[data-launch-search]").fill(" GPS-ReCoVeRy ");
  assert.deepEqual(await ids(),["gps-recovery"]);
  await gallery.locator("[data-gallery-mode=projects]").click();
  assert.deepEqual(await ids(),projects);
  await open("tracking");
  await guide("tracking").locator('[data-guide-time="12.5"]').click();
  await page.locator('[data-moment="1"][aria-pressed=true]').waitFor();
  await page.locator("[data-exercise-guide]").click();
  await guide("tracking").locator("[data-guide-start]").click();
  await page.locator('[data-moment="2"][aria-pressed=true]').waitFor();
  await page.locator("[data-launch-home]").click();
  await open("tracking");
  await guide("tracking").locator('[data-guide-time="11"]').click();
  await page.locator('[data-moment="0"][aria-pressed=true]').waitFor();
  assert.deepEqual(errors,[]);
  console.log("OK 47 local guides, featured projects, route search, Escape, focused jumps from gallery and timeline");
} finally {await browser.close();}
