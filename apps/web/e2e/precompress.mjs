/**
 * N7 索引预压缩：部署时把 index.bin 压成 .gz 邻居，服务器带 Content-Encoding: gzip 发出去，
 * 浏览器透明解压——读端不用改。这里用真实的 `xvdata precompress` + `xvdata serve` 走一遍：
 *   1. precompress 只压 index.bin / manifest.json，pack 与单文件包不动，解回来与原文件一致；
 *   2. 页面打开这个包时，index.bin 的响应带 content-encoding: gzip，传的是压缩后的字节数；
 *   3. pack 的 Range 请求照常 206、不带 content-encoding；包正常打开（视频轨在），无 JS 错误。
 *
 * 端口动态取空闲的：5185 被别的项目占着时，写死的端口会把请求打到那边的 SPA 回退页上。
 */
import { chromium } from "playwright";
import {nativeBin} from "./lib/native.mjs";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";

const PUBLIC = path.resolve("public");
const APP = "http://localhost:5183";
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

const freePort = () =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });

/** 这套要现场构建 xvdata：没有 Rust 工具链就跳过（写明原因，不假装通过） */
if (spawnSync("cargo", ["--version"], { stdio: "ignore" }).status !== 0) {
  console.log("SKIP 索引预压缩：没有 cargo（这套用真实的 xvdata precompress / xvdata serve）");
  process.exit(0);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "xv-precompress-e2e-"));
/** 公开样例拷一份到临时目录（路径保持 samples/drive，与下面取数的地址一致） */
const pkgDir = path.join(tmp, "samples", "drive");
let server = null;
let browser = null;
try {
  spawnSync("cargo", ["build", "-q", "-p", "xv-cli", "--bin", "xvdata"], { timeout: 600_000 });
  fs.cpSync(path.join(PUBLIC, "samples", "drive"), pkgDir, { recursive: true });

  // ---- 1. precompress ----
  const pre = spawnSync(nativeBin("xvdata"), ["precompress", tmp], { encoding: "utf8" });
  check("xvdata precompress 成功", pre.status === 0, (pre.stdout + pre.stderr).trim());
  const index = fs.readFileSync(path.join(pkgDir, "index.bin"));
  const gzPath = path.join(pkgDir, "index.bin.gz");
  const gz = fs.existsSync(gzPath) ? fs.readFileSync(gzPath) : null;
  check("index.bin.gz 存在且明显更小", !!gz && gz.length < index.length / 3, gz ? `${index.length} -> ${gz.length} 字节（${(index.length / gz.length).toFixed(1)}x）` : "没有生成");
  check("解回来与原文件一致", !!gz && Buffer.compare(gunzipSync(gz), index) === 0);
  check("manifest.json 也压了", fs.existsSync(path.join(pkgDir, "manifest.json.gz")));
  const packs = fs.readdirSync(path.join(pkgDir, "tracks")).filter((f) => f.endsWith(".bin"));
  check("pack 没有被压", packs.length > 0 && packs.every((f) => !fs.existsSync(path.join(pkgDir, "tracks", `${f}.gz`))), `${packs.length} 个 pack`);
  const again = spawnSync(nativeBin("xvdata"), ["precompress", tmp], { encoding: "utf8" });
  check("重复运行跳过已是最新的", again.status === 0 && /已是最新/.test(again.stdout), again.stdout.trim());

  // ---- 2. serve + 页面 ----
  const port = await freePort();
  let serverLog = "";
  server = spawn(nativeBin("xvdata"), ["serve", tmp, "--port", String(port)], { stdio: ["ignore", "pipe", "pipe"] });
  server.stderr.on("data", (d) => { serverLog = (serverLog + String(d)).slice(-400); });
  const base = `http://127.0.0.1:${port}/samples/drive`;
  // 就绪判据：这个端口上确实是 xvdata serve（Range 取前 8 字节比对索引魔数）
  let ready = false;
  for (let i = 0; i < 400 && !ready; i++) {
    if (server.exitCode !== null) break;
    try {
      const r = await fetch(`${base}/index.bin`, { headers: { Range: "bytes=0-7" } });
      if (r.status === 206 && new TextDecoder().decode(await r.arrayBuffer()) === "XVIDX002") ready = true;
    } catch {
      /* 未就绪 */
    }
    if (!ready) await new Promise((r) => setTimeout(r, 300));
  }
  check("xvdata serve 就绪", ready, ready ? `端口 ${port}` : serverLog.trim());
  if (ready) {
    // 声明能解 gzip 的整份请求：拿到的是 .gz
    const r = await fetch(`${base}/index.bin`, { headers: { "Accept-Encoding": "gzip" } });
    const decoded = Buffer.from(await r.arrayBuffer());
    check(
      "整份取 + Accept-Encoding: gzip → Content-Encoding: gzip",
      r.status === 200 && r.headers.get("content-encoding") === "gzip" && r.headers.get("vary")?.includes("Accept-Encoding"),
      `content-length ${r.headers.get("content-length")}（原文件 ${index.length}）`,
    );
    check("解压后的内容就是 index.bin", decoded.length === index.length && Buffer.compare(decoded, index) === 0);
    // 不声明能解 gzip（Node 的 fetch 默认会带 Accept-Encoding，这里显式要 identity）：原文件
    const plain = await fetch(`${base}/index.bin`, { headers: { "Accept-Encoding": "identity" } });
    check("没声明能解 gzip → 原文件", plain.headers.get("content-encoding") === null && (await plain.arrayBuffer()).byteLength === index.length);

    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    const seen = [];
    page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
    page.on("response", (res) => {
      const u = res.url();
      if (!u.startsWith(base)) return;
      seen.push({ url: u.slice(base.length), status: res.status(), encoding: res.headers()["content-encoding"] ?? "", range: res.request().headers()["range"] ?? "" });
    });
    await page.goto(`${APP}/?pkg=${encodeURIComponent(base)}&theme=dark`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => document.body.innerText.includes("视频轨"), null, { timeout: 120_000 });
    await page.waitForTimeout(1500);
    const indexResp = seen.find((s) => s.url === "/index.bin");
    check("页面取 index.bin 走的是预压缩版本", !!indexResp && indexResp.status === 200 && indexResp.encoding === "gzip", indexResp ? `${indexResp.status} encoding=${indexResp.encoding || "无"}` : "没取 index.bin");
    const ranged = seen.filter((s) => s.range && s.url.startsWith("/tracks/"));
    const bad = ranged.filter((s) => s.status !== 206 || s.encoding !== "");
    check(
      "pack 的 Range 请求照常 206、不带 content-encoding",
      ranged.length > 0 && bad.length === 0,
      `${ranged.length} 个 Range 请求${bad.length ? `；不对的：${bad.map((s) => `${s.url.slice(0, 40)} ${s.status} ${s.encoding || "-"}`).join("，")}` : ""}`,
    );
    check("无 JS 错误", errors.length === 0, errors.slice(0, 2).join(" | "));
  }
} finally {
  if (browser) await browser.close();
  if (server) server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
const ok = results.every(Boolean);
console.log(ok ? "OK 索引预压缩通过" : "FAIL");
process.exit(ok ? 0 : 1);
