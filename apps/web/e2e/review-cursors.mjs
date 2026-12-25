/** End-to-end check of B-source timing, embedded signal cursors and tab exports.
 * Capture uses only a generated canvas stream. No real screen or microphone. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, acceptDownloads: true });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const layout = JSON.parse(readFileSync("public/samples/drive/layout.json", "utf8"));
  layout.inner = {
    version: 1,
    tree: "secondary",
    windows: { secondary: { id: "secondary", type: "version", bindId: null, settings: { a: 12, pa: "speed_kph" } } },
  };
  const url = new URL(process.env.APP_URL ?? "http://localhost:5183");
  url.search = new URLSearchParams({
    pkg: "/samples/drive",
    theme: "dark",
    t: "6",
    layout: Buffer.from(JSON.stringify(layout)).toString("base64url"),
  }).toString();
  await page.goto(url.href);
  await page.locator("#xv-open-menu").click();
  await page.locator("[data-open-compare]").click();
  await page.locator('input[placeholder*="对比包"],input[placeholder*="Compare package"]').fill("/samples/drive");
  await page
    .getByRole("button", { name: /^载入$|^Load$/ })
    .first()
    .click();
  const panel = page.locator('[data-panel-type="version"]');
  const epoch = Number(JSON.parse(readFileSync("public/samples/drive/manifest.json", "utf8")).time.start_ns);
  const base = epoch / 1000 + 6e6;
  const frame = panel.locator('canvas[data-pts-us="' + base + '"]');
  await frame.waitFor();
  const offset = panel.locator("input[type=number]").first();
  await offset.fill("1000");
  await offset.blur();
  await panel.locator('canvas[data-source-pts-us="' + (base - 1e6) + '"]').waitFor();
  assert.equal(Number(await frame.getAttribute("data-source-pts-us")), base - 1e6);
  const mode = panel.locator('select:has(option[value="signals"])').first();
  await mode.selectOption("signals");
  const chart = panel.locator(".xv-lab-chart canvas");
  await chart.waitFor();
  const view = panel.locator("select:has(option[value=fft])");
  await view.selectOption("fft");
  await chart.waitFor();
  assert.equal(await mode.inputValue(), "signals");
  assert.equal(await view.inputValue(), "fft");
  await view.selectOption("time");
  await panel.getByRole("button", { name: /双游标|Dual cursors/ }).click();
  const measure = panel.locator("[data-signal-measure]");
  await measure.waitFor();
  const box = await chart.boundingBox();
  for (const f of [0.7, 0.3]) await chart.click({ position: { x: Math.round(62 + (box.width - 80) * f), y: 90 } });
  assert.match(await measure.innerText(), /Δt .*Δy .*最小值 .*最大值/);
  await measure.getByRole("button", { name: /^标注$|^Mark$/ }).click();
  await page.waitForFunction(() =>
    JSON.parse(localStorage.getItem("xv-annots:/samples/drive") ?? "[]").some(
      (a) => a.note.includes("Δy") && a.t1Ns > a.timeNs,
    ),
  );
  const span = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("xv-annots:/samples/drive")).find((a) => a.note.includes("Δy")),
  );
  assert.match(span.note, /speed_kph/);
  console.log("OK embedded FFT, offset, dual cursors and time range annotation", span.note);
  await page.evaluate(() => {
    Object.defineProperty(navigator.mediaDevices, "getDisplayMedia", {
      configurable: true,
      value: async (options) => {
        if (options.audio !== false || options.video.displaySurface !== "browser")
          throw Error("invalid capture options");
        const canvas = document.createElement("canvas");
        canvas.width = 320;
        canvas.height = 240;
        const ctx = canvas.getContext("2d"),
          stream = canvas.captureStream(20);
        const track = stream.getVideoTracks()[0];
        window.exportTrack = track;
        const orig = track.getSettings.bind(track);
        track.getSettings = () => ({ ...orig(), displaySurface: window.captureSurface ?? "browser" });
        let n = 0;
        const draw = () => {
          ctx.fillStyle = n++ % 2 ? "red" : "blue";
          ctx.fillRect(0, 0, 320, 240);
          if (track.readyState === "live") requestAnimationFrame(draw);
        };
        draw();
        return stream;
      },
    });
  });
  async function command(q) {
    await page.keyboard.press("Control+k");
    const input = page.locator('input[placeholder*="搜索面板"],input[placeholder*="Search panels"]').first();
    const zh = (await input.getAttribute("placeholder")).includes("搜索");
    await input.fill(zh ? q[0] : q[1]);
    await page.keyboard.press("Enter");
  }
  const png = ["导出选定标签页为 PNG", "Save selected tab as PNG"];
  await page.evaluate(() => {
    window.captureSurface = "monitor";
  });
  await command(png);
  await page.waitForFunction(() => window.exportTrack?.readyState === "ended");
  await page.evaluate(() => {
    window.captureSurface = "browser";
  });
  const download = page.waitForEvent("download");
  await command(png);
  const file = await download;
  assert.equal(
    readFileSync(await file.path())
      .subarray(1, 4)
      .toString(),
    "PNG",
  );
  await command(["录制选定的浏览器标签页", "Record selected browser tab"]);
  await page.locator('[data-shell-menu="工具"],[data-shell-menu="Tools"]').click();
  const stop = page.getByRole("button", { name: /停止并下载录屏|Stop and save tab recording/ }).first();
  await stop.waitFor();
  await page.waitForTimeout(450);
  const clip = page.waitForEvent("download");
  await stop.click();
  assert.ok(readFileSync(await (await clip).path()).length > 512);
  assert.equal(await page.evaluate(() => window.exportTrack.readyState), "ended");
  assert.deepEqual(errors, []);
  console.log("OK synthetic tab PNG and video, monitor rejection, track cleanup");
  // B is one second behind the master. A click at 30% of ~30 s must
  // create a master annotation at ~10 s, including the B shift.
  assert.ok(Math.abs((span.timeNs - epoch) / 1e9 - 10) < 0.15);
  layout.inner = { version: 1, tree: "lib", windows: { lib: { id: "lib", type: "library", bindId: null } } };
  url.searchParams.set("layout", Buffer.from(JSON.stringify(layout)).toString("base64url"));
  await page.goto(url.href);
  const library = page.locator('[data-panel-type="library"]');
  const catalog = page.waitForEvent("download");
  await library.getByRole("button", { name: /导出清单|Export catalog/ }).click();
  const index = JSON.parse(readFileSync(await (await catalog).path(), "utf8"));
  assert.equal(index.format, "xvdata-recordings/1");
  assert.equal(index.recordings.length, 1);
  const second = index.recordings[0];
  second.url = "/review-copy";
  second.tag = "test-session-2";
  second.events = [{ note: "inspect B", timeNs: epoch + 1e9 }];
  let requests = 0;
  await page.route("**/review-copy/**", async (route) => {
    requests++;
    await route.continue({ url: route.request().url().replace("/review-copy/", "/samples/drive/") });
  });
  await library
    .locator("input[type=file]")
    .setInputFiles({ name: "records.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(index)) });
  await library.getByRole("button", { name: /确认合并|Merge recordings/ }).click();
  await library.getByText("inspect B", { exact: true }).waitFor();
  assert.equal(requests, 0);
  await library.locator("form input").fill("speed_kph > 30 for 1 s");
  await library.locator("form button").first().click();
  await library
    .locator("tbody tr")
    .filter({ hasText: "test-session-2" })
    .filter({ hasText: "speed_kph" })
    .first()
    .waitFor();
  assert.ok(requests > 0);
  assert.deepEqual(errors, []);
  console.log("OK catalog export, preview, local merge and two-source query");
} finally {
  await browser.close();
}
