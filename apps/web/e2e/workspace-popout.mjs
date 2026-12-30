import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch();
const base = new URL(process.env.APP_URL ?? "http://localhost:5183");
const source = "/samples/drive";
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  await page.goto(new URL("?lang=en&pkg=" + source, base).href);
  const panel = page.locator("[data-panel-type=scene3d]").first();
  await panel.waitFor();
  await panel.click({ position: { x: 10, y: 15 } });
  await page.getByRole("button", { name: "Window", exact: true }).click();
  const opened = page.context().waitForEvent("page");
  await page.getByText("Open selected panel in a separate window", { exact: true }).click();
  const popup = await opened;
  await popup.locator("[data-panel-type=scene3d]").waitFor();
  assert.equal(await popup.locator("[data-panel-type]").count(), 1);
  assert.equal(new URL(popup.url()).searchParams.get("view"), "detached");
  const waitTime = (tab, seconds) => tab.waitForFunction(at => {
    const actual = document.querySelector("canvas.xv-timeline")?.getAttribute("aria-valuenow");
    return actual != null && Math.abs(Number(actual) - at) < .15;
  }, seconds);
  await page.locator("body").click({ position: { x:10, y:10 } });
  await page.keyboard.press("End");
  await waitTime(popup, 30);
  await page.keyboard.press("Home");
  await waitTime(popup, 0);
  await page.getByRole("button", { name:"Play", exact:true }).first().click();
  await popup.getByRole("button", { name:"Pause", exact:true }).first().waitFor();
  await page.getByRole("button", { name:"Pause", exact:true }).first().click();
  await popup.getByRole("button", { name:"Play", exact:true }).first().waitFor();
  await popup.getByRole("button", { name:"Window", exact:true }).click();
  await popup.getByText("Follow main window playback", { exact:true }).click();
  await page.locator("body").click({ position: { x:10, y:10 } });
  await page.keyboard.press("End");
  await waitTime(page, 30);
  await page.waitForTimeout(300);
  assert.ok(Number(await popup.locator("canvas.xv-timeline").getAttribute("aria-valuenow")) < 29);
  await popup.close();

  await page.keyboard.press("?");
  const chooser = page.locator(".xv-shortcuts select").first();
  await chooser.selectOption("j");
  await page.locator("body").click({ position: { x: 10, y: 10 } });
  await page.keyboard.press("Control+Alt+j");
  await page.locator(".xv-palette").waitFor();
  console.log("OK detached panel follows seeks and play/pause, can opt out, and preserves custom shortcuts");

  const desktop = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const local = "/private-example/road.xvp";
  await desktop.addInitScript(({ local, source }) => {
    let pending = local;
    let open = false;
    window.__TAURI_INTERNALS__ = {
      async invoke(command, args) {
        if (command === "take_open_path") {
          const path = pending;
          pending = null;
          return path;
        }
        if (command === "probe_path" && args.path === local) return { kind: "dir-package" };
        if (command === "open_package_dir" && args.path === local) { open = true; return {}; }
        if (command === "file_len" && open && args.path === local) {
          const response = await fetch(source + "/" + args.rel, { method:"HEAD" });
          if (!response.ok) throw Error("No fixture");
          return Number(response.headers.get("content-length"));
        }
        if (command === "read_package_file" && open && args.path === local) {
          const response = await fetch(source + "/" + args.rel);
          if (!response.ok) throw Error("No fixture");
          return (await response.arrayBuffer()).slice(args.offset, args.offset + args.len);
        }
        if (command === "open_review_window" && open) window.reviewRequest = args;
        return null;
      },
      transformCallback() { return 0; },
      unregisterCallback() {},
    };
  }, { local, source });
  const primary = await desktop.newPage();
  await primary.goto(new URL("?lang=en", base).href);
  await primary.locator("[data-panel-type=scene3d]").first().waitFor();
  await primary.getByRole("button", { name:"Window", exact:true }).click();
  await primary.getByText("Open selected panel in a separate window", { exact:true }).click();
  const request = await (await primary.waitForFunction(() => window.reviewRequest)).jsonValue();
  assert.equal(request.localPath, local);
  const query = new URLSearchParams(request.query);
  assert.equal(query.get("pkg"), null);
  assert.ok(!decodeURIComponent(request.query).includes(local));
  assert.equal(query.get("view"), "detached");
  const nativePopup = await desktop.newPage();
  await nativePopup.goto(new URL("?" + request.query, base).href);
  await nativePopup.locator("[data-panel-type]").first().waitFor();
  assert.equal(await nativePopup.locator("[data-panel-type]").count(), 1);
  await desktop.close();
  console.log("OK local desktop package handoff keeps the path out of the review URL");
} finally {
  await browser.close();
}
