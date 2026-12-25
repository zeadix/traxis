/** Only the built-in AEB simulation. Compare appearance changes at a fixed paused frame. */
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const at = selector => page.locator(selector);
  const cockpit = '[data-telemetry-kind="0"]';
  const vehicle = '[data-telemetry-kind="1"]';
  const ready = selector => at(selector + ' canvas[data-sample-time="19.6"]').waitFor();
  const option = (key, value) => at(`button[data-appearance="${key}"][data-value="${value}"]`);
  const selected = async (key, value) => assert.equal(await option(key, value).getAttribute("aria-pressed"), "true");
  const choose = async (key, value) => {
    await option(key, value).click();
    await selected(key, value);
  };
  const configured = (speed, steering) =>
    ready(`${cockpit}[data-speedometer="${speed}"][data-steering-control="${steering}"]`);
  const model = name => ready(`${vehicle}[data-vehicle-model="${name}"]`);

  // Compare artwork, excluding the toolbar, footer and readouts around the vehicle.
  // Compute the signature in this browser run only, without pixel snapshots on disk.
  const artwork = (panel, from, to) => at(panel + " canvas").evaluate((canvas, [from, to]) => {
    const { width, height } = canvas;
    const data = canvas.getContext("2d")
      .getImageData(width * from, 0, width * (to - from), height * 0.65).data;
    return data.reduce((total, byte) => Math.imul(total ^ byte, 16777619), 2166136261);
  }, [from, to]);
  const gauge = () => artwork(cockpit, 0, 0.5);
  const wheel = () => artwork(cockpit, 0.5, 1);
  const readings = async unit => {
    const label = await at(vehicle + " canvas").getAttribute("aria-label");
    const values = label.match(new RegExp(`[0-9.]+ ${unit}`, "g"));
    assert.equal(values?.length, 4, label);
    return values;
  };

  await page.goto(new URL("?sample=aeb&lang=zh&t=19.6", base).href);
  await configured("dial", "round");
  await model("sedan");
  // Measure the top edge of each pedal face, skipping the narrow pivot arm,
  // percentage readout and progress bar. Colour changes alone cannot pass.
  const pedals = async (index, time) => {
    await at(`[data-moment="${index}"]`).click();
    const canvas = at(`${cockpit} canvas[data-sample-time="${time}"]`);
    await canvas.waitFor();
    return canvas.evaluate(c => {
      const ctx = c.getContext("2d");
      const height = Math.floor(c.height * 0.21);
      return [0, 0.5].map(offset => {
        const pixels = ctx.getImageData(c.width * (offset + .015), c.height - height, c.width * .10, height);
        for (let y = 0; y < pixels.height; y++) {
          let opaque = 0;
          for (let x = 0; x < pixels.width; x++) {
            if (pixels.data[(y * pixels.width + x) * 4 + 3] > 200) opaque++;
          }
          if (opaque > 14) return y;
        }
        throw new Error("Missing pedal face");
      });
    });
  };
  const rest = await pedals(2, 24);
  const gas = await pedals(0, 12.48);
  const brake = await pedals(1, 19.6);
  assert.ok(gas[0] > rest[0] && gas[1] === rest[1], "only the accelerator should move");
  assert.ok(brake[1] > rest[1] && brake[0] === rest[0], "only the brake should move");
  assert.deepEqual(await pedals(2, 24), rest);
  assert.deepEqual(await pedals(1, 19.6), brake);
  const cockpitSettings = at(".xv-panel-kind--demoCockpit .xv-panel-settings-btn");
  await cockpitSettings.click();
  await selected("speedometer", "dial");
  await selected("steeringControl", "round");
  const dial = await gauge();
  const round = await wheel();
  await choose("speedometer", "digital");
  await configured("digital", "round");
  const digital = await gauge();
  assert.notEqual(digital, dial);
  assert.equal(await wheel(), round);
  await choose("steeringControl", "square");
  await configured("digital", "square");
  const square = await wheel();
  await choose("steeringControl", "handlebar");
  await configured("digital", "handlebar");
  assert.equal(new Set([round, square, await wheel()]).size, 3);
  assert.equal(await gauge(), digital);
  await page.keyboard.press("Control+z");
  await configured("digital", "square");
  await selected("steeringControl", "square");
  await page.keyboard.press("Control+Shift+z");
  await configured("digital", "handlebar");

  await at(".xv-panel-kind--demoWheels .xv-panel-settings-btn").click();
  await selected("vehicleModel", "sedan");
  const speeds = await readings("km/h");
  const variants = new Set([await artwork(vehicle, 0.35, 0.65)]);
  for (const name of ["sport", "mpv", "suv", "bus", "truck", "motorcycle"]) {
    await choose("vehicleModel", name);
    await model(name);
    assert.deepEqual(await readings("km/h"), speeds);
    variants.add(await artwork(vehicle, 0.35, 0.65));
  }
  assert.equal(variants.size, 7);
  await at('[data-telemetry-control="tires"] [data-option="1"]').click();
  const pressures = await readings("kPa");
  await choose("vehicleModel", "truck");
  await model("truck");
  assert.deepEqual(await readings("kPa"), pressures);
  await configured("digital", "handlebar");

  // Reopen the saved layout after applying a factory preset, then reload the application.
  if (!(await at("[data-demo-dock]").isVisible())) await at("[data-window-switch=layouts]").click();
  const save = at("[data-demo-save]");
  await save.click();
  await save.waitFor({ state: "detached" });
  await at('[data-demo-tab="0"]').click();
  await at('[data-demo-layout="demo:aeb:0"]').click();
  await configured("dial", "round");
  await model("sedan");
  await at('[data-demo-tab="1"]').click();
  await at('[data-demo-layout^="local:"]').click();
  await configured("digital", "handlebar");
  await model("truck");
  await page.reload();
  await configured("digital", "handlebar");
  await model("truck");

  // Duplicating the panel copies the choices once, without linking future edits.
  await cockpitSettings.click();
  await selected("speedometer", "digital");
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+v");
  await at(cockpit + '[data-speedometer="digital"]').nth(1).waitFor();
  await choose("speedometer", "dial");
  await configured("digital", "handlebar");
  await configured("dial", "handlebar");
  assert.deepEqual(errors, []);
  console.log("OK independent cockpit controls, seven vehicles, wheel signals, history, saved layouts and panel copies");
} finally {
  await browser.close();
}
