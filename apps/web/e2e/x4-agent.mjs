/**
 * X4.2 xvp-agent e2e：mock foxglove → xvp-agent（采集 + XVP/1 服务）→ 查看器走「XVP 实时流」
 * 连 agent → 工作台数据源切换 → 通道出现、Plot 出曲线、随实时数据增长。
 */
import { chromium } from "playwright";
import { connectMock, addLivePanel } from "./lib/live-window.mjs";
import {nativeBin} from "./lib/native.mjs";
import {once} from "node:events";
import {tmpdir} from "node:os";
import {join} from "node:path";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const WebSocket = require("ws");

const AGENT = nativeBin("xvp-agent");
if (!process.env.XV_AGENT) execFileSync("cargo", ["build", "-q", "-p", "xvp-agent"], {stdio:"inherit"});
const BASE = process.env.XV_BASE ?? "http://localhost:5183";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

// ---- 1. 协议直连冒烟：mock → agent → Node 的 XVP/1 客户端 ----
const mock = spawn(process.execPath, ["e2e/mock-foxglove.mjs"], { cwd: process.cwd(), stdio: "ignore" });
await new Promise((r) => setTimeout(r, 800));
const recordDir = fs.mkdtempSync(join(tmpdir(),"traxis-agent-e2e-"));
const compression = process.env.XV_AGENT_COMPRESSION ?? "none";
const agent = spawn(AGENT, ["--compression", compression, "--connect", "ws://localhost:9097", "--serve", "127.0.0.1:9121", "--record", recordDir, "--max-block-ms", "300"], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 2000));
try {
const protoOk = await new Promise((resolve) => {
  const ws = new WebSocket("ws://127.0.0.1:9121");
  const ev = { ack: null, deltas: 0, blocks: 0, compressed: 0, blockMagic: true };
  ws.on("open", () => {
    const send = (op, obj) => {
      const payload = Buffer.from(JSON.stringify(obj));
      const f = Buffer.alloc(5 + payload.length);
      f.writeUInt8(op, 0);
      f.writeUInt32LE(payload.length, 1);
      payload.copy(f, 5);
      ws.send(f);
    };
    send(1, { version: 1, pkgId: "live", sinceIndexSeq: 0 });
    send(2, { channelIds: [1, 3], t0: 0, t1: 0 });
  });
  ws.on("message", (data) => {
    const buf = Buffer.from(data);
    const op = buf[0];
    const payload = buf.subarray(5, 5 + buf.readUInt32LE(1));
    if (op === 16) ev.ack = JSON.parse(payload.toString());
    else if (op === 17) ev.deltas += 1;
    else if (op === 18) {
      ev.blocks += 1;
      if (payload[16 + 17] === 1) ev.compressed++;
      if (payload.subarray(16, 24).toString("hex") !== "5856424c4b303032") ev.blockMagic = false; // XVBLK002
    }
  });
  setTimeout(() => {
    ws.close();
    resolve(ev.ack?.live === true && ev.deltas > 0 && ev.blocks >= 3 && ev.blockMagic &&
      (compression === "zstd" ? ev.compressed > 0 : ev.compressed === 0));
  }, 4000);
});
check("协议冒烟：HELLO_ACK / INDEX_DELTA / 带正确魔数的 BLOCK", protoOk);

// ---- 2. 查看器走 XVP 实时流连 agent ----
  await page.goto(`${BASE}/?pkg=/samples/drive&theme=dark`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1000);
await connectMock(page, "xvp", 9121);
// 工作台数据源切换：通道出现
let channelsSeen = false;
for (let i = 0; i < 20; i++) {
  await page.waitForTimeout(500);
  channelsSeen = await page.evaluate(() => window.__xvPkg != null && window.__xvLiveDs == null &&
    document.querySelector("[data-panel-key=live] [data-live-state=open]") && window.__xvPkg.channels_json().includes("/mock/json"));
  if (channelsSeen) break;
}
check("XVP 流连上：工作台数据源切换（__xvPkg 就位）", channelsSeen);
const channelCount = await page.evaluate(() => (window.__xvPkg ? window.__xvPkg.channel_count() : -1));
check("通道表来自 agent 的索引增量", channelCount >= 2, `通道 ${channelCount}`);

// Plot：绑 /mock/json 的 seq → 曲线随实时数据增长
await addLivePanel(page, "plot");
await page.waitForTimeout(1200);
await page.evaluate(() => {
  const tile = document.querySelector('[data-panel-type="plot"]');
  const sel = tile.querySelector("select.xv-plot-field--chan");
  const opt = Array.from(sel.options).find((o) => o.textContent?.includes("/mock/json"));
  sel.value = opt.value;
  sel.dispatchEvent(new Event("change", { bubbles: true }));
});
await page.waitForTimeout(600);
await page.evaluate(() => {
  const tile = document.querySelector('[data-panel-type="plot"]');
  const inp = tile.querySelector("input.xv-plot-field--path");
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(inp, "seq");
    inp.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.waitForTimeout(400);
  // 添加曲线
  await page.evaluate(() => {
    const tile = document.querySelector('[data-panel-type="plot"]');
    Array.from(tile.querySelectorAll("button")).find((b) => b.textContent?.includes("曲线") || b.textContent?.includes("添加"))?.click();
  });
  // 窄面板的图例是 compact 模式（count 文本不渲染）：改用画布彩色像素断言
  let px1 = 0;
  let px2 = 0;
  let pxAttempt = "";
  const plotPixels = () =>
    page.evaluate(() => {
      const tile = document.querySelector('[data-panel-type="plot"]');
      const c = tile?.querySelector('canvas[data-plot="1"]');
      if (!c || !c.width) return { px: 0, w: 0 };
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      let px = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0 && !(d[i] === d[i + 1] && d[i + 1] === d[i + 2])) px++;
      return { px, w: c.width };
    });
  for (let i = 0; i < 16 && px1 === 0; i++) {
    await page.waitForTimeout(500);
    const r = await plotPixels();
    px1 = r.px;
    pxAttempt = r.w + "x";
  }
  // A growing auto-scaled curve can cover the same pixel count in two different frames.
  // Require a new message block and a changed, nonempty plot while the socket stays open.
  const count = await page.evaluate(() => window.__xvPkg.message_count());
  await page.waitForFunction(n => window.__xvPkg.message_count() > n, count, {timeout:8000});
  for (let i = 0; i < 16; i++) {
    await page.waitForTimeout(250);
    px2 = (await plotPixels()).px;
    if (px2 > 50 && px2 !== px1) break;
  }
  check("Plot 出曲线且随实时数据增长", px1 > 50 && px2 > 50 && px2 !== px1, "像素 " + px1 + " → " + px2 + "（" + pxAttempt + "）");
  check("全程无页面错误", errors.length === 0, errors.slice(0, 2).join(" | "));
} catch (e) {
  check("用例自身执行出错", false, String(e?.stack ?? e).slice(0, 300));
} finally {
  const stopped = agent.exitCode === null && !agent.signalCode ? once(agent,"exit") : Promise.resolve([]);
  agent.kill();
  mock.kill();
  await browser.close();
  const [exit] = await stopped;
  check("停止后正常生成 XVP 目录包", exit === 0 && fs.existsSync(join(recordDir,"index.bin")) && fs.existsSync(join(recordDir,"manifest.json")));
  fs.rmSync(recordDir, {recursive:true,force:true});
}
const failed = results.filter((r) => !r).length;
console.log(failed ? "FAIL X4 agent：" + failed + " 项未通过" : "OK X4 agent 全部通过（" + results.length + " 项）");
process.exitCode = failed ? 1 : 0;
