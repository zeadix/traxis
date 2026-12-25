/** P4 e2e：发布 / 服务调用 / 参数设置（rosbridge）。 */
import { chromium } from "playwright";
import { connectMock } from "./lib/live-window.mjs";
import { spawn } from "node:child_process";
const server = spawn(process.execPath, ["e2e/mock-rosbridge.mjs"], { cwd: process.cwd(), stdio: "ignore" });
await new Promise((r) => setTimeout(r, 800));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
try {
  await page.goto((process.env.XV_BASE ?? "http://localhost:5183") + "/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), null, { timeout: 120000 });
  await page.waitForTimeout(1200);
  const live = await connectMock(page, "rosbridge", 9099);
  await live.locator("[data-live-state=open]").filter({hasText:"已连接"}).waitFor({timeout:5000});
  const action = async (name, confirmation) => {
    await live.getByRole("button", {name, exact:true}).click();
    await live.getByText(confirmation).first().waitFor({timeout:5000});
  };
  await live.locator('input[value="/cmd_vel"]').fill("/cmd_vel");
  await action("发送", "已发布 → /cmd_vel");
  await action("调用", '/rosapi/topics → {"ok":true');
  await action("设置", "已请求设置 /use_sim_time");
  const ok = errors.length === 0;
  if (!ok) console.error(errors);
  console.log(ok ? "OK 发布/服务/参数 通过" : "FAIL");
  process.exitCode = ok ? 0 : 1;
} finally {
  server.kill();
  await browser.close();
}
