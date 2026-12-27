/** Public synthetic drive only. Validate the real panel counters and UI lifecycle. */
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const browser = await chromium.launch();
const errors = [];
async function openDrive(extra) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(12000);
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(new URL("?pkg=/samples/drive&renderer=2d&" + extra, base).href);
  await page.locator("[data-media-frames][data-media-kind=video]").first().waitFor();
  assert.equal(await page.locator("html[data-render-monitor]").count(), 0);
  return page;
}

try {
  const page = await openDrive("lang=zh&theme=light");
  await page.locator('.xv-scene[data-scene-backend="2d"]').first().waitFor();
  await page.locator('[data-shell-menu="工具"]').click();
  await page.getByRole("button", { name: "渲染监控" }).click();
  const monitor = page.getByRole("dialog", { name: "渲染监控" });
  await page.locator('html[data-render-monitor="open"]').waitFor();
  await monitor.getByText("Canvas 2D").first().waitFor();
  const row = monitor.locator('[data-monitor-panel="video-0"]');
  assert.match(await row.innerText(), /WebCodecs/);
  assert.match(await row.innerText(), /\/sensors\/cameras\/front/);
  assert.match(await monitor.innerText(), /无法确认是否启用硬件解码/);
  const before = await monitor.boundingBox();
  await monitor.press("ArrowLeft");
  assert.equal((await monitor.boundingBox()).x, before.x - 24);
  const play = page.locator(".xv-player__btn--primary");
  await play.click();
  await page.waitForFunction(() => {
    const frame = document.querySelector('[data-monitor-panel="video-0"]')?.cells;
    return frame && Number(frame[3].textContent) > 0 && Number(frame[4].textContent) >= 0;
  });
  await play.click();
  const exportEvent=page.waitForEvent("download");
  await monitor.locator("[data-export-trace]").click();
  const report=await exportEvent;
  const bytes=await (await import("node:fs/promises")).readFile(await report.path(),"utf8");
  assert(!bytes.includes("/sensors/") && !bytes.includes("/samples/drive"));
  const {samples}=JSON.parse(bytes);
  assert(samples.length>=2 && samples.length<=60);
  assert(samples.some(s=>s.maxFrameGapMs>0 && s.surfaces.some(r=>r.fps>0)));
  await report.delete();
  await monitor.press("Escape");
  await page.locator("html[data-render-monitor]").waitFor({ state: "detached" });
  assert.equal(await monitor.count(), 0);
  await page.locator("[data-workspace-add]").first().click();
  await page.locator(".xv-blank-workspace").waitFor();
  await page.keyboard.press("Control+k");
  await page.locator(".xv-palette__input").fill("webgpu");
  await page.locator(".xv-palette__item").filter({ hasText: "渲染监控" }).click();
  await monitor.getByText(/打开 3D 场景/).waitFor();
  assert.ok(await monitor.evaluate(el => document.activeElement === el));
  assert.deepEqual(await page.evaluate(() => {
    const enabled = () => document.documentElement.dataset.renderMonitor === "open";
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
    const background = enabled();
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
    return [background, enabled()];
  }), [false, true]);

  // Isolate invalid and missing measurements. A GPU timing must never be
  // synthesized from CPU submission time, including after a backend change.
  await page.evaluate(() => {
    const host = document.createElement("section");
    host.dataset.camera = "probe";
    host.dataset.topic = "/synthetic/left";
    const canvas = document.createElement("canvas");
    Object.assign(canvas.dataset, {
      mediaBackend: "webgpu", mediaKind: "image", mediaFrames: "2", mediaSubmitMs: "1.2", mediaGpuMs: "3.7",
    });
    const overlay = document.createElement("canvas");
    overlay.dataset.overlayBackend = "webgl2";
    host.append(canvas, overlay);
    document.body.append(host);
  });
  const probe = monitor.locator('[data-monitor-camera="probe"]');
  await probe.getByText("3.70").waitFor();
  assert.match(await probe.innerText(), /叠加层 · WebGL2/);
  assert.equal(await probe.locator("td").nth(3).innerText(), "1.20");
  await page.locator("[data-camera=probe] canvas[data-media-backend]").evaluate(canvas => Object.assign(canvas.dataset, {
    mediaBackend: "2d", mediaFrames: "1", mediaGpuMs: "NaN", mediaSubmitMs: "-1", mediaFallback: "lost",
  }));
  await probe.getByText("渲染上下文丢失").waitFor();
  assert.deepEqual((await probe.locator("td").allTextContents()).slice(-3), ["—", "—", "—"]);
  await monitor.getByRole("button", { name: "关闭" }).click();
  await page.locator("html[data-render-monitor]").waitFor({ state: "detached" });
  await page.close();

  const wall = await openDrive("lang=en&theme=dark&skin=cockpit&desk=engineering");
  const cameras = wall.locator(".xv-wall [data-camera]");
  await cameras.nth(5).locator("[data-media-frames]").first().waitFor();
  await wall.locator('[data-shell-menu="Tools"]').click();
  await wall.getByRole("button", { name: "Render monitor" }).click();
  const dialog = wall.getByRole("dialog", { name: "Render monitor" });
  const cameraRows = dialog.locator("[data-monitor-camera]");
  await cameraRows.nth(5).waitFor();
  assert.equal(await cameraRows.count(), await cameras.count());
  assert.match(await dialog.innerText(), /Hardware decoding cannot be confirmed/);
  assert.deepEqual(await cameraRows.locator("bdi").allTextContents(), await cameras.evaluateAll(cells => cells.map(c => c.dataset.label)));
  for (const width of [1440, 715, 360]) {
    await wall.setViewportSize({ width, height: 720 });
    assert.ok(await dialog.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const scroll = el.querySelector(".xv-rm-scroll");
      return rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight && scroll.scrollWidth <= scroll.clientWidth;
    }));
  }
  await dialog.getByRole("button", { name: "Close" }).click();
  await wall.locator("html[data-render-monitor]").waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  console.log("OK render monitor: playback, metrics, fallback, tools, search, empty workspace, camera wall and cleanup");
} finally {
  await browser.close();
}
