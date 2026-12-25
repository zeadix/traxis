// Real byte ranges over a sparse MCAP. An opaque private record spans the hole.
import { chromium } from "playwright";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { sparse } from "./lib/indexed-mcap.mjs";
const browser = await chromium.launch({ args: ["--enable-precise-memory-info"] });
try {
  for (const total of [10e9, 100e9]) {
    const read = sparse(total);
    let transferred = 0,
      requests = 0;
    const server = createServer((req, res) => {
      const m = /^bytes=(\d*)-(\d+)$/.exec(req.headers.range ?? "");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Expose-Headers", "Content-Range");
      if (!m) {
        res.writeHead(400);
        res.end();
        return;
      }
      const [lo, hi] = m[1] ? [+m[1], +m[2]] : [total - Number(m[2]), total - 1];
      const payload = read(lo, hi);
      requests++;
      transferred += payload.length;
      res.writeHead(206, { "Content-Range": "bytes " + lo + "-" + hi + "/" + total, "Content-Length": payload.length });
      res.end(payload);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => {
      if (m.type() === "error") console.log(m.text().slice(0, 300));
    });
    try {
      const url = "http://127.0.0.1:" + server.address().port + "/drive.mcap";
      await page.goto((process.env.XV_BASE ?? "http://localhost:5183") + "/?pkg=" + encodeURIComponent(url));
      const nav = page.locator(".xv-mcap-nav");
      const input = nav.locator("input[type=number]");
      await input.waitFor({ timeout: 15000 });
      const check = async (start, count) => {
        await page.waitForFunction(
          ([s, n]) =>
            window.__xvPkg?.start_time_ns() === 1700000000000000000 + s * 1e9 && window.__xvPkg.message_count() === n,
          [start, count],
          { timeout: 10000 },
        );
      };
      await check(0, 64);
      await nav.locator("button").nth(1).click();
      await check(64, 64);
      if (process.env.XV_MCAP_SCREENSHOT && total === 100e9) {
        await page.waitForTimeout(500);
        await page.screenshot({ path: process.env.XV_MCAP_SCREENSHOT });
      }
      await nav.locator("button").first().click();
      await check(0, 64);
      const start = total === 100e9 ? 126 : 128;
      await input.fill(String(start));
      await input.press("Enter");
      await check(start, 130 - start);
      if (total === 100e9) {
        assert.equal(await page.locator(".xv-timeline").getAttribute("aria-valuemax"),"129");
        assert.equal(await page.locator(".xv-player__time").textContent(),"126.00s");
        const before = requests;
        await page.locator('button[aria-label="播放"],button[aria-label="Play"]').first().click();
        await page.waitForFunction(() => parseFloat(document.querySelector(".xv-player__time")?.textContent) > 127.8);
        // The first window should be ready before wrap and must not replace the active files yet.
        assert.equal(requests, before + 5);
        await check(126, 4);
        await check(0, 64);
        assert.equal(requests, before + 5);
        await page.waitForFunction(() => parseFloat(document.querySelector(".xv-player__time")?.textContent) > 0.4);
      }
      assert.ok(transferred < 200000);
      assert.deepEqual(errors, []);
      console.log(
        JSON.stringify({
          total,
          requests,
          transferred,
          heap: await page.evaluate(() => performance.memory.usedJSHeapSize),
        }),
      );
    } catch (e) {
      console.error(errors, (await page.locator("body").innerText()).slice(-600));
      throw e;
    } finally {
      await page.close();
      server.close();
    }
  }
} finally {
  await browser.close();
}
