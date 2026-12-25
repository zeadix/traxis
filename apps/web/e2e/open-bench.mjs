/**
 * H2 打开/seek 基准：真实 xvdata serve（弱网模拟 --delay-ms / --bandwidth）。
 *
 * 对照阶段二退出标准（PRD P-01）：网络节流 100 Mbps / 20 ms 下——
 *   - 远程目录包首帧 < 1 s（硬断言）
 *   - 关键帧 seek < 300 ms（量测报告；受 9 软并发 GOP 页拉取影响，作为观测值）
 * 流量：稀疏模式下首帧只传 index + 首 GOP 页。样本：公开样例 /samples/drive（拷进临时目录给 xvdata serve）。
 *
 * 端口：动态取空闲端口。曾写死 5185——机器上另一个项目的开发服占着它时，xvdata serve
 * 起不来，而请求打到那边的 SPA 回退页（任何路径都 200 + 同一个 HTML），表现为
 * 「index 解码失败：invalid magic bytes」，根因被完全掩盖。
 */
import { chromium } from "playwright";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { seekDrive } from "./lib/seek.mjs";
import { waitForVideos } from "./lib/video.mjs";

/** 这套要现场构建 xvdata：没有 Rust 工具链就跳过（写明原因，不假装通过） */
if (spawnSync("cargo", ["--version"], { stdio: "ignore" }).status !== 0) {
  console.log("SKIP 打开基准：没有 cargo（这套用真实的 xvdata serve 做弱网模拟）");
  process.exit(0);
}

/** 只把公开样例拷进临时目录给 xvdata serve：public/ 里的私有样例不经过这个端口 */
const PUBLIC = path.join(mkdtempSync(path.join(os.tmpdir(), "xv-open-bench-")), "public");
cpSync(path.resolve("public/samples"), path.join(PUBLIC, "samples"), { recursive: true });
/** 取一个当前空闲的本地端口（探测完即关，随后交给 xvdata serve）。 */
const freePort = () =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
const browser = await chromium.launch();
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

/** xvdata serve 最近一段 stderr（启动失败时带进错误信息）。 */
let serverLog = "";
function startServer(port, delayMs, bandwidth) {
  serverLog = "";
  const child = spawn("cargo", ["run", "-q", "-p", "xv-cli", "--bin", "xvdata", "--", "serve", PUBLIC, "--port", String(port), "--delay-ms", String(delayMs), "--bandwidth", String(bandwidth)], { stdio: ["ignore", "pipe", "pipe"] });
  child.stderr.on("data", (d) => { serverLog = (serverLog + String(d)).slice(-400); });
  return child;
}

/**
 * 等服务就绪。判据是「这个端口上的服务确实在发我们的 index.bin」：Range 取前 8 字节比对
 * 魔数。只看状态码不够——别的服务（如开发服的 SPA 回退）对任何路径都回 200。
 */
async function waitForServer(child, port, timeoutMs = 120_000) {
  const MAGIC = "XVIDX002";
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    // 起不来就立刻报明确错误（端口占用等），不要等到首帧超时才发现
    if (child.exitCode !== null) {
      throw new Error(`xvdata serve 提前退出（exit ${child.exitCode}），端口 ${port} 被占用？\n${serverLog.trim()}`);
    }
    try {
      const r = await fetch(`http://localhost:${port}/samples/drive/index.bin`, { headers: { Range: "bytes=0-7" } });
      if (r.status === 206 && new TextDecoder().decode(await r.arrayBuffer()) === MAGIC) return;
    } catch {
      /* 未就绪 */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`server ${port} 未就绪`);
}

/**
 * 页面本体由 vite（localhost:5183）提供（HTML/模块），包数据经绝对 URL 指向
 * xvdata serve（待测的弱网服务器）。
 * 计时从「点击打开」开始——退出标准（首帧 < 1s）量的是打开管线，不含页面/wasm 引导。
 */
const firstFrameMs = async (page, pkgBase, query = "") => {
  await page.goto(`${process.env.XV_BASE ?? "http://localhost:5183"}/${query}`, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "domcontentloaded" });
  // waitForFunction 的第 2 个参数是传给页面的 arg，选项在第 3 个——写成第 2 个时超时不生效
  await page.waitForFunction(() => document.body.innerText.includes("内置样例") || document.body.innerText.includes("Built-in samples"), null, { timeout: 60_000 });
  const t0 = Date.now();
  // 语言无关：设值 + Enter（App 的输入框 Enter → setPkgUrl）
  await page.evaluate((u) => {
    const input = document.querySelector(".xv-header__source");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(input, u);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  }, pkgBase);
  // 相机面板画出第一帧为止（画过帧的画布尺寸才不是浏览器默认的 300×150）
  await waitForVideos(page, 1);
  return Date.now() - t0;
};

try {
  // 预编译 xv-cli（重复运行时缓存）
  spawnSync("cargo", ["build", "-q", "-p", "xv-cli", "--bin", "xvdata"], { timeout: 600_000 });

  // ---- 1. 节流档（100 Mbps / 20ms）----
  const portT = await freePort();
  const serverT = startServer(portT, 20, 12500);
  try {
    await waitForServer(serverT, portT);
    const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
    const ff = await firstFrameMs(page, `http://localhost:${portT}/samples/drive`, "?theme=dark&sparse=1");
    check(`节流 100Mbps/20ms：首帧 < 1s`, ff < 1000, `${ff}ms`);
    // 20 秒处是公开样例的关键帧，4 路画布都须落在相应的 PTS。
    if (!(await waitForVideos(page, 4, 10_000))) throw new Error("Four cameras did not initialize");
    const seek = await page.evaluate(seekDrive, 300);
    console.log(`节流 seek（关键帧，目标 < 300ms）：首路 ${seek.firstMs}ms，四路 ${seek.allMs}ms`);
    check("节流打开无页面错误", errors.length === 0, errors.slice(0, 2).join(" | "));
    await page.close();
  } finally {
    serverT.kill();
  }

  // ---- 2. 不限速基线 ----
  const portU = await freePort();
  const serverU = startServer(portU, 0, 0);
  try {
    await waitForServer(serverU, portU);
    const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
    const ff = await firstFrameMs(page, `http://localhost:${portU}/samples/drive`, "?theme=dark&sparse=1");
    check("不限速基线：首帧 < 2s", ff < 2000, `${ff}ms`);
    await page.close();
  } finally {
    serverU.kill();
  }
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 打开基准：${failed} 项未通过` : `OK 打开基准全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
