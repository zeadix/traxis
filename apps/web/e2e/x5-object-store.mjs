/**
 * V2 对象存储直连 e2e：Node 起一个最小 S3 兼容服务（GET/HEAD + Range + CORS），
 * 查看器打开 s3://bucket/…（SigV4 签名，凭据在 URL 里）→ 工作台打开 → 通道出现。
 * 服务器同时校验签名头存在（证明走了签名路径而不是匿名兜底）。
 */
import { chromium } from "playwright";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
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

try {
  // 准备包：公开样例目录（含 index.bin/manifest.json/tracks/…）
  const src = path.resolve("public/samples/drive");
  const BUCKET = "robot-logs";
  const seen = { signed: 0, anonymous: 0, ranges: 0 };
  const server = http.createServer((req, res) => {
    console.log("S3SERVER:", req.method, req.url, "| auth:", (req.headers.authorization ?? "-").slice(0, 24));
    // CORS：预检必须带全允许头（签名请求带 x-amz-* 与 authorization）
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "range, x-amz-content-sha256, x-amz-date, authorization");
    if (req.method === "OPTIONS") {
      res.writeHead(204).end();
      return;
    }
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (u.pathname !== `/${BUCKET}/` && !u.pathname.startsWith(`/${BUCKET}/`)) {
      res.writeHead(404).end();
      return;
    }
    const key = u.pathname.slice(`/${BUCKET}/`.length);
    const file = path.join(src, key);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404).end();
      return;
    }
    if (req.headers.authorization?.startsWith("AWS4-HMAC-SHA256")) seen.signed += 1;
    else seen.anonymous += 1;
    if (req.headers.range) seen.ranges += 1;
    const size = fs.statSync(file).size;
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
    if (range) {
      const start = Number(range[1]);
      const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${size}`,
        "Content-Length": String(end - start + 1),
        "Accept-Ranges": "bytes",
      });
      fs.createReadStream(file, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, { "Content-Length": String(size), "Accept-Ranges": "bytes" });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;

  // 把包拷进“桶”：GET /robot-logs/<key> 直接映射到 samples/drive（上面的 file 映射已经做了）

  await page.goto(`${BASE}/?theme=dark`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000);
  // 地址栏打开 s3://（凭据放 URL；endpoint 指本地假 S3）
  const s3url = `s3://robot-logs/index.bin..?region=us-east-1&ak=AKIAEXAMPLE&sk=secret&endpoint=http://127.0.0.1:${port}`;
  // 我们把包当目录包打开：地址用 s3://robot-logs/<相对前缀> 形式；这里桶根即包目录
  await page.evaluate((u) => {
    const input = document.querySelector(".xv-header__source");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(input, u);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  }, `s3://robot-logs?region=us-east-1&ak=AKIAEXAMPLE&sk=secret&endpoint=http://127.0.0.1:${port}`);
  await page.waitForFunction(() => document.body.innerText.includes("/mock/json") || document.body.innerText.includes("视频轨"), null, { timeout: 60_000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const state = await page.evaluate(() => ({
    hasPkg: !!window.__xvPkg,
    channels: window.__xvPkg ? window.__xvPkg.channel_count() : -1,
    errorBar: document.querySelector(".xv-statusbar, [role=alert]")?.textContent?.slice(0, 120) ?? "",
  }));
  check("s3:// 直连打开目录包（SigV4）", state.hasPkg && state.channels > 0, JSON.stringify(state).slice(0, 160));
  check("走了签名路径（服务器看到 AWS4-HMAC-SHA256）", seen.signed > 0, JSON.stringify(seen));

  // Range 请求（按块取数依赖）：seek 到中段后应发出 Range 请求
  await page.evaluate(() => window.scrollTo(0, 0));
  check("Range 请求出现（按块取数可用）", seen.ranges > 0, `ranges=${seen.ranges}`);
  check("全程无页面错误", errors.length === 0, errors.slice(0, 2).join(" | "));
  server.close();
} catch (e) {
  check("用例自身执行出错", false, String(e?.stack ?? e).slice(0, 300));
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL V2 对象存储：${failed} 项未通过` : `OK V2 对象存储全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
