/** P3 实时连接 e2e：rosbridge 连接 → 订阅 → 收到消息（频率统计）。 */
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
  await page.waitForTimeout(1500);
  const connected = await live.locator("[data-live-state=open]").filter({hasText:"已连接"}).isVisible();

  await live.locator('input[placeholder="/topic"]').fill("/scan");
  await live.locator('input[placeholder="sensor_msgs/msg/LaserScan"]').fill("sensor_msgs/msg/LaserScan");
  await live.getByRole("button", {name:"订阅",exact:true}).click();
  await page.waitForTimeout(2000);

  const stats = await live.evaluate(tile => {
    const text = tile.innerText;
    const hz = text.match(/([\d.]+)Hz/)?.[1];
    const subCount = text.match(/已订阅 (\d+) 个话题/)?.[1];
    return { hz, subCount, hasTopic: text.includes("/scan") };
  });
  console.log("连接:", connected, "统计:", JSON.stringify(stats));
  const topic = live.locator('input[placeholder="/topic"]');
  await topic.fill("  SCn  ");
  await topic.press("Enter");
  const suggested = await topic.inputValue() === "/scan";
  console.log("已发现话题补全", suggested);
  let reconnected=false;
  try {
    await live.getByRole("button",{name:"断开",exact:true}).click({timeout:4000});
    await live.getByText("连接已断开",{exact:true}).waitFor({timeout:4000});
    await live.getByRole("button",{name:"重新连接",exact:true}).click({timeout:4000});
    await live.locator("[data-live-state=open]").filter({hasText:"已连接"}).waitFor({timeout:5000});
    reconnected=true;
  } catch(error){console.error(error.message);}
  console.log("重新连接",reconnected);
  console.log("JS 错误:", errors.length ? errors.slice(0, 2) : "无");
  const ok = suggested && reconnected && connected && stats.hasTopic && Number(stats.subCount) >= 1 && Number(stats.hz) > 0 && errors.length === 0;
  console.log(ok ? "OK 实时连接（rosbridge 订阅 + 消息接收）通过" : "FAIL");
  process.exitCode = ok ? 0 : 1;
} finally {
  server.kill();
  await browser.close();
}
