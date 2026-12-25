/** P4 e2e：XVP 流客户端（HELLO → INDEX_DELTA → BLOCK → 统计）。 */
import { chromium } from "playwright";
import { connectMock } from "./lib/live-window.mjs";
import { spawn } from "node:child_process";
const server = spawn(process.execPath, ["e2e/mock-xvp-server.mjs"], { cwd: process.cwd(), stdio: "ignore" });
await new Promise((r) => setTimeout(r, 900));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
try {
  await page.goto((process.env.XV_BASE ?? "http://localhost:5183") + "/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), null, { timeout: 120000 });
  await page.waitForTimeout(1200);
  const live = await connectMock(page, "xvp", 9100);
  await page.waitForTimeout(2500);

  const text = await live.innerText();
  console.log("状态文本:", text.slice(0, 200));
  console.log("JS 错误:", errors.length ? errors.slice(0, 2) : "无");
  const ok = await live.locator("[data-live-state=open]").filter({hasText:"已连接"}).isVisible() && /XVP \d+ 通道 \/ \d+ 块/.test(text) && errors.length === 0;
  console.log(ok ? "OK XVP 流（HELLO/INDEX_DELTA/BLOCK → 统计）通过" : "FAIL");
  process.exitCode = ok ? 0 : 1;
} finally {
  server.kill();
  await browser.close();
}
