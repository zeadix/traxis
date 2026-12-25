/**
 * W2 取数失败的引导 e2e：取数失败时给出原因、建议和重试，而不是一句原始异常。
 *
 * 页面由 vite（5183）提供；包数据走脚本自起的可控静态服务器（动态端口，带 CORS），
 * 它能按需：回 404、让某个包的 index.bin 失败一次、让某个包的 pack 全部 500、忽略 Range。
 * 每个场景用独立的浏览器上下文——缓存层（Cache API）按上下文隔离，上一个场景取过的包不会串进来。
 *
 *   1. 404            → 「找不到这个包（HTTP 404）」+ 建议 + 重试按钮
 *   2. 500 一次        → 「数据服务器出错了（HTTP 503）」，点重试后打开成功
 *   3. 连不上          → 「连不上数据服务器：<主机>」+ 跨域（CORS）提示
 *   4. 地址指到网页上   → 「这个地址返回的不是 XVP 包」（开发服对不存在的路径回 200 的 SPA 页面）
 *   5. 服务器不认 Range → 包照常打开，状态栏提示「不支持按字节区间取数」；认 Range 的服务器没有这条
 *   6. 播放中 pack 500 → 面板先退避重发，连续取不到才交给用户；状态栏写明原因并给全局重试，
 *      服务器恢复后点重试，遮罩与提示都清掉
 * XV_DBG=1 时打印静态服务器收到的请求与面板的告警日志（排查用）。
 */
import { chromium } from "playwright";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";

const APP = "http://localhost:5183";
const DEMO = path.resolve("public/samples/drive");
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

/** 可控静态服务器：`/<别名>.xvp/<文件>` 映射到 public/samples/drive/<文件>（别名要登记，别的路径 404）。 */
const ALIASES = new Set(["plain", "ranged", "retry", "video"]);
const mode = { failIndexOnce: new Set(), failPacks: new Set(), range: true };
const server = http.createServer((req, res) => {
  if (process.env.XV_DBG) console.log("SRV", req.method, req.url, req.headers.range ?? "");
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges",
    "Cache-Control": "no-store",
  };
  if (req.method === "OPTIONS") {
    res.writeHead(204, { ...cors, "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS", "Access-Control-Allow-Headers": "Range, Content-Type" });
    res.end();
    return;
  }
  const [dir, ...rest] = new URL(req.url, "http://x").pathname.split("/").filter(Boolean);
  const alias = dir?.replace(/\.xvp$/, "") ?? "";
  // 只有登记过的别名指向公开样例；别的路径（missing.xvp）照常 404
  const file = ALIASES.has(alias) && rest.length ? path.resolve(DEMO, ...rest) : "";
  if (!file.startsWith(DEMO + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, cors);
    res.end("not found");
    return;
  }
  const rel = rest.join("/");
  if (rel === "index.bin" && mode.failIndexOnce.has(alias)) {
    mode.failIndexOnce.delete(alias);
    res.writeHead(503, cors);
    res.end("boom");
    return;
  }
  if (rest[0] === "tracks" && mode.failPacks.has(alias)) {
    res.writeHead(500, cors);
    res.end("boom");
    return;
  }
  const data = fs.readFileSync(file);
  const range = mode.range ? /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "") : null;
  if (range) {
    const len = data.length;
    const start = range[1] === "" ? Math.max(0, len - Number(range[2])) : Number(range[1]);
    const end = range[1] === "" || range[2] === "" ? len - 1 : Math.min(Number(range[2]), len - 1);
    if (start > end || start >= len) {
      res.writeHead(416, { ...cors, "Content-Range": `bytes */${len}` });
      res.end();
      return;
    }
    res.writeHead(206, { ...cors, "Accept-Ranges": "bytes", "Content-Range": `bytes ${start}-${end}/${len}`, "Content-Length": end - start + 1, "Content-Type": "application/octet-stream" });
    res.end(req.method === "HEAD" ? undefined : data.subarray(start, end + 1));
    return;
  }
  res.writeHead(200, {
    ...cors,
    "Accept-Ranges": mode.range ? "bytes" : "none",
    "Content-Length": data.length,
    "Content-Type": rel.endsWith(".json") ? "application/json" : "application/octet-stream",
  });
  res.end(req.method === "HEAD" ? undefined : data);
});

const browser = await chromium.launch();
const open = async (pkg, waitReady = true) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  if (process.env.XV_DBG) page.on("console", (m) => { if (m.type() === "warning") console.log("PAGE", m.text().slice(0, 220)); });
  await page.goto(`${APP}/?pkg=${encodeURIComponent(pkg)}&theme=dark`, { waitUntil: "domcontentloaded" });
  if (waitReady) await page.waitForFunction(() => document.body.innerText.includes("视频轨"), null, { timeout: 120_000 });
  return { ctx, page, errors };
};
/** 等引导框出现，返回 { kind, text, retryable } */
const waitBox = (page, scope = "body") =>
  page.waitForFunction(
    (sel) => {
      const el = document.querySelector(`${sel} [role="alert"][data-neterror-kind]`);
      return el ? { kind: el.dataset.neterrorKind, text: el.textContent ?? "", retryable: Array.from(el.querySelectorAll("button")).some((b) => b.textContent === "重试") } : null;
    },
    scope,
    { timeout: 60_000 },
  ).then((v) => v.jsonValue());

try {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  // ---- 1. 404 ----
  {
    const { ctx, page } = await open(`${base}/missing.xvp`, false);
    const box = await waitBox(page);
    check("404 → 找不到这个包（HTTP 404）", box.kind === "not-found" && box.text.includes("找不到这个包") && box.text.includes("HTTP 404"), box.text.slice(0, 80));
    check("404 → 带建议和重试", box.text.includes("index.bin") && box.retryable, box.text.slice(80, 200));
    await ctx.close();
  }

  // ---- 2. 500 一次，重试成功 ----
  {
    mode.failIndexOnce.add("retry");
    const { ctx, page, errors } = await open(`${base}/retry.xvp`, false);
    const box = await waitBox(page);
    check("503 → 数据服务器出错了（HTTP 503）", box.kind === "server" && box.text.includes("HTTP 503"), box.text.slice(0, 80));
    const boxes = await page.locator('[role="alert"][data-neterror-kind]').count();
    check("引导框只出一次", boxes === 1, `${boxes} 个`);
    await page.locator('[role="alert"][data-neterror-kind] button', { hasText: "重试" }).click();
    await page.waitForFunction(() => document.body.innerText.includes("视频轨"), null, { timeout: 120_000 });
    const left = await page.locator('[role="alert"][data-neterror-kind]').count();
    check("点重试后打开成功", left === 0 && errors.length === 0, `残留引导框 ${left}，JS 错误 ${errors.length}`);
    await ctx.close();
  }

  // ---- 3. 连不上（端口没人听）+ 跨域提示 ----
  {
    const closed = await freePort();
    const { ctx, page } = await open(`http://127.0.0.1:${closed}/samples/drive`, false);
    const box = await waitBox(page);
    check("连不上 → 连不上数据服务器：<主机>", box.kind === "unreachable" && box.text.includes("连不上数据服务器") && box.text.includes(`127.0.0.1:${closed}`), box.text.slice(0, 90));
    check("跨源的包 → 提示 CORS", box.text.includes("跨域") && box.retryable, box.text.slice(90, 240));
    await ctx.close();
  }

  // ---- 4. 地址指到了网页上（开发服的 SPA 回退）----
  {
    const { ctx, page } = await open("/no-such-pkg", false);
    const box = await waitBox(page);
    check("200 + 网页 → 不是 XVP 包", box.kind === "not-package" && box.text.includes("不是 XVP 包") && box.text.includes("index.bin"), box.text.slice(0, 80));
    await ctx.close();
  }

  // ---- 5. 服务器不认 Range ----
  {
    mode.range = false;
    {
      const { ctx, page, errors } = await open(`${base}/plain.xvp`);
      const notice = page.locator("[data-norange]");
      await notice.waitFor({ timeout: 30_000 }).catch(() => {});
      const text = (await notice.count()) ? ((await notice.textContent()) ?? "") : "";
      check("不认 Range → 包照常打开", errors.length === 0, errors.slice(0, 1).join(" | "));
      check("不认 Range → 状态栏提示", text.includes("不支持按字节区间取数") && text.includes("xvdata serve"), text.slice(0, 80));
      await ctx.close();
    }
    mode.range = true;
    {
      const { ctx, page } = await open(`${base}/ranged.xvp`);
      await page.waitForTimeout(1500);
      check("认 Range 的服务器没有这条提示", (await page.locator("[data-norange]").count()) === 0);
      await ctx.close();
    }
  }

  // ---- 6. pack 全部 500：面板先退避重发，连续取不到才交给用户；状态栏写明原因，全局重试 ----
  {
    mode.failPacks.add("video");
    const { ctx, page, errors } = await open(`${base}/video.xvp`);
    await page.evaluate(() => document.querySelector('button[aria-label="播放"]')?.click());
    const t0 = Date.now();
    const fault = page.locator("[data-netfail]");
    await fault.waitFor({ timeout: 60_000 });
    const faultMs = Date.now() - t0;
    const faultText = (await fault.textContent()) ?? "";
    check("pack 500 → 状态栏写明原因", faultText.includes("取数失败") && faultText.includes("HTTP 500") && faultText.includes("重试"), `${faultText.slice(0, 60)}（${faultMs}ms 出现）`);
    check("先退避重发，不是立刻交给用户", faultMs >= 1200, `${faultMs}ms`);
    const box = await waitBox(page, "[data-xv-video]");
    check("pack 500 → 视频面板说明原因并给重试", box.kind === "server" && box.text.includes("HTTP 500") && box.retryable, box.text.slice(0, 80));
    mode.failPacks.delete("video");
    await page.locator("[data-netfail] button", { hasText: "重试" }).click();
    await page.waitForFunction(() => document.querySelectorAll('[data-xv-video] [role="alert"]').length === 0 && !document.querySelector("[data-netfail]"), null, { timeout: 60_000 });
    await page.waitForTimeout(1500);
    const left = await page.locator('[data-xv-video] [role="alert"]').count();
    const faultLeft = await page.locator("[data-netfail]").count();
    check("服务器恢复后全局重试：遮罩与状态栏提示都清掉", left === 0 && faultLeft === 0 && errors.length === 0, `残留遮罩 ${left}，状态栏提示 ${faultLeft}，JS 错误 ${errors.length}`);
    await ctx.close();
  }
} finally {
  await browser.close();
  server.close();
}
const ok = results.every(Boolean);
console.log(ok ? "OK 取数失败的引导通过" : "FAIL");
process.exit(ok ? 0 : 1);
