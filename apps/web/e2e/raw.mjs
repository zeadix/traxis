/** Raw 面板端到端：选择通道 -> 验证消息元数据 + hex 内容渲染。 */
import assert from "node:assert/strict";
import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto((process.env.XV_BASE ?? "http://localhost:5183") + "/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(1000);

// 选择第一个非视频通道
const option = await page.evaluate(() => {
  const sel = document.querySelector("[data-panel-type=raw] select");
  if (!sel) return null;
  const opt = Array.from(sel.options).find((o) => o.value !== "");
  return opt ? { value: opt.value, label: opt.textContent } : null;
});
if (!option) {
  console.log("无可选通道");
  process.exit(1);
}
await page.evaluate((v) => {
  const sel = document.querySelector("[data-panel-type=raw] select");
  sel.value = v;
  sel.dispatchEvent(new Event("change", { bubbles: true }));
}, option.value);
await page.waitForTimeout(1000);

const body = await page.evaluate(() => {
  const pre = document.querySelector("pre");
  return {
    hasPre: !!pre,
    preHead: pre?.textContent?.slice(0, 80),
    meta: document.querySelector("[data-raw-seq]")?.textContent,
    size: document.body.innerText.match(/\d+ 字节/)?.[0],
  };
});
console.log("Raw 面板:", JSON.stringify(body, null, 2));
assert.ok(body.hasPre && body.preHead && body.size);
assert.match(body.meta, /^序号 \d+$/);

// 播放中 Raw 面板随时间更新
const stamp = page.locator("[data-panel-type=raw] .xv-message-meta [title]").first();
const initial = await stamp.getAttribute("title");
await page.click('button[aria-label="播放"]');
await page.waitForFunction(t => {
  const current = document.querySelector("[data-panel-type=raw] .xv-message-meta [title]")?.title;
  return current && current !== t;
}, initial, {timeout:10000});
const updated = await stamp.getAttribute("title");
console.log("播放中时间戳更新:", updated);

if (errors.length) {
  console.log("页面错误:", errors.slice(0, 3));
  process.exit(1);
}
console.log("OK Raw 面板端到端通过");
await page.screenshot({ path: "e2e/shot-raw-panel.png" });
await browser.close();
