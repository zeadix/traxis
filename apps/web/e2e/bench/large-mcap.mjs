import { chromium } from "playwright";
import { createServer } from "node:http";
import assert from "node:assert/strict";
const cat = (...parts) => Buffer.concat(parts);
const num = (n, len = 8) => {
  const b = Buffer.alloc(len);
  if (len === 8) b.writeBigUInt64LE(BigInt(n));
  else b.writeUIntLE(n, 0, len);
  return b;
};
const str = (s) => cat(num(Buffer.byteLength(s), 4), Buffer.from(s));
const record = (op, ...parts) => cat(num(op, 1), num(cat(...parts).length), ...parts);
const magic = Buffer.from([137, 77, 67, 65, 80, 48, 13, 10]);
import { readFile } from "node:fs/promises";
// Virtual dense source, no holes. A state channel and 2 MB of deterministic
// binary sensor data per second. Only requested records are materialized.
function makeSource(total) {
  const header = cat(magic, record(1, str(""), str("xv-dense-test")));
  const meta = cat(
    ...["json", "binary"].map((encoding, i) =>
      record(4, num(i + 1, 2), num(0, 2), str(i ? "/scan" : "/speed"), str(encoding), num(0, 4)),
    ),
  );
  const data = Buffer.alloc(2000000);
  let seed = 17;
  for (let i = 0; i < data.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    data[i] = seed >>> 24;
  }
  const ts = (i) => num(1700000000000000000n + BigInt(i) * 1000000000n);
  const chunk = (i) => {
    const message = (id, body) => record(5, num(id, 2), num(i, 4), ts(i), ts(i), body);
    const bytes = cat(message(1, Buffer.from(JSON.stringify({ speed: i % 9 }))), message(2, data));
    return record(6, ts(i), ts(i), num(bytes.length), num(0, 4), str(""), num(bytes.length), bytes);
  };
  const length = chunk(0).length;
  const n = Math.ceil(total / length);
  const indexes = [];
  for (let i = 0; i < n; i++)
    indexes.push(
      record(
        8,
        ts(i),
        ts(i),
        num(header.length + i * length),
        num(length),
        num(0, 4),
        num(0),
        str(""),
        num(length - 49),
        num(length - 49),
      ),
    );
  const end = record(15, num(0, 4));
  const tailAt = header.length + n * length;
  const tail = cat(end, meta, ...indexes, record(2, num(tailAt + end.length), num(0), num(0, 4)), magic);
  return {
    n,
    length,
    total: tailAt + tail.length,
    read(lo, hi) {
      if (lo >= tailAt) return tail.subarray(lo - tailAt, hi + 1 - tailAt);
      if (lo < header.length) return header.subarray(lo, hi + 1);
      const first = (lo - header.length) / length,
        count = (hi - lo + 1) / length;
      assert.ok(Number.isInteger(first) && Number.isInteger(count) && count <= 8);
      return cat(...Array.from({ length: count }, (_, i) => chunk(i + first)));
    },
  };
}
async function footprint(session) {
  const { processInfo } = await session.send("SystemInfo.getProcessInfo");
  const kb = await Promise.all(
    processInfo.map(async ({ id }) => {
      try {
        const info = await readFile("/proc/" + id + "/smaps_rollup", "utf8");
        return Number(/^Pss:\s+(\d+)/m.exec(info)[1]);
      } catch {
        return 0;
      }
    }),
  );
  return kb.reduce((a, b) => a + b, 0) * 1024;
}
for (const target of [10e9, 100e9]) {
  const src = makeSource(target);
  let requests = 0,
    received = 0;
  const server = createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Range, If-Range");
    res.setHeader("Access-Control-Expose-Headers", "Content-Range, ETag");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? "");
    if (!m) {
      res.writeHead(400);
      res.end();
      return;
    }
    const [lo, hi] = [+m[1], +m[2]];
    const bytes = src.read(lo, hi);
    assert.equal(bytes.length, hi - lo + 1);
    requests++;
    received += bytes.length;
    res.writeHead(206, {
      ETag: '"dense-v1"',
      "Content-Range": "bytes " + lo + "-" + hi + "/" + src.total,
      "Content-Length": bytes.length,
    });
    res.end(bytes);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch({ args: ["--enable-precise-memory-info"] });
  const session = await browser.newBrowserCDPSession();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const samples = [];
  let sampling = true;
  const monitor = (async () => {
    while (sampling) {
      samples.push(await footprint(session));
      await new Promise((r) => setTimeout(r, 150));
    }
  })();
  try {
    const url = "http://127.0.0.1:" + server.address().port + "/drive.mcap";
    const start = Date.now();
    await page.goto((process.env.XV_BASE ?? "http://localhost:5183") + "/?pkg=" + encodeURIComponent(url));
    const nav = page.locator(".xv-mcap-nav input[type=number]");
    await nav.waitFor({ timeout: 18000 });
    const openMs = Date.now() - start;
    const windows = [];
    for (const i of [0, Math.floor(src.n / 2), src.n - 9, 1, src.n - 8]) {
      if (i) {
        await nav.fill(String(i));
        await nav.press("Enter");
      }
      await page.waitForFunction(
        (i) =>
          window.__xvPkg?.start_time_ns() === 1700000000000000000 + i * 1e9 && window.__xvPkg.message_count() === 16,
        i,
        { timeout: 12000 },
      );
      await page.waitForTimeout(700);
      windows.push({
        i,
        pss: await footprint(session),
        heap: await page.evaluate(() => performance.memory.usedJSHeapSize),
      });
    }
    const playhead = () => page.evaluate(() => parseFloat(document.querySelector(".xv-player__time").textContent));
    const atStart = await playhead();
    assert.equal(atStart, src.n - 8);
    await page.locator('button[aria-label="播放"],button[aria-label="Play"]').first().click();
    await page.waitForTimeout(2200);
    const played = await playhead() - atStart;
    console.log(
      JSON.stringify({
        bytes: src.total,
        chunks: src.n,
        requests,
        received,
        openMs,
        played,
        windows,
        peakPss: Math.max(...samples),
        errors,
      }),
    );
    assert.ok(played > 1.5 && received < 90e6 && windows.every((w) => w.pss > 0));
    assert.deepEqual(errors, []);
  } catch (e) {
    console.error((await page.locator("body").innerText()).slice(-350));
    throw e;
  } finally {
    sampling = false;
    await monitor;
    await browser.close();
    server.close();
  }
}
