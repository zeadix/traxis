/**
 * F1/F2 打开体验 e2e：
 *  - 最近打开：打开菜单出现「最近打开」条目，点击即重新打开；
 *  - 本地目录按钮按能力显隐（Chromium 有 showDirectoryPicker → 显示）；
 *  - 本地目录解析层（xFetch resolver）：用映射到真实样例的 resolver 走 open 路径，验证包能加载并解出视频帧。
 */
import { chromium } from "playwright";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 120)));

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

try {
  await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=light", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  await page.waitForTimeout(1500);

  // ---- 1. 最近打开：登记后打开菜单出现条目 ----
  await page.evaluate(() => {
    localStorage.setItem(
      "xv-recent",
      JSON.stringify([{ url: "/ros-samples/misc-ros2", name: "misc-ros2", ts: Date.now() }]),
    );
  });
  await page.goto("http://localhost:5183/?pkg=/no-such.xvp&theme=light", { waitUntil: "domcontentloaded" });
  await page.locator(".xv-blank-workspace").waitFor();
  await page.locator("#xv-open-menu").click();
  const recent = page.locator(".xv-source-recent button").first();
  await recent.waitFor();
  check("打开菜单显示最近打开的示例名称", (await recent.innerText()).includes("ROS2 混合"));
  await recent.click();
  await page.locator("[data-panel-id]").first().waitFor();
  check("最近条目点击即重新打开", !(await page.locator(".xv-neterror").count()));

  await page.locator("#xv-open-menu").click();
  const picker = await page.evaluate(() => typeof window.showDirectoryPicker === "function");
  const directory = page.locator("#xv-source-list").getByRole("button",{name:/目录/});
  check("本地目录按钮按能力启用", await directory.isEnabled() === picker);
  await page.keyboard.press("Escape");
  await page.getByRole("button",{name:"工具",exact:true}).click();
  await page.getByRole("button",{name:"通过本地服务打开 XVP"}).click();
  check("转换提示放在工具菜单的本地服务指南中", (await page.locator("[data-xv-quickstart]").innerText()).includes("convert-batch"));
  await page.keyboard.press("Escape");

  // ---- 4. 解析层管线：xFetch resolver 指向真实样例 → 走 local: 前缀加载并解出视频帧 ----
  const pipeline = await page.evaluate(async () => {
    const { setResolver } = await import("/src/xfetch.ts");
    const { openXvpDirPackage, buildLoadedPackage } = await import("/src/loader.ts");
    const { loadXvModule } = await import("/src/wasm.ts");
    const base = "/samples/drive"; // 有视频轨的包：验证解出真实帧
    const factory = Promise.withResolvers();
    const gate = Promise.withResolvers();
    const reads = new Set();
    setResolver(async (url) => {
      if (!url.startsWith("local:t/")) return null;
      reads.add(url);
      await gate.promise;
      const resp = await fetch(base + "/" + url.slice("local:t/".length));
      if (!resp.ok) return null;
      const buf = await resp.arrayBuffer();
      const len = Number(resp.headers.get("content-length") ?? buf.byteLength);
      return { ok: true, status: resp.status, arrayBuffer: async () => buf, length: len };
    });
    const mod = await loadXvModule();
    const opening = openXvpDirPackage("local:t", factory.promise);
    // Neither read may wait for the other or for WASM to be ready.
    await new Promise(resolve => setTimeout(resolve, 0));
    const parallel = reads.has("local:t/manifest.json") && reads.has("local:t/index.bin");
    gate.resolve();
    factory.resolve(mod.XvpPackage);
    const lp = await opening;
    const built = buildLoadedPackage(lp.pkg, "local:t");
    const vt = built.info.videoTracks[0] ?? { id: 0 };
    const frameCount = built.pkg.frame_count(vt.id);
    const hasFrameTable = built.pkg.frame_first(vt.id) >= 0 && frameCount > 0;
    setResolver(null);
    return { channels: built.info.channelCount, videoTracks: built.info.videoTracks.length, frameCount, parallel };
  });
  check("resolver 管线：local: 前缀的包可加载（索引+视频轨就绪）", pipeline.channels > 0 && pipeline.videoTracks > 0 && pipeline.frameCount > 0, JSON.stringify(pipeline));

  check("清单与索引在 WASM 就绪前并行读取", pipeline.parallel);
  const recovery = await page.evaluate(async () => {
    const {setResolver} = await import("/src/xfetch.ts");
    const {openXvpDirPackage} = await import("/src/loader.ts");
    const results = [];
    try {
      for (const bad of ["manifest.json", "index.bin", "wasm", "cancel"]) {
        const caller = new AbortController();
        const factory = Promise.withResolvers();
        const pending = new Map();
        let constructed = false;
        setResolver(async (url, {signal}) => {
          const job = Promise.withResolvers();
          pending.set(url.split("/").pop(), {...job, signal});
          return job.promise;
        });
        const opening = openXvpDirPackage("local:blocked", factory.promise, caller.signal)
          .then(() => "opened", e => e.name === "AbortError" ? "cancel" : e.message);
        await new Promise(resolve => setTimeout(resolve, 0));
        if (pending.size !== 2) throw Error("Expected two concurrent directory metadata reads");
        if (bad === "cancel") caller.abort();
        if (bad === "wasm") factory.reject(Error("wasm"));
        else factory.resolve(class { constructor() { constructed = true; } });
        const empty = {ok:true, status:200, length:0, arrayBuffer:async () => new ArrayBuffer(0)};
        if (bad === "cancel") for (const job of pending.values()) job.resolve(empty);
        else pending.get(bad)?.resolve(null);
        const message = await opening;
        const aborted = pending.size === 2 && [...pending.values()].every(job => job.signal.aborted);
        // A resolver can ignore cancellation and fail later. Its rejection is
        // still observed by the original open, never a window-level error.
        for (const job of pending.values()) job.reject(Error("late"));
        results.push(!constructed && aborted && caller.signal.aborted === (bad === "cancel") &&
          (bad.endsWith(".json") || bad.endsWith(".bin") ?
            message.includes("HTTP 404") && message.includes(bad) : message === bad));
      }
    } finally { setResolver(null); }
    return results;
  });
  check("元数据失败保留原错并取消其他读取，切源时不构造包", recovery.every(Boolean), JSON.stringify(recovery));

  const bundle = await page.evaluate(async () => {
    const {setResolver} = await import("/src/xfetch.ts");
    const {openXvpBundle} = await import("/src/loader.ts");
    const tick = () => new Promise(resolve => setTimeout(resolve, 0));
    const results = [];
    try {
      for (const mode of ["wasm", "fallback", "cancel", "index"]) {
        const caller = new AbortController();
        const factory = Promise.withResolvers();
        const pending = new Map();
        let constructed = false;
        setResolver(async (_, {rangeHeader, signal}) => {
          const job = Promise.withResolvers();
          pending.set(rangeHeader, {...job, signal});
          return job.promise;
        });
        const opening = openXvpBundle("local:blocked.xvp", factory.promise, caller.signal)
          .then(pkg => pkg ? "opened" : "fallback", e => e.name === "AbortError" ? "cancel" : e.message);
        await tick();
        const probe = pending.get("bytes=-65536");
        if (!probe || pending.size !== 1) throw Error("Expected one suffix read in parallel with WASM");
        if (mode === "wasm") factory.reject(Error("wasm"));
        else {
          factory.resolve({
            XvpPackage:class {constructor() { constructed = true; }},
            bundle_dir: () => JSON.stringify([{name:"index.bin",offset:0,len:2},{name:"manifest.json",offset:3,len:2}]),
          });
          if (mode === "fallback") probe.resolve(null);
          else {
            const suffix = new Uint8Array(65536);
            suffix.set([80,75,5,6], suffix.length-22);
            probe.resolve({ok:true,status:206,length:suffix.length,contentRange:"bytes 65536-131071/131072",
              arrayBuffer:async () => suffix.buffer});
            await tick();
            if (pending.size !== 3) throw Error("Expected both entry reads");
            if (mode === "cancel") caller.abort();
            pending.get("bytes=0-1").resolve(mode === "cancel" ?
              {ok:true,status:206,length:2,contentRange:"bytes 0-1/131072",arrayBuffer:async () => new ArrayBuffer(2)}
              : null);
          }
        }
        const status = await opening;
        results.push(!constructed && caller.signal.aborted === (mode === "cancel") &&
          (mode === "index" ? status.includes("HTTP 404") : status === mode) &&
          [...pending.values()].every(job => job.signal.aborted === (mode !== "fallback")));
        for (const job of pending.values()) job.reject(Error("late"));
      }
    } finally { setResolver(null); }
    return results;
  });
  check("单文件尾部与 WASM 并行加载，目录回退及中止完整", bundle.every(Boolean), JSON.stringify(bundle));

  console.log("页面错误:", errors.length ? errors.slice(0, 2) : "无");
  check("无页面错误", errors.length === 0);
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 打开体验：${failed} 项未通过` : `OK 打开体验全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
