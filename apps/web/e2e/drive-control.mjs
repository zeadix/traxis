// No network connection or hardware. Inspect messages delivered to an in-page sink.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { dismissLaunch } from "./lib/launch.mjs";
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto((process.env.XV_BASE ?? "http://localhost:5183") + "/");
  await dismissLaunch(page);
  await page.evaluate(async () => {
    const { default: React } = await import("/node_modules/.vite/deps/react.js");
    const {
      default: { createRoot },
    } = await import("/node_modules/.vite/deps/react-dom_client.js");
    const { LiveDrive } = await import("/src/LiveDrive.tsx");
    const el = document.createElement("div");
    el.style.cssText = "position:fixed;inset:5%;z-index:10000";
    document.body.append(el);
    const root = createRoot(el);
    window.events = [];
    const link = {
      publish: (_, type, v) => {
        window.events.push([v.linear.x, v.angular.z]);
        return true;
      },
    };
    root.render(React.createElement(LiveDrive, { link, topic: "/test" }));
    window.release = () => root.unmount();
  });
  const arm = page.locator(".xv-drive input");
  const btn = page.locator(".xv-drive button").first();
  const events = () => page.evaluate(() => window.events);
  await arm.check();
  assert.deepEqual(await events(), []);
  await btn.hover();
  await page.mouse.down();
  await page.waitForTimeout(220);
  await page.mouse.up();
  const first = await events();
  assert.ok(first.length >= 3 && first[0][0] > 0);
  assert.deepEqual(first.at(-1), [0, 0]);
  await btn.focus();
  await page.keyboard.down("Space");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.keyboard.up("Space");
  assert.ok(!(await arm.isChecked()));
  const second = await events();
  assert.deepEqual(second.slice(-2), [
    [0.15, 0],
    [0, 0],
  ]);
  await arm.check();
  await btn.hover();
  await page.mouse.down();
  await page.evaluate(() => window.release());
  await page.waitForTimeout(250);
  assert.deepEqual((await events()).slice(-2), [
    [0.15, 0],
    [0, 0],
  ]);
  console.log("OK manual enable, repetitions, release, blur, unmount");
} finally {
  await browser.close();
}
