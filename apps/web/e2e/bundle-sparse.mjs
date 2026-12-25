/**
 * 单文件包（.xvp，ZIP/store）按块取数回归。
 *
 * 单文件包里各个 pack 是 bundle 里的条目：取数的区间要换算成条目在文件里的偏移，条目长度
 * 在中央目录里（不必问服务器）。回归的几个坑：
 *  - 超过 64KiB 的单文件包打不开（中央目录解析把绝对偏移当成了尾部切片的下标）；
 *  - 帧 worker 起不来（它按目录包的规律去取 <地址>/index.bin），视频只能回退主线程解码；
 *  - 面板拿到的是门面对象，按包实例记的条目表认不出它——请求落到了 <地址>/tracks/… 上，
 *    开发服回的 SPA 页面被当成页数据装进了 pack；
 *  - pack 末尾不是整页：按页算的请求区间伸到了下一条目里。
 *
 * 断言：打开正常、帧 worker 在、视频与普通消息轨都按块取（零整包）、面板有数据；
 * 所有请求都是按条目区间的 206，没有一个越出条目边界，没有 HEAD，没有按目录规律拼的地址；
 * 二次打开零网络；离线整包后断网可开（worker=0：开发服下 worker 脚本离线装不上）；
 * 换包后视频恢复。
 *
 * 样本：/ros-samples/misc-ros2.xvp（14KB，无视频）；.dev-samples/drive-<uuid>.xvp（6.4MB，4 路视频 +
 * 2 条普通消息轨，开跑前由 lib/mkbundle.mjs 从公开样例 /samples/drive 现封——同一份数据的两种外壳，
 * 行为应当一致）。开发服提供不了它时（部署镜像里没有 .dev-samples）跳过它那部分。
 */
import { chromium } from "playwright";
import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { makeBundle } from "./lib/mkbundle.mjs";
import { shownVideoCanvases, waitForVideos } from "./lib/video.mjs";

const BASE = process.env.APP_URL || "http://localhost:5183";
const SMALL = "/ros-samples/misc-ros2.xvp";
const bundleName = `drive-${randomUUID()}.xvp`;
const BIG = "/" + bundleName;
const BUNDLE_FILE = path.resolve(".dev-samples", bundleName);
const OTHER = "/ros-samples/markers-ros2";
const QUERY = process.env.BUNDLE_QUERY ?? "";

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

/** 单文件样例在不在（Vite 对未知路径回退首页且 200，不能只看状态码） */
async function bundleServed(path) {
  try {
    const resp = await fetch(`${BASE}${path}`, { method: "HEAD", signal: AbortSignal.timeout(10000) });
    return resp.ok && !(resp.headers.get("content-type") ?? "").includes("text/html") && Number(resp.headers.get("content-length")) > 0;
  } catch {
    return false;
  }
}

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1600, height: 950 } });
const mb = (n) => `${(n / 1e6).toFixed(2)}MB`;

// Each run owns one temporary bundle. Never overwrite an existing local recording.
let created = false;
function createBundle() {
  const bytes = makeBundle(path.resolve("public/samples/drive"));
  mkdirSync(path.dirname(BUNDLE_FILE), {recursive:true});
  const fd = openSync(BUNDLE_FILE, "wx");
  created = true;
  try {
    writeFileSync(fd, bytes);
  } finally {
    closeSync(fd);
  }
}

/** 记录打到某个单文件包上的请求：方法、区间、响应状态、响应体长度 */
function watch(page, path) {
  const reqs = [];
  page.on("response", async (r) => {
    if (new URL(r.url()).pathname !== path) return;
    let len = Number(r.headers()["content-length"]);
    if (!Number.isFinite(len)) {
      try {
        len = (await r.body()).length;
      } catch {
        return;
      }
    }
    reqs.push({ method: r.request().method(), range: r.request().headers()["range"] ?? "", status: r.status(), len, failed: false });
  });
  page.on("requestfailed", (r) => {
    if (new URL(r.url()).pathname !== path) return;
    reqs.push({ method: r.request().method(), range: r.request().headers()["range"] ?? "", status: 0, len: 0, failed: true, error: r.failure()?.errorText });
  });
  return reqs;
}
/** 按目录规律拼的地址（<包>/index.bin、<包>/tracks/…、<包>/manifest.json） */
function watchMisaddressed(page, path, out) {
  page.on("request", (r) => {
    const u = new URL(r.url()).pathname;
    if (u.startsWith(`${path}/`) && /index\.bin$|manifest\.json$|tracks\//.test(u)) out.push(`${r.method()} ${u.slice(path.length)}`);
  });
}

const newPage = async () => {
  const page = await context.newPage();
  // The Vite module graph can exceed Chromium's default 250-entry resource buffer.
  await page.addInitScript(() => performance.setResourceTimingBufferSize(2048));
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  return { page, errors };
};
const openByInput = async (page, url) => {
  if (await page.locator("dialog[data-launch]").isVisible()) await page.keyboard.press("Escape");
  await page.locator("#xv-open-menu").click();
  await page.locator("[data-open-url]").click();
  const input = page.locator("#xv-address-form .xv-header__source");
  await input.fill(url);
  await input.press("Enter");
};
const waitOpened = (page) => page.waitForFunction(() => document.body.innerText.includes("视频轨") || document.body.innerText.includes("轨道"), null, { timeout: 120_000 });

const stats = (page) => page.evaluate(async () => {
  const raw = await window.__xvPackStats();
  return raw.main ? raw : { ...raw, main: raw };
});
const plotState = (page) =>
  page.evaluate(() => {
    const tile = document.querySelector("[data-panel-type=plot]");
    const text = (tile?.textContent ?? "").replace(/\s+/g, " ");
    const c = document.querySelector('canvas[data-plot="1"]');
    let blue = 0;
    if (c) {
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      for (let i = 0; i < d.length; i += 4) if (d[i + 2] > 180 && d[i] < 150) blue += 1;
    }
    return {
      blue,
      count: Number(tile?.querySelector("[data-plot-count]")?.dataset.plotCount ?? 0),
      error: (text.match(/Error: [^添]{0,60}/) ?? [])[0] ?? "",
    };
  });
const videoCanvases = shownVideoCanvases;
const rawHasBytes = (page) => page.evaluate(() => /\d+ 字节/.test(document.body.innerText));
const alerts = (page) => page.evaluate(() => [...document.querySelectorAll('[role="alert"]')].map((n) => (n.textContent ?? "").replace(/\s+/g, " ").slice(0, 90)).filter(Boolean));

/**
 * 条目表（经页面里的 wasm 解析尾部得来，与打开时的口径一致）。开发服与预览服都能跑：
 * 用页面已经加载过的那份 wasm 胶水模块（开发服是 /src/wasm-pkg/xv_wasm.js，预览服是打包出来的
 * /assets/xv_wasm-*.js）。
 */
const bundleEntries = (page, path) =>
  page.evaluate(
    async (p) => {
      const url = performance
        .getEntriesByType("resource")
        .map((r) => r.name)
        .find((u) => /\/(src\/wasm-pkg\/xv_wasm\.js|assets\/xv_wasm-[\w-]+\.js)(\?|$)/.test(u));
      if (!url) throw new Error("页面没有加载过 wasm 模块");
      const mod = await import(url);
      await mod.default?.();
      const resp = await fetch(p, { headers: { Range: "bytes=-65536" } });
      return JSON.parse(mod.bundle_dir(new Uint8Array(await resp.arrayBuffer())));
    },
    path,
  );

/** 请求是否都守规矩：全是 GET 206；除尾部探测外每个区间都完整落在某个条目里 */
function auditRequests(reqs, entries) {
  const bad = [];
  let bytes = 0;
  for (const r of reqs) {
    bytes += r.len;
    if (r.failed) bad.push(`失败 ${r.method()} ${r.range} ${r.error}`);
    else if (r.method !== "GET") bad.push(`${r.method()} ${r.range}`);
    else if (r.status !== 206) bad.push(`${r.status} ${r.range}`);
    else if (r.range.startsWith("bytes=-")) continue;
    else {
      const m = /^bytes=(\d+)-(\d+)$/.exec(r.range);
      const inside = m && entries.some((e) => Number(m[1]) >= e.offset && Number(m[2]) <= e.offset + e.len - 1);
      if (!inside) bad.push(`越出条目 ${r.range}`);
    }
  }
  return { bad: [...new Set(bad)], bytes };
}

try {
  // ---------------- 小样例（仓库自带） ----------------
  if (!(await bundleServed(SMALL))) {
    console.log(`SKIP 单文件包：样例 ${SMALL} 不可访问`);
    process.exit(0);
  }
  {
    const { page, errors } = await newPage();
    const reqs = watch(page, SMALL);
    const mis = [];
    watchMisaddressed(page, SMALL, mis);
    // This fixture is a snapshot. Request the generic layout to test Plot decoding too.
    await page.goto(`${BASE}/?pkg=${SMALL}&layout=default&theme=dark${QUERY}`, { waitUntil: "domcontentloaded" });
    await waitOpened(page);
    await page.waitForTimeout(2500);
    const entries = await bundleEntries(page, SMALL);
    const a = auditRequests(reqs, entries);
    check("小样例：请求都是条目区间内的 206，没有 HEAD、没有目录式的地址", a.bad.length === 0 && mis.length === 0, [...a.bad, ...mis].slice(0, 3).join(" | ") || `${reqs.length} 个请求`);
    const plot = await plotState(page);
    check("小样例：Plot 数据已解出", plot.count > 0 && !plot.error, `count ${plot.count} ${plot.error}`);
    check("小样例：按块懒加载已开启", (await page.evaluate(() => window.__xvPkg.block_lazy)) === true);
    check("小样例：无页面错误、无告警", errors.length === 0 && (await alerts(page)).length === 0, errors.slice(0, 2).join(" | "));
    await page.close();
  }

  // ---------------- 带视频的单文件包（公开样例现封） ----------------
  createBundle();
  if (!(await bundleServed(BIG))) {
    console.log(`SKIP 带视频的单文件包部分：${BIG} 不可访问（开发服按 .dev-samples/ 提供；镜像里没有这个目录）`);
  } else {
    const fileSize = Number((await fetch(`${BASE}${BIG}`, { method: "HEAD" })).headers.get("content-length"));
    const { page, errors } = await newPage();
    await page.goto(`${BASE}/favicon.ico`, { waitUntil: "domcontentloaded" }).catch(() => {});
    await page.evaluate(async () => {
      for (const n of await caches.keys()) await caches.delete(n);
    });
    const reqs = watch(page, BIG);
    const mis = [];
    watchMisaddressed(page, BIG, mis);
    // Keep the exact dev-server revision or production chunk URL used by the viewer.
    let recommendModule;
    page.on("request", request => {
      const url = new URL(request.url());
      if (request.resourceType() === "script" && url.origin === new URL(BASE).origin &&
          /\/(src\/pro\/RecommendationPanel\.tsx|assets\/RecommendationPanel-[\w-]+\.js)$/.test(url.pathname)) {
        recommendModule = url.href;
      }
    });
    await page.goto(`${BASE}/?pkg=${BIG}&theme=dark${QUERY}`, { waitUntil: "domcontentloaded" });
    await waitOpened(page);
    await page.waitForTimeout(6000);
    const entries = await bundleEntries(page, BIG);
    const s0 = await stats(page);
    const plot0 = await plotState(page);
    check("大样例打开：帧 worker 在（索引经条目给了 worker）", s0.main !== undefined && s0.main !== s0, s0.main ? "" : "无 worker");
    check("视频按块取（零整包）", s0.videoDenseBytes === 0 && s0.videoResident > 0 && s0.videoResident < s0.videoTotal * 0.5, `常驻 ${mb(s0.videoResident)} / ${mb(s0.videoTotal)}，稠密 ${mb(s0.videoDenseBytes)}`);
    check("普通消息轨按块取（主线程零整包）", s0.main.denseBytes === 0 && s0.main.resident > 0, `常驻 ${mb(s0.main.resident)}，稠密 ${mb(s0.main.denseBytes)}`);
    check("面板有数据：Raw 有消息、Plot 有曲线", (await rawHasBytes(page)) && plot0.blue > 200 && !plot0.error, `蓝色像素 ${plot0.blue}，${plot0.error || `count ${plot0.count}`}`);
    check("稳态没有错误、没有告警、没有出现「未装载」", errors.length === 0 && (await alerts(page)).length === 0 && !/未装载/.test(await page.evaluate(() => document.body.innerText)), errors.slice(0, 2).join(" | "));
    const video0 = await videoCanvases(page);
    check("4 路视频出画面", video0 >= 4, `${video0} 块`);
    // 打开期间的请求（取回条目表那次也在里面，同样落在条目内）
    const a0 = auditRequests(reqs, entries);
    check("请求都是条目区间内的 206，没有一个越出条目边界", a0.bad.length === 0, a0.bad.slice(0, 3).join(" | ") || `${reqs.length} 个请求`);
    check("没有 HEAD、没有按目录规律拼的地址", mis.length === 0 && !reqs.some((r) => r.method === "HEAD"), mis.slice(0, 3).join(" | "));
    // 公开样例只有 6.6MB，随包布局里的 Plot 画整段曲线、那条轨（占文件 2/3）每一块都要读，打开几秒后
    // 传输量就接近整个文件（Plot 的整段查询会把相邻的缺页并成一次请求，所以单次响应可以有整个条目那么大）。
    // 这里防的是「把包当成一个文件整个下下来」：区间都在条目内（上一条已经查过），总量也到不了整个文件
    check("没有把整个文件下下来", a0.bytes < fileSize * 0.95, `${mb(a0.bytes)} / 文件 ${mb(fileSize)}（${((a0.bytes / fileSize) * 100).toFixed(0)}%）`);

    // 二次打开：零网络
    reqs.length = 0;
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitOpened(page);
    await page.waitForTimeout(6000);
    const plot1 = await plotState(page);
    const net1 = reqs.filter((r) => !r.failed).length;
    check("二次打开零网络请求", net1 === 0, `${net1} 个`);
    check("二次打开面板照常有数据", plot1.blue > 200 && !plot1.error && (await rawHasBytes(page)) && (await videoCanvases(page)) >= 4, `蓝色像素 ${plot1.blue}，视频 ${await videoCanvases(page)}`);

    // 离线整包（工具菜单）→ 断网打开
    await page.locator('[data-shell-menu="工具"]').click();
    await page.waitForTimeout(200);
    await page.evaluate(() => Array.from(document.querySelectorAll(".xv-menu-item")).find((b) => b.textContent === "离线整包")?.click());
    // 等它做完：缓存里的条目数不再增长，或者出现提示
    let settled = false;
    for (let i = 0; i < 120 && !settled; i++) {
      await page.waitForTimeout(1000);
      settled = await page.evaluate(() => /离线整包(完成|失败)/.test(document.body.innerText));
    }
    const toast = await page.evaluate(() => (document.body.innerText.match(/离线整包(完成|失败)[^\n]{0,60}/) ?? [])[0] ?? "");
    check("离线整包完成（超过单个缓存条目上限的文件按块存）", settled && /完成/.test(toast), toast);

    await page.close();

    const off = await newPage();
    const offReqs = watch(off.page, BIG);
    await off.page.goto(`${BASE}/?theme=dark&worker=0${QUERY}`, { waitUntil: "domcontentloaded" });
    // Only load application code before going offline. Keep the recording unopened
    // until the user enters its URL, and count all bundle requests from page creation.
    await off.page.evaluate(() => import("/src/wasm.ts").then((m) => m.loadXvModule())).catch(() => {});
    if (recommendModule) await off.page.evaluate(async url => { await import(url); }, recommendModule);
    await off.page.waitForTimeout(2500); // 启动时的自动打开先落定
    await context.setOffline(true);
    await openByInput(off.page, BIG);
    const opened = await waitOpened(off.page).then(() => true).catch(() => false);
    await off.page.waitForTimeout(6000);
    const so = await stats(off.page);
    const ploto = await plotState(off.page);
    check("断网后能打开（尾部门录、索引、各条目都从缓存来）", opened, opened ? "" : "60 秒内没打开");
    check(
      "断网后面板有数据、视频出画面",
      ploto.count > 0 && !ploto.error && (await rawHasBytes(off.page)) && (await videoCanvases(off.page)) >= 4,
      `count ${ploto.count} ${ploto.error}，视频 ${await videoCanvases(off.page)}`,
    );
    check("断网时没有落到网络上的数据请求", offReqs.length === 0, offReqs.slice(0, 3).map((r) => `${r.method()} ${r.range}`).join(" | "));
    check("断网时仍按块取（零整包）", so.denseBytes === 0 && so.packs.some((p) => p.sparse), `稠密 ${mb(so.denseBytes)}`);
    check("断网过程无页面错误", off.errors.length === 0, off.errors.slice(0, 2).join(" | "));
    await context.setOffline(false);
    await off.page.close();

    // 换包：单文件 → 目录包 → 单文件（取数的寻址随包换）
    const { page: p3, errors: err3 } = await newPage();
    await p3.goto(`${BASE}/?pkg=${BIG}&theme=dark${QUERY}`, { waitUntil: "domcontentloaded" });
    await waitOpened(p3);
    await p3.waitForTimeout(1500);
    await openByInput(p3, OTHER);
    await p3.waitForFunction((u) => window.__xvPkg?.info?.url === u, OTHER, { timeout: 60_000 });
    await p3.waitForTimeout(1500);
    // 目录包身上没有条目表：上一包的寻址不会带到它身上
    const otherIsBundle = await p3.evaluate(() => !!window.__xvPkg.__xvBundleEntries);
    await openByInput(p3, BIG);
    await p3.waitForFunction((u) => window.__xvPkg?.info?.url === u, BIG, { timeout: 60_000 });
    await waitForVideos(p3, 4, 30_000); // 超时按当时的数量计
    const video3 = await videoCanvases(p3);
    const s3 = await stats(p3);
    check("换回单文件包：视频恢复出画面、仍按块取数", video3 >= 4 && s3.denseBytes === 0 && (s3.main?.denseBytes ?? 0) === 0, `${video3} 块画布`);
    check("换成目录包后不带上一包的条目表", otherIsBundle === false);
    check("换包过程无页面错误", err3.length === 0, err3.slice(0, 2).join(" | "));
    await p3.close();
  }
} catch (e) {
  check("用例自身执行出错", false, String(e).slice(0, 200));
} finally {
  if (created) unlinkSync(BUNDLE_FILE);
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 单文件包按块取数：${failed} 项未通过` : `OK 单文件包按块取数全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
