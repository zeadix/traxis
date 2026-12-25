/**
 * 错误呈现 e2e（B5）：视频解码失败时显示遮罩 + 图标 + 原因 + 建议（不再是裸异常文字压画面），
 * 正常播放时不再有后端调试标签。
 *
 * 解码失败用 addInitScript 注入的假 VideoDecoder 触发：configure 时立刻回调 error
 * （demo 包是 AVC，不走 isConfigSupported 分支）。
 */
import { chromium } from "playwright";
import { waitForVideos } from "./lib/video.mjs";

const browser = await chromium.launch();
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

try {
  // ---- 场景 1：解码器一配置就报错 → 遮罩 + 原因 + 建议 ----
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  await page.addInitScript(() => {
    class FakeVideoDecoder {
      constructor({ error }) {
        this._error = error;
      }
      configure() {
        this._error?.(new DOMException("Decoding failed", "EncodingError"));
      }
      decode() {}
      reset() {}
      close() {}
      static isConfigSupported() {
        return Promise.resolve({ supported: true, config: {} });
      }
    }
    window.VideoDecoder = FakeVideoDecoder;
  });
  await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=light", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  await page.waitForTimeout(2500);

  const shown = await page.evaluate(() => {
    const video = document.querySelector('[data-panel-type="video"]');
    if (!video) return null;
    const alert = video.querySelector('[role="alert"]');
    return {
      hasAlert: !!alert,
      bgInline: alert ? alert.style.background : "",
      text: alert?.textContent ?? "",
    };
  });
  check("解码失败显示遮罩（role=alert）", !!shown?.hasAlert, JSON.stringify(shown)?.slice(0, 80));
  check("遮罩垫了底色（不是红字压画面）", !!shown && shown.bgInline.includes("color-mix"), shown?.bgInline);
  check("原因说得清楚", !!shown && shown.text.includes("视频数据无法解码"), shown?.text);
  check("带可执行的建议", !!shown && shown.text.includes("重新转换"), shown?.text);

  // 页面上所有视频面板都有遮罩（每个面板一个解码器）
  const maskCount = await page.evaluate(() => document.querySelectorAll('[data-panel-type="video"] [role="alert"]').length);
  check("每个视频面板都有自己的错误遮罩", maskCount >= 4, `${maskCount} 个`);
  check("无页面错误", errors.length === 0, errors.slice(0, 2).join(" | "));
  await page.close();

  // ---- 场景 2：正常解码 → 无遮罩、无调试标签，画面在播 ----
  const page2 = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors2 = [];
  page2.on("pageerror", (e) => errors2.push(String(e).slice(0, 160)));
  await page2.goto("http://localhost:5183/?pkg=/samples/drive&theme=light", { waitUntil: "domcontentloaded" });
  await page2.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  const shown2 = await waitForVideos(page2);
  check("正常解码相机面板出画面", shown2, shown2 ? "" : "120 秒内没等到全部相机面板出画面");
  // pack 按需加载完成时会重挂载面板（短暂消失），一次性查询可能扑空：轮询到相机面板回来再量
  const normal = await (
    await page2.waitForFunction(
      () => {
        const video = document.querySelector('[data-panel-type="video"]');
        if (!video) return null;
        return {
          alerts: video.querySelectorAll('[role="alert"]').length,
          debugLabel: /canvas2d|webgpu/i.test(video.textContent ?? ""),
        };
      },
      null,
      { timeout: 30_000 },
    )
  ).jsonValue();
  check("正常解码无错误遮罩", normal.alerts === 0);
  check("调试后端标签已去掉", normal.debugLabel === false, JSON.stringify(normal));
  check("无页面错误（正常路径）", errors2.length === 0);
  await page2.close();
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 错误呈现：${failed} 项未通过` : `OK 错误呈现全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
