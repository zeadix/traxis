/**
 * A1 加载去重 e2e：同一个 pack 文件在打开包的过程中只允许被请求一次。
 *
 * 背景：ensurePacksForChannels 由工作区 / 3D 面板 / Plot 面板三处并发调用，
 * 修复前三处都看到 has_pack=false 而各自下载同一文件——实测打开 304MB 的包
 * 传输 587MB，单个 pack 被下 3 遍。
 *
 * 判据用请求事件次数（而不是传输字节）：即使浏览器缓存挡住了重复传输，
 * 重复请求本身也说明去重失效。两种布局都测，覆盖重复最严重的场景。
 *
 * 这是整包装载（?sparse=0）的契约：远程包默认按块取数，同一个 pack 天然会有多个区间请求。
 * 依赖公开样例 /samples/drive；不可用时跳过。
 */
import { chromium } from "playwright";
import fs from "node:fs";
import { packageAvailable } from "./lib/pkg.mjs";

const BASE = "http://localhost:5183";
const PKG = "/samples/drive";

if (!(await packageAvailable(BASE, PKG))) {
  console.log(`SKIP 加载去重用例：${PKG} 不可访问（需要真实数据包）`);
  process.exit(0);
}

const layoutB64 = Buffer.from(fs.readFileSync("e2e/fixtures/layout-drive-all.json", "utf8"), "utf8")
  .toString("base64")
  .replace(/\+/g, "-")
  .replace(/\//g, "_")
  .replace(/=+$/, "");

async function measure(label, url) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const errors = [];
  const reqs = [];
  page.on("request", (r) => {
    const u = r.url();
    if (u.includes(`${PKG}/tracks/`)) reqs.push(u.split("/").pop());
  });
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));

  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page
    .waitForFunction(() => (document.querySelector("[data-scene-stats]")?.getAttribute("data-scene-stats") ?? "").length > 4, null, { timeout: 120000 })
    .catch(() => {});
  // 等 pack 请求数稳定（连续 4 秒没有新请求），上限 60 秒
  let stable = 0;
  let last = -1;
  for (let i = 0; i < 120 && stable < 8; i++) {
    await page.waitForTimeout(500);
    if (reqs.length === last) stable++;
    else {
      stable = 0;
      last = reqs.length;
    }
  }

  // evaluate 的返回值会被序列化（Map 会变成空对象），所以只回传数组和普通字段
  const state = await page.evaluate((pkg) => {
    const entries = performance.getEntriesByType("resource").filter((r) => r.name.includes(`${pkg}/tracks/`));
    const perFile = new Map();
    for (const r of entries) perFile.set(r.name.split("/").pop(), r.encodedBodySize || 0);
    return {
      scene: document.querySelector("[data-scene-stats]")?.getAttribute("data-scene-stats") ?? "",
      bytes: entries.reduce((s, r) => s + (r.encodedBodySize || 0), 0),
      // 去重后应有的字节数：同一文件的 encodedBodySize 相同
      expected: [...perFile.values()].reduce((a, b) => a + b, 0),
      tiles: [...new Set(Array.from(document.querySelectorAll(".mosaic-window-title")).map((t) => t.textContent?.trim().slice(0, 24)))].filter((t) => t && t !== "工作区").length,
    };
  }, PKG);

  const unique = [...new Set(reqs)];
  const dup = unique.filter((f) => reqs.filter((x) => x === f).length > 1);
  const expected = state.expected;
  const MB = (n) => (n / 1048576).toFixed(1);

  const ok = dup.length === 0 && state.scene.length > 4 && errors.length === 0;
  console.log(
    `[${label}] pack 请求 ${reqs.length} 次 / ${unique.length} 个文件；传输 ${MB(state.bytes)}MB（去重后应为 ${MB(expected)}MB）；面板数 ${state.tiles}；` +
      `3D: ${state.scene.slice(0, 26) || "(空)"}`,
  );
  if (dup.length) console.log(`  重复下载: ${dup.map((f) => `${f} ×${reqs.filter((x) => x === f).length}`).join("，")}`);
  console.log(`  JS 错误: ${errors.length ? errors.slice(0, 2) : "无"}`);
  await browser.close();
  return { ok, wastedRatio: expected ? state.bytes / expected : 0 };
}

const a = await measure("全部通道布局", `${BASE}/?pkg=${PKG}&sparse=0&layout=${encodeURIComponent(layoutB64)}`);
const b = await measure("默认布局", `${BASE}/?pkg=${PKG}&sparse=0`);

const ok = a.ok && b.ok;
console.log(
  ok
    ? `OK 加载去重通过（两种布局均无重复请求；流量/所需 = ${a.wastedRatio.toFixed(2)}×、${b.wastedRatio.toFixed(2)}×）`
    : "FAIL 加载去重：存在重复请求或面板未就绪",
);
process.exit(ok ? 0 : 1);
