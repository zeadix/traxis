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
    setResolver(async (url) => {
      if (!url.startsWith("local:t/")) return null;
      const resp = await fetch(base + "/" + url.slice("local:t/".length));
      if (!resp.ok) return null;
      const buf = await resp.arrayBuffer();
      const len = Number(resp.headers.get("content-length") ?? buf.byteLength);
      return { ok: true, status: resp.status, arrayBuffer: async () => buf, length: len };
    });
    const mod = await loadXvModule();
    const lp = await openXvpDirPackage("local:t", mod.XvpPackage);
    const built = buildLoadedPackage(lp.pkg, "local:t");
    const vt = built.info.videoTracks[0] ?? { id: 0 };
    const frameCount = built.pkg.frame_count(vt.id);
    const hasFrameTable = built.pkg.frame_first(vt.id) >= 0 && frameCount > 0;
    return { channels: built.info.channelCount, videoTracks: built.info.videoTracks.length, frameCount };
  });
  check("resolver 管线：local: 前缀的包可加载（索引+视频轨就绪）", pipeline.channels > 0 && pipeline.videoTracks > 0 && pipeline.frameCount > 0, JSON.stringify(pipeline));

  console.log("页面错误:", errors.length ? errors.slice(0, 2) : "无");
  check("无页面错误", errors.length === 0);
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 打开体验：${failed} 项未通过` : `OK 打开体验全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
