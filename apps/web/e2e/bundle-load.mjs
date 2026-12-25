/**
 * E5 单文件包 e2e：打开 .xvp bundle（ZIP/store 单文件）。
 * 流程：尾部窗口 Range 读中央目录 → index.bin 条目 → 索引装载 → pack 按需条目读取。
 * 断言：工作台正常打开、面板工作、网络请求打到 .xvp 文件本身。
 */
import { chromium } from "playwright";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
await page.addInitScript(() => performance.setResourceTimingBufferSize(2048));
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

try {
  // This fixture is a snapshot. Request the generic layout to test Plot decoding too.
  await page.goto((process.env.APP_URL ?? "http://localhost:5183") + "/?pkg=/ros-samples/misc-ros2.xvp&layout=default&theme=dark", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("轨道") || document.body.innerText.includes("通道"), { timeout: 120_000 });
  await page.waitForTimeout(2500);

  const state = await page.evaluate(() => {
    const text = document.body.innerText;
    return {
      workspace: text.includes("工作区"),
      scene: text.includes("3D 场景"),
      stats: /轨道 \d+/.test(text),
    };
  });
  check("bundle 打开出工作台", state.workspace && state.stats, JSON.stringify(state));
  check("场景面板在", state.scene);

  // 网络：有打到 .xvp 的请求（索引/条目 Range 读取）
  const xvpBytes = await page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .filter((e) => e.name.endsWith("misc-ros2.xvp"))
      .reduce((a, e) => a + (e.transferSize || 0), 0),
  );
  check("读取来自 .xvp 文件本身", xvpBytes > 0, `${(xvpBytes / 1024).toFixed(1)}KB`);

  // 结构量面板工作（misc-ros2 有 scan/path 通道）：Plot 曲线数据已从 bundle 的 pack 解出
  const plotData = await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile"))
      .filter((x) => !x.querySelector(".mosaic-tile"))
      .find((x) => x.querySelector('[data-panel-type="plot"]'));
    // Compact legends expose the decoded count in the series tooltip.
    const label = tile?.querySelector(".xv-plot-legend [title*=' · n=']");
    return Number(label?.title.match(/ · n=(\d+)/)?.[1]) || 0;
  });
  check("bundle 包的 Plot 数据已解出", !!plotData, `count=${plotData}`);

  console.log("页面错误:", errors.length ? errors.slice(0, 3) : "无");
  check("无页面错误", errors.length === 0);
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 单文件包：${failed} 项未通过` : `OK 单文件包全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
