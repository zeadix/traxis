/**
 * K2 Foxglove WebSocket 客户端 e2e（mock bridge）：
 *  - 连接 → serverInfo/advertise → 话题行出现（json + cdr 两通道）；
 *  - 订阅 → 二进制 messageData 解析（json 通道解码出 seq/v；计数增长）；
 *  - 服务调用（callService → serviceResponse 回显）。
 */
import { chromium } from "playwright";
import { connectMock, addLivePanel } from "./lib/live-window.mjs";
import { spawn } from "node:child_process";

const server = spawn(process.execPath, ["e2e/mock-foxglove.mjs"], { cwd: process.cwd(), stdio: "ignore" });
await new Promise((r) => setTimeout(r, 800));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

try {
  await page.goto((process.env.XV_BASE ?? "http://localhost:5183") + "/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  await page.waitForTimeout(1200);

  await addLivePanel(page, "topicGraph");
  const graph = page.locator("[data-graph-mode]");
  await graph.locator("button").first().waitFor({ timeout: 5000 });
  check("Offline graph", (await graph.getAttribute("data-graph-mode")) === "layout");
  await graph.locator("input").fill("speed_kph");
  await graph.locator("input").fill("");
  await connectMock(page, "foxglove", 9097);

  // advertise → 行表出现两个通道
  await page.waitForFunction(() => {
    const tile = document.querySelector('[data-panel-key="live"]');
    const text = tile?.textContent ?? "";
    return text.includes("/mock/json") && text.includes("/mock/cdr");
  }, { timeout: 20_000 });
  check("advertise → 话题行出现（json + cdr）", true);

  await page.waitForFunction(()=>document.querySelector('[data-graph-mode="bridge"]')?.textContent.includes("/consumer_node"),null,{timeout:5000});
  check("Graph merges publisher and subscriber deltas", (await graph.innerText()).includes("/sensor_node"));

  // 订阅 json 通道 → 二进制 messageData 解析、计数增长
  await page.evaluate(() => {
    const tile = document.querySelector('[data-panel-key="live"]');
    const row = Array.from(tile.querySelectorAll("span")).find(el => el.textContent === "/mock/json")?.parentElement;
    const cb = row?.querySelector('input[type="checkbox"]');
    if (cb && !cb.checked) cb.click();
  });
  await page.waitForTimeout(2000);
  // 行结构：checkbox + topic span + type span + count span + hz span
  const counts = await page.evaluate(() => {
    const tile = document.querySelector('[data-panel-key="live"]');
    const topicSpan = Array.from(tile?.querySelectorAll("span") ?? []).find((el) => el.textContent === "/mock/json");
    const row = topicSpan?.parentElement;
    const spans = Array.from(row?.querySelectorAll("span") ?? []).map((el) => el.textContent);
    const cb = row?.querySelector('input[type="checkbox"]');
    return { count: Number(spans[2] ?? -1), sub: cb?.checked ?? false };
  });
  check("订阅 json 通道：二进制帧接收并计数（count > 0）", counts.count > 0, JSON.stringify(counts));

  // 服务调用 → 回显
  await page.evaluate(() => {
    const tile = document.querySelector('[data-panel-key="live"]');
    const svcInput = tile.querySelector('input[value="/rosapi/topics"]');
    if (svcInput) {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      setter.call(svcInput, "/mock/echo");
      svcInput.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    const tile = document.querySelector('[data-panel-key="live"]');
    Array.from(tile.querySelectorAll("button")).find((b) => b.textContent === "调用")?.click();
  });
  await page.waitForTimeout(1200);
  const svcShown = await page.evaluate(() => {
    const tile = document.querySelector('[data-panel-key="live"]');
    return tile?.textContent?.includes("mock/echo") ?? false;
  });
  check("服务调用 → serviceResponse 回显", svcShown);

  check("无 JS 错误", errors.length === 0, errors.slice(0, 2).join(" | "));
} finally {
  await browser.close();
  server.kill();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL K2 Foxglove 客户端：${failed} 项未通过` : `OK K2 Foxglove 客户端全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
