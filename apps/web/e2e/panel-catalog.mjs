/** Exercise every registered built-in from the UI, including the empty audio case. */
import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1366, height: 800 } });
page.setDefaultTimeout(9000);
const errors = [];
page.on("pageerror", err => errors.push(err.message));
const url = new URL(process.env.APP_URL || "http://localhost:5183");
url.searchParams.set("pkg", "/samples/drive");
url.searchParams.set("desk", "engineering");
url.searchParams.set("lang", "en");
try {
  await page.goto(url.href);
  await page.waitForSelector("[data-desk=engineering]");
  const openPanels = async () => {
    if (!await page.locator("[data-panel-dock]").isVisible())
      await page.locator('[data-window-switch="panels"]').click();
    await page.locator("[data-panel-dock]").waitFor();
  };
  await openPanels();
  const types = await page.locator("[data-rail-type]").evaluateAll(nodes => nodes.map(n => n.dataset.railType));
  assert.equal(types.length, new Set(types).size, "A panel must not appear in multiple groups");
  const driving = ["driveEvents", "driveFunctions", "driveMode", "driveParking", "driveTimeline"];
  assert.equal(types.filter(type => !type.startsWith("demo") && !type.startsWith("pro") && !driving.includes(type)).length, 31);
  assert.deepEqual(types.filter(type => driving.includes(type)).sort(), driving);
  assert.deepEqual(types.filter(type => type.startsWith("demo")).sort(), [
    "demoBattery", "demoCells", "demoChassis", "demoCockpit", "demoMotor", "demoTracking", "demoWheels",
  ]);
  assert.deepEqual(types.filter(type => type.startsWith("pro")).sort(), [
    "proA1", "proA2", "proA3", "proA4", "proC1", "proC2", "proC3", "proC4",
    "proM1", "proM2", "proM3", "proM4", "proM5", "proR1", "proR2", "proR3", "proR4", "proR5", "proR6", "proR7", "proR8",
  ]);
  for (const type of ["joints","jointplot","endpose","toolpath","gripper","wrench","navigation","robotstate","episode"]) {
    assert.ok(types.includes(type), "missing robot panel "+type);
  }
  const ids = () => page.locator("[data-panel-id]").evaluateAll(nodes => nodes.map(n => n.dataset.panelId).sort());
  const start = await ids();
  for (const type of types) {
    console.log("Opening", type);
    const before = await ids();
    await openPanels();
    await page.locator('[data-rail-type="'+type+'"]').click();
    const fresh = (await ids()).find(id => !before.includes(id));
    assert.ok(fresh, type+" must create a new instance");
    const panel = page.locator('[data-panel-id="'+fresh+'"]');
    await panel.waitFor();
    assert.equal(await panel.getAttribute("data-panel-type"), type);
    const tile = page.locator(".xv-mosaic-window--panel").filter({has:panel});
    const gear = tile.locator(".xv-panel-settings-btn");
    assert.ok(await gear.getAttribute("aria-label"));
    await gear.click();
    const drawer = page.locator('[data-editing="'+type+'"]');
    await drawer.waitFor();
    // The drawer mounts before its lazy settings modules on a cold production load.
    if (type.startsWith("demo") || type.startsWith("pro")) await drawer.locator(".pr-settings").waitFor();
    if (driving.includes(type)) await drawer.locator(".drv-settings").waitFor();
    if (type === "demoCockpit" || type === "demoWheels") await drawer.locator(".tm-appearance").waitFor();
    if (type==="map") await drawer.locator("[data-map-add]").waitFor();
    // Topic pickers keep their native option data, with a searchable trigger.
    for (const root of [panel,drawer]) {
      const missing = await root.locator("select").evaluateAll(nodes=>nodes
        .filter(node=>!node.hasAttribute("data-topic-picker") && [...node.options].some(opt=>
          opt.dataset.topic || opt.label.startsWith("/")))
        .map(node=>node.getAttribute("aria-label") || node.value));
      assert.deepEqual(missing,[],type+" has a non-searchable topic picker");
    }
    const details = await drawer.evaluate(d => ({
      count: d.querySelectorAll(".xv-settings-section").length,
      overflow: d.scrollWidth - d.clientWidth,
      fields: d.querySelectorAll("select, input, textarea, .xv-settings-section button").length,
    }));
    assert.ok(details.count && details.fields, type+" has no editable controls");
    assert.ok(details.overflow <= 1, type+" settings overflow by "+details.overflow);
    await page.locator('[data-window-switch="settings"]').click();
    await drawer.waitFor({state:"hidden"});
    if (!await page.locator(".xv-topic-group").first().isVisible())
      await page.locator('[data-window-switch="topics"]').click();
    await page.waitForSelector(".xv-topic-group");
    await tile.locator(".xv-win-controls button").last().click();
    await panel.waitFor({state:"hidden"});
    assert.deepEqual(await ids(), start);
    assert.equal(await page.locator(".xv-timeline").count(), 1);
  }
  assert.deepEqual(errors, []);
  console.log("OK", types.length, "panel settings, close, restore and cleanup");
} finally {
  await browser.close();
}
