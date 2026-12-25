/**
 * X3.4 官方 ULog 加载器扩展 e2e：Node 里现场造一份 ULog（魔数 + F/A/D 消息），HTTP 服务出去，
 * 装 ulog-source 扩展，`ulog:<地址>` 打开 → 变成可回放源 → Plot 出曲线。
 */
import { chromium } from "playwright";
import http from "node:http";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium: _chromium } = require("playwright");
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

/** 造一份最小 ULog：魔数+头、B（标志）、F×2（格式）、A（订阅）、D×N（数据） */
function makeUlog() {
  const chunks = [];
  const put = (b) => chunks.push(b);
  const msg = (type, payload) => {
    const head = Buffer.alloc(3);
    head.writeUInt16LE(payload.length, 0);
    head.writeUInt8(type, 2);
    put(head);
    put(payload);
  };
  // 魔数 + 头时间戳
  put(Buffer.from([0x55, 0x4c, 0x6f, 0x67, 0x01, 0x12, 0x35, 0x01]));
  put(Buffer.alloc(8));
  // 'B' flag bits（26 字节 payload，全零 = 默认）
  msg(0x42, Buffer.alloc(26));
  // 'F' 格式：主类型 vehicle_attitude:timestamp:int64_q0:float_q1:float_q2:float_q3:float
  const fmt2 = "vehicle_attitude:timestamp:int64_q0:float_q1:float_q2:float_q3:float";
  msg(0x46, Buffer.concat([Buffer.from([fmt2.length + 1]), Buffer.from(fmt2)]));
  // 'A' 订阅：multi_id 0、msg_id 1、topic vehicle_attitude
  const sub = Buffer.alloc(7 + 17);
  sub.writeUInt8(0, 0);
  sub.writeUInt16LE(1, 1);
  sub.writeUInt32LE(17, 3);
  sub.write("vehicle_attitude", 7);
  msg(0x41, sub);
  // 'D' 数据 ×40：msg_id 1 + u64 时间戳 + q[4]（float×4）
  for (let i = 0; i < 40; i++) {
    const d = Buffer.alloc(2 + 8 + 16);
    d.writeUInt16LE(1, 0);
    d.writeBigUInt64LE(BigInt(1_000_000_000 * (i + 1)), 2);
    for (let k = 0; k < 4; k++) d.writeFloatLE(Math.sin((i + 1) / 5) + k, 2 + 8 + 4 * k);
    // q0..q3 平铺标量（上面 4 个 float 就是它们）
    msg(0x44, d);
  }
  return Buffer.concat(chunks);
}

try {
  const ulog = makeUlog();
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Access-Control-Allow-Origin": "*" });
    res.end(ulog);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;

  await page.goto(`${BASE}/?theme=dark`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);
  const inst = await page.evaluate(async (u) => window.__xvExt.installFromRegistry(u, "ulog-source").then((x) => ({ ok: true, name: x.name }), (e) => ({ ok: false, error: String(e).slice(0, 120) })), `${BASE}/registry/registry.json`);
  check("从官方注册表装 ulog-source", inst.ok, JSON.stringify(inst));

  // 地址栏打开 ulog:<地址>
  const url = `ulog:http://127.0.0.1:${port}/flight.ulog`;
  await page.evaluate((u) => {
    const input = document.querySelector(".xv-header__source");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(input, u);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  }, url);
  await page
    .waitForFunction(() => {
      const s = window.__xvExt?.source?.();
      return s && s.kind === "ext" && s.finished && s.messages > 0;
    }, null, { timeout: 60_000 })
    .catch(() => {});
  const src = await page.evaluate(() => window.__xvExt.source());
  check("ulog:<地址> 交给 ULog 扩展：40 条消息成为可回放源", !!src && src.kind === "ext" && src.finished && src.messages === 40 && src.channels === 1, JSON.stringify(src));
  check("时间范围来自 ULog 的 timestamp", !!src && Math.abs(src.durationS - 39) < 0.1, src ? `${src.durationS}s` : "");

  // Plot 上有曲线（q.0 字段）
  let blue = 0;
  for (let i = 0; i < 20 && blue <= 200; i++) {
    await page.waitForTimeout(500);
    blue = await page.evaluate(() => {
      const c = document.querySelector('canvas[data-plot="1"]');
      if (!c || !c.width) return 0;
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i + 2] > 180 && d[i] < 150) n++;
      return n;
    });
  }
  check("ULog 源上 Plot 有曲线", blue > 200, `蓝色像素 ${blue}`);
  check("全程无页面错误", errors.length === 0, errors.slice(0, 2).join(" | "));
  server.close();
} catch (e) {
  check("用例自身执行出错", false, String(e?.stack ?? e).slice(0, 300));
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL X3 ULog 加载器：${failed} 项未通过` : `OK X3 ULog 加载器全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
