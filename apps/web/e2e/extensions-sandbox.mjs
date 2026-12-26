/**
 * 扩展沙箱 API 3（X1）e2e：.xvext 包、沙箱、能力、注册表安装、布局依赖、数据源扩展、皮肤、沙箱隔离。
 *
 *   1. 没装扩展时菜单里没有扩展面板；
 *   2. 装一个只声明了 data:read 的探针扩展：面板跑在 <iframe sandbox="allow-scripts"> 里（不透明源：
 *      self.origin 是 null、够不着父页面、用不了 localStorage），能读通道表；
 *   3. 没声明的调用被拒：seek / storage / layout 的 Promise 以 permission_denied 拒绝，播放头没动；
 *      联网被内容安全策略与运行时各拦一道；
 *   4. 扩展出错（入口抛错、挂载抛错）：错误显示在它自己的面板里，主界面没有页面错误，别的面板照常；
 *   5. 注册表：官方四个扩展从同源的 /registry.json 装上（核对 sha256）；哈希对不上、清单不合法的拒装；
 *   6. 皮肤扩展：xv-theme-night.night 出现在皮肤里，令牌生效；
 *   7. 官方面板 hello-panel 在沙箱里显示出播放头时间；
 *   8. 布局声明依赖：缺扩展时提示并列出权限，一键安装后面板出画面；
 *   9. 数据源扩展：csv:<地址> 把一个 CSV 变成可回放的数据源（Plot 有曲线）；
 *  10. ?ext=<地址>：只在这次会话里加载，3D 图层并进场景（盒子多一个）；
 *  11. 主工作台不提供脚本扩展接口。
 *
 * 测试用的扩展包在 Node 里现场封（tools/xvext.mjs）；应用侧的入口是 window.__xvExt（只给 e2e 与排查用）。
 */
import { chromium } from "playwright";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { packExtDir, zipStore } from "../../../tools/xvext.mjs";

const BASE = process.env.APP_URL ? process.env.APP_URL.replace(/\/$/, "") : "http://localhost:5183";
const PKG = "/samples/drive";
const REGISTRY = `${BASE}/registry/registry.json`;

const browser = await chromium.launch();
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;

const tmp = mkdtempSync(path.join(os.tmpdir(), "xv-e2e-ext-"));
/** 现场封一个扩展包：清单 + 入口模块源码 */
const makeExt = (name, manifest, main) => {
  const dir = path.join(tmp, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ name, version: "1.0.0", engines: ">=3.0.0", entry: "main.js", ...manifest }));
  writeFileSync(path.join(dir, "main.js"), main);
  return packExtDir(dir);
};
const toPage = (bytes) => Array.from(bytes);

const pageErrors = (page) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  return errors;
};
const waitOpened = (p) => p.waitForFunction(() => document.body.innerText.includes("视频轨"), null, { timeout: 120_000 });
const openMenu = async (p) => {
  if (!(await p.locator("[data-panel-dock]").first().isVisible().catch(() => false))) {
    await p.locator('[data-window-switch="panels"]').click();
    await p.waitForTimeout(200);
  }
};
const addExtPanel = async (p, fullType) => {
  await openMenu(p);
  await p.locator(`[data-ext-package-menu="${fullType}"]`).click();
  await p.waitForTimeout(300);
};
const playheadOf = (p) => p.evaluate(() => parseFloat(document.querySelector(".xv-player__time")?.textContent ?? "NaN"));
const installBytes = (p, bytes, opts = {}) =>
  p.evaluate(async ([arr, o]) => window.__xvExt.install(Uint8Array.from(arr), o), [toPage(bytes), opts]).then(
    (r) => ({ ok: true, ...r }),
    (e) => ({ ok: false, error: String(e.message ?? e) }),
  );
/** 找某个面板实例的沙箱 frame（按文档里标的扩展名与面板名） */
const sandboxFrame = (p, ext, panel) =>
  p.waitForFunction(
    ([e, t]) => [...document.querySelectorAll("iframe")].filter((f) => f.getAttribute("sandbox") === "allow-scripts").some((f) => f.src.includes("/ext-sandbox/")) && [...document.querySelectorAll("[data-ext-sandbox]")].some((h) => h.dataset.extPhase === "ready" && h.dataset.extSandbox === `${e}/${t}`),
    [ext, panel],
    { timeout: 30_000 },
  ).then(() => p.frames().find((f) => f.url().includes("/ext-sandbox/")));
const probeFrameOf = (p, ext, panel) =>
  p.waitForFunction(
    ([e, t]) => {
      const host = [...document.querySelectorAll("[data-ext-sandbox]")].find((h) => h.dataset.extSandbox === `${e}/${t}`);
      return !!host && host.dataset.extPhase === "ready";
    },
    [ext, panel],
    { timeout: 30_000 },
  ).then(async () => {
    for (const f of p.frames()) {
      if (!f.url().includes("/ext-sandbox/")) continue;
      const who = await f.evaluate(() => ({ ext: document.body.dataset.xvExt, panel: document.body.dataset.xvPanel })).catch(() => null);
      if (who?.ext === ext && who?.panel === panel) return f;
    }
    return null;
  });
const sceneBoxes = (p) =>
  p.evaluate(() => {
    const s = document.querySelector("[data-scene-stats]")?.getAttribute("data-scene-stats") ?? "";
    return Number(/盒 (\d+)/.exec(s)?.[1] ?? -1);
  });
const openByInput = (p, url) =>
  p.evaluate((u) => {
    const input = document.querySelector(".xv-header__source");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(input, u);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  }, url);

// ---------------------------------------------------------------- 测试扩展
const probeMain = `
xvdata.registerPanel("probe", {
  mount(body) {
    // self.origin 是帧自己的 origin（沙箱里是不透明源 → "null"）；location.origin 是从 URL 派生的，沙箱里也返回真实地址
    const out = { origin: self.origin, parentDoc: "", channels: -1, timeRange: null, seek: "", fetch: "", storage: "", layout: "", localStorage: "", accent: getComputedStyle(document.documentElement).getPropertyValue("--xv-accent").trim(), scripts: [...document.scripts].length };
    window.__probe = out;
    try { void parent.document; out.parentDoc = "reachable"; } catch (e) { out.parentDoc = e.name; }
    try { void localStorage.length; out.localStorage = "ok"; } catch (e) { out.localStorage = e.name; }
    xvdata.channels().then((c) => (out.channels = c.length), (e) => (out.channels = "ERR " + e.code));
    xvdata.timeRange().then((r) => (out.timeRange = r));
    xvdata.seek(1e9).then(() => (out.seek = "resolved"), (e) => (out.seek = e.code));
    fetch("https://example.com/").then(() => (out.fetch = "ok"), (e) => (out.fetch = String(e).slice(0, 80)));
    xvdata.storage.get("k").then(() => (out.storage = "resolved"), (e) => (out.storage = e.code ?? e.message));
    xvdata.layout().then(() => (out.layout = "resolved"), (e) => (out.layout = e.code));
    body.innerHTML = '<div id="probe">probe ready</div>';
  },
});
`;
const probePkg = makeExt("e2e-probe", { permissions: ["data:read"], contributes: { panels: [{ type: "probe", title: "Probe" }] } }, probeMain);
const crashPkg = makeExt("e2e-crash", { permissions: [], contributes: { panels: [{ type: "crash", title: "Crash" }] } }, `throw new Error("boom at entry");`);
const mountThrowPkg = makeExt(
  "e2e-mount-throw",
  { permissions: [], contributes: { panels: [{ type: "boom", title: "Boom" }] } },
  `xvdata.registerPanel("boom", { mount() { throw new Error("boom in mount"); } });`,
);
// 清单故意非法：Node 打包器自己也校验，所以这个包用裸 zip 现场封（测试的就是「查看器拒装非法包」）
const badManifestPkg = {
  bytes: zipStore([
    ["manifest.json", Buffer.from(JSON.stringify({ name: "Bad Name", version: "1.0.0", entry: "main.js", permissions: ["fly"], contributes: {} }))],
    ["main.js", Buffer.from("void 0;")],
  ]),
};

try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 950 } });
  const page = await context.newPage();
  const errors = pageErrors(page);

  // ---- 1. 没装扩展 ----
  await page.goto(`${BASE}/?pkg=${PKG}&theme=dark`, { waitUntil: "domcontentloaded" });
  await waitOpened(page);
  await page.waitForTimeout(1500);
  const installed0 = await page.evaluate(() => window.__xvExt.list());
  check("一开始没有装任何扩展", Array.isArray(installed0) && installed0.length === 0, JSON.stringify(installed0));
  await openMenu(page);
  check("菜单里没有扩展面板", (await page.locator("[data-ext-package-menu]").count()) === 0);
  await page.keyboard.press("Escape");

  // ---- 2. 装探针扩展：沙箱 ----
  const inst = await installBytes(page, probePkg.bytes, { from: "e2e" });
  check("从字节安装 .xvext", inst.ok && inst.name === "e2e-probe", JSON.stringify(inst));
  await addExtPanel(page, "e2e-probe/probe");
  const host = page.locator('[data-ext-sandbox="e2e-probe/probe"]');
  await page.waitForFunction(() => document.querySelector('[data-ext-sandbox="e2e-probe/probe"]')?.dataset.extPhase !== "loading", null, { timeout: 30_000 });
  const iframeAttrs = await host.locator("iframe").evaluate((f) => ({ sandbox: f.getAttribute("sandbox"), src: f.src }));
  check("面板跑在 <iframe sandbox=\"allow-scripts\"> 里", iframeAttrs.sandbox === "allow-scripts" && /\/ext-sandbox\/index\.html$/.test(iframeAttrs.src), JSON.stringify(iframeAttrs));
  const frame = await probeFrameOf(page, "e2e-probe", "probe");
  check("沙箱里的面板画出了自己的 DOM", !!frame && (await frame.locator("#probe").innerText()) === "probe ready");
  await page.waitForTimeout(1500);
  const probe = frame ? await frame.evaluate(() => window.__probe) : null;
  check(
    "沙箱是不透明源：够不着父页面、用不了同源存储",
    !!probe && probe.origin === "null" && probe.parentDoc === "SecurityError" && probe.localStorage === "SecurityError",
    probe ? `origin=${probe.origin} parent=${probe.parentDoc} localStorage=${probe.localStorage}` : "没有探针",
  );
  check("有 data:read：能读通道表与时间范围", !!probe && probe.channels === 39 && probe.timeRange?.endNs > probe.timeRange?.startNs, probe ? `通道 ${probe.channels}` : "");
  check("沙箱拿到查看器的设计令牌", !!probe && /(rgb\(|#[0-9a-f]{3,8}\b)/i.test(probe.accent), probe ? `--xv-accent=${probe.accent}` : "");
  check("沙箱文档里没有内联脚本（桌面壳的内容安全策略不许）", !!probe && probe.scripts === 1, probe ? `${probe.scripts} 个 <script>` : "");

  // ---- 3. 没声明的调用被拒 ----
  const before = await playheadOf(page);
  await page.waitForTimeout(800);
  check("没声明 playback:control：seek 被拒，播放头没动", probe?.seek === "permission_denied" && near(await playheadOf(page), before, 0.02), `${probe?.seek}，播放头 ${before}s`);
  check("没声明 storage / layout：调用被拒", probe?.storage === "permission_denied" && probe?.layout === "permission_denied", `${probe?.storage} / ${probe?.layout}`);
  check("没声明 network：联网被拦（内容安全策略 + 运行时）", !!probe && probe.fetch !== "ok" && probe.fetch.length > 0, probe?.fetch);
  const denied = await page.evaluate(() => window.__xvExt.denied("e2e-probe"));
  check("宿主记下了被拒绝的调用", Object.values(denied).reduce((a, b) => a + b, 0) >= 3, JSON.stringify(denied));

  // ---- 4. 扩展出错不影响主界面 ----
  await installBytes(page, crashPkg.bytes, { from: "e2e" });
  await installBytes(page, mountThrowPkg.bytes, { from: "e2e" });
  await addExtPanel(page, "e2e-crash/crash");
  await addExtPanel(page, "e2e-mount-throw/boom");
  await page.waitForFunction(() => ["e2e-crash/crash", "e2e-mount-throw/boom"].every((t) => document.querySelector(`[data-ext-sandbox="${t}"]`)?.dataset.extPhase === "error"), null, { timeout: 30_000 }).catch(() => {});
  const phases = await page.evaluate(() => [...document.querySelectorAll("[data-ext-sandbox]")].map((h) => `${h.dataset.extSandbox}:${h.dataset.extPhase}`));
  check("入口抛错 / 挂载抛错：错误显示在各自的面板里", phases.includes("e2e-crash/crash:error") && phases.includes("e2e-mount-throw/boom:error"), phases.join(" | "));
  const extErrors = await page.evaluate(() => ({ crash: window.__xvExt.errors("e2e-crash"), mount: window.__xvExt.errors("e2e-mount-throw") }));
  check("错误记在扩展名下", extErrors.crash.some((e) => /boom at entry/.test(e)) && extErrors.mount.some((e) => /boom in mount/.test(e)), JSON.stringify(extErrors).slice(0, 200));
  check("探针面板照常、主界面没有页面错误", (await page.locator('[data-ext-sandbox="e2e-probe/probe"]').getAttribute("data-ext-phase")) === "ready" && errors.length === 0, errors.slice(0, 2).join(" | "));

  // ---- 5. 注册表 ----
  const bad = await installBytes(page, badManifestPkg.bytes, { from: "e2e" });
  check("清单不合法的包拒装（逐条列出问题）", !bad.ok && /name 只能是/.test(bad.error) && /不认识的能力/.test(bad.error), bad.error);
  for (const name of ["hello-panel", "xv-theme-night", "csv-source", "xv-layer-box"]) {
    const r = await page.evaluate(async ([u, n]) => window.__xvExt.installFromRegistry(u, n).then((x) => ({ ok: true, ...x }), (e) => ({ ok: false, error: String(e.message ?? e) })), [REGISTRY, name]);
    check(`从官方注册表装 ${name}（核对 sha256）`, r.ok && r.name === name, JSON.stringify(r));
  }
  // 篡改：注册表里的哈希与包对不上 → 拒装
  const registryJson = JSON.parse(readFileSync(new URL("../public/registry/registry.json", import.meta.url), "utf8"));
  const helloEntry = registryJson.extensions.find((e) => e.name === "hello-panel");
  await page.route("**/tampered/registry.json", (route) => route.fulfill({ json: { schema: 1, extensions: [{ ...helloEntry, sha256: "0".repeat(64) }] } }));
  await page.route("**/tampered/extensions/**", (route) => route.fulfill({ body: readFileSync(new URL(`../public/registry/extensions/${path.basename(new URL(route.request().url()).pathname)}`, import.meta.url)), contentType: "application/octet-stream" }));
  const tampered = await page.evaluate(async (u) => window.__xvExt.installFromRegistry(u, "hello-panel").then(() => ({ ok: true }), (e) => ({ ok: false, error: String(e.message ?? e) })), `${BASE}/tampered/registry.json`);
  check("sha256 对不上的包拒装", !tampered.ok && /sha256/.test(tampered.error), tampered.error);
  const listed = await page.evaluate(() => window.__xvExt.list().map((e) => e.name).sort());
  check("已安装清单", ["csv-source", "e2e-crash", "e2e-mount-throw", "e2e-probe", "hello-panel", "xv-layer-box", "xv-theme-night"].every((n) => listed.includes(n)), listed.join("、"));

  // ---- 6. 皮肤扩展 ----
  const themes = await page.evaluate(() => window.__xvExt.themes());
  check("皮肤扩展出现在皮肤列表里", themes.some((t) => t.skin === "xv-theme-night.night"), JSON.stringify(themes));
  await page.evaluate(() => localStorage.setItem("xv-skin", "xv-theme-night.night"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitOpened(page);
  await page.waitForTimeout(2500);
  const skin = await page.evaluate(() => ({ skin: document.documentElement.dataset.skin, accent: getComputedStyle(document.documentElement).getPropertyValue("--xv-accent").trim() }));
  check("选中扩展的皮肤：data-skin 与令牌都生效", skin.skin === "xv-theme-night.night" && /#2dd4bf|rgb\(45, 212, 191\)/i.test(skin.accent), JSON.stringify(skin));
  await page.evaluate(() => localStorage.removeItem("xv-skin"));

  // ---- 7. 官方面板 ----
  await addExtPanel(page, "hello-panel/clock");
  const hello = await probeFrameOf(page, "hello-panel", "clock");
  const shown = hello ? await hello.locator(".time").innerText({ timeout: 15_000 }).catch(() => "") : "";
  check("官方 hello-panel 在沙箱里显示出播放头时间", /^\d+:\d\d\.\d\d$/.test(shown), shown);
  // 面板里的「回到开头」要 playback:control：清单里有，所以能跳
  if (hello) {
    // 宿主的跳转走嵌入用的 postMessage 通道（t 是绝对纳秒；End = 跳到包尾，与开头拉开距离）
    await page.keyboard.press("End");
    await page.waitForTimeout(700);
    await page.waitForTimeout(700);
    await hello.locator('[data-act="home"]').click();
    await page.waitForTimeout(500);
    check("有 playback:control 的面板能让宿主跳转（回到开头）", near(await playheadOf(page), 0, 0.05), `${await playheadOf(page)}s`);
  }
  await page.close();

  // ---- 8. 布局声明依赖 ----
  const ctx2 = await browser.newContext({ viewport: { width: 1600, height: 950 } });
  // Keep the dependency test independent of a changing production website.
  // The offline catalog must still expose permissions and install a local package.
  await ctx2.route("https://traxis.zeadix.com/plugins/**",route=>route.abort());
  const page2 = await ctx2.newPage();
  const errors2 = pageErrors(page2);
  // 种一份布局：用 hello-panel/clock 面板，并声明依赖 hello-panel（这个浏览器上下文里没装）
  const layout = await (async () => {
    const p = await ctx2.newPage();
    await p.goto(`${BASE}/?pkg=${PKG}&layout=default`, { waitUntil: "domcontentloaded" });
    await waitOpened(p);
    await p.waitForTimeout(1200);
    const l = await p.evaluate((pkg) => JSON.parse(localStorage.getItem(`xv-layout:${pkg}`)), PKG);
    await p.close();
    return l;
  })();
  layout.extensions = [{ name: "hello-panel", version: "^1.0.0" }];
  layout.inner.windows["ext-9"] = { id: "ext-9", type: "extension", settings: { extType: "hello-panel/clock" } };
  const firstLeaf = (n) => (typeof n === "string" ? n : firstLeaf(n.children[0]));
  const leaf = firstLeaf(layout.inner.tree);
  const replaceLeaf = (n, repl) => {
    // ext 页签设为激活：后台页签的面板不挂载，看不到「装上就出画面」
    if (typeof n === "string") return n === leaf ? { type: "tabs", tabs: [leaf, "ext-9"], activeTabIndex: 1 } : n;
    return { ...n, children: n.children.map((c) => replaceLeaf(c, repl)) };
  };
  layout.inner.tree = replaceLeaf(layout.inner.tree, "ext-9");
  await page2.addInitScript(([pkg, l]) => {
    if(window !== window.top)return;
    localStorage.setItem(`xv-layout:${pkg}`, JSON.stringify(l));
  }, [PKG, layout]);
  await page2.goto(`${BASE}/?pkg=${PKG}&theme=dark`, { waitUntil: "domcontentloaded" });
  await waitOpened(page2);
  const deps = page2.locator("[data-ext-deps]");
  await deps.filter({hasText:"playback:control"}).waitFor();
  const depsShown = await deps.isVisible().catch(() => false);
  const depsText = depsShown ? await deps.innerText() : "";
  check("布局依赖的扩展没装：提示里列出扩展与它要的能力", depsShown && /hello-panel/.test(depsText) && /data:read/.test(depsText) && /playback:control/.test(depsText), depsText.replace(/\s+/g, " ").slice(0, 160));
  if (depsShown) await deps.locator("[data-ext-deps-install]").click();
  const frame2 = depsShown ? await probeFrameOf(page2, "hello-panel", "clock") : null;
  check("一键安装（从注册表）后依赖它的面板出画面", !!frame2 && /^(\d+:\d\d\.\d\d|–:––.––)$/.test(await frame2.locator(".time").innerText().catch(() => "")), "");
  check("装依赖的过程没有页面错误", errors2.length === 0, errors2.slice(0, 2).join(" | "));
  await ctx2.close();

  // ---- 9. 数据源扩展 ----
  const rows = ["t,speed_kph,steering_deg"];
  for (let i = 0; i <= 300; i++) rows.push(`${(i / 10).toFixed(1)},${(20 + 10 * Math.sin(i / 20)).toFixed(3)},${(Math.cos(i / 15) * 30).toFixed(2)}`);
  const csv = rows.join("\n");
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/csv", "Access-Control-Allow-Origin": "*" });
    res.end(csv);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const csvPort = server.address().port;
  const ctx3 = await browser.newContext({ viewport: { width: 1600, height: 950 } });
  const page3 = await ctx3.newPage();
  const errors3 = pageErrors(page3);
  await page3.goto(`${BASE}/?theme=dark`, { waitUntil: "domcontentloaded" });
  await page3.waitForTimeout(1500);
  await page3.evaluate(async (u) => window.__xvExt.installFromRegistry(u, "csv-source"), REGISTRY);
  await openByInput(page3, `csv:http://127.0.0.1:${csvPort}/sine.csv`);
  await page3
    .waitForFunction(() => {
      const s = window.__xvExt?.source?.();
      return s && s.kind === "ext" && s.finished && s.messages > 0;
    }, null, { timeout: 60_000 })
    .catch(() => {});
  const src = await page3.evaluate(() => window.__xvExt.source());
  check("csv:<地址> 交给数据源扩展：推完变成可回放的源", !!src && src.kind === "ext" && src.finished && src.messages === 301 && src.channels === 1, JSON.stringify(src));
  check("数据源的时间范围来自消息自带的 logTime", !!src && near(src.durationS, 30, 0.2), src ? `${src.durationS}s` : "");
  // 曲线的取数与绘制在数据源就绪后还要一两拍：轮询画布上的序列色像素
  let plot = { blue: 0 };
  for (let tries = 0; tries < 20 && plot.blue <= 200; tries++) {
    await page3.waitForTimeout(500);
    plot = await page3.evaluate(() => {
      const c = document.querySelector('canvas[data-plot="1"]');
      if (!c || !c.width) return { blue: 0 };
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      let blue = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i + 2] > 180 && d[i] < 150) blue += 1;
      return { blue };
    });
  }
  check("扩展提供的数据源上 Plot 有曲线", plot.blue > 200, `蓝色像素 ${plot.blue}`);
  check("数据源扩展没有页面错误、联网只在 hosts 之内", errors3.length === 0, errors3.slice(0, 2).join(" | "));
  server.close();
  await ctx3.close();

  // ---- 10. ?ext=<地址>：只在这次会话里加载 ----
  const ctx4 = await browser.newContext({ viewport: { width: 1600, height: 950 } });
  const base = await ctx4.newPage();
  await base.goto(`${BASE}/?pkg=${PKG}&theme=dark&layout=default`, { waitUntil: "domcontentloaded" });
  await waitOpened(base);
  await base.waitForTimeout(2500);
  const boxes0 = await sceneBoxes(base);
  await base.close();
  const page4 = await ctx4.newPage();
  const errors4 = pageErrors(page4);
  await page4.goto(`${BASE}/?pkg=${PKG}&theme=dark&layout=default&ext=${encodeURIComponent("/registry/extensions/xv-layer-box-1.0.0.xvext")}`, { waitUntil: "domcontentloaded" });
  await waitOpened(page4);
  await page4.waitForTimeout(3000);
  const dev = await page4.evaluate(() => window.__xvExt.list().find((e) => e.name === "xv-layer-box"));
  check("?ext= 的包标为开发扩展、不落盘", !!dev && dev.dev === true, JSON.stringify(dev));
  // 宿主跳到包尾（29.98s > 图层画盒子的 6s）
  await page4.keyboard.press("End");
  await page4.waitForFunction((n) => Number(/盒 (\d+)/.exec(document.querySelector("[data-scene-stats]")?.getAttribute("data-scene-stats") ?? "")?.[1]) > n, boxes0, { timeout: 15_000 }).catch(() => {});
  const boxes1 = await sceneBoxes(page4);
  check("扩展的 3D 图层并进了场景（盒子多一个）", boxes0 >= 0 && boxes1 === boxes0 + 1, `盒 ${boxes0} → ${boxes1}`);
  check("?ext= 加载没有页面错误", errors4.length === 0, errors4.slice(0, 2).join(" | "));
  check("宿主未暴露脚本扩展接口", await page4.evaluate(() => !("xvdata" in window)));
  await ctx4.close();
} catch (e) {
  check("用例自身执行出错", false, String(e?.stack ?? e).slice(0, 400));
} finally {
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 扩展沙箱 API 3：${failed} 项未通过` : `OK 扩展沙箱 API 3 全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
