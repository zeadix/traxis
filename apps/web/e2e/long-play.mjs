/**
 * 长录制回放（稀疏页滑动窗口）回归：在一个 1 小时的包上（1 路视频，1800 个 GOP、5.4 万帧）
 *  - 深链到第 58 分钟：首帧要很快出现。回归：GOP 查找是平方级，缓冲覆盖条又对每一帧各查一次，
 *    每秒刷新把 worker 占满——视频帧请求永远排不上队，120 秒内画布都不出现；
 *  - 连续播放：视频常驻内存有界，超过预算就按滑动窗口回收，不随播放时长增长（回归：稀疏页只增不减）；
 *  - 播放不卡顿：媒体时间推进接近实时（worker 没被别的计算占满）；
 *  - 远距离 seek（末尾 / 开头）后继续出帧，没有解码错误遮罩；
 *  - worker 响应正常（诊断请求往返不超时）。
 *
 * 样例包 /drive-long-1h 由公开的合成录制拼出来、不入库，本机现做（约半分钟）：
 *   tests/synth/make-long.sh
 * （见 tests/synth/README.md）。样例放在 .dev-samples/（开发服务器按需提供，不进构建产物）。
 * 样例不在时跳过（退出码 0，打印 SKIP）。
 *
 * 预算用 ?videoBudgetMB=32 压小：这个包的视频约 1.7MB/s，二十秒就越过预算，一百秒内足以逼出回收。
 */
import { chromium } from "playwright";

const BASE = process.env.APP_URL || "http://localhost:5183";
const PKG = "/drive-long-1h";
const BUDGET_MB = 32;
const PLAY_SECS = 100;
const MIB = 1024 * 1024;
const DEEP_T = 3500; // 秒：第 58 分钟
const DUR = 29.98 * 120; // 秒：30 秒底包 × 120 份

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

const available = await fetch(`${BASE}${PKG}/manifest.json`).then((r) => r.ok, () => false);
if (!available) {
  console.log(`SKIP 长录制回放：样例 ${PKG} 不在本机（生成方法见文件头注释）`);
  process.exit(0);
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));

/** 时间标签「当前 s / 总长 s」→ [当前, 总长] */
const timeOf = async () => {
  const text = await page.evaluate(() => document.body.innerText);
  const m = /(\d+\.\d+)s\s*\/\s*(\d+\.\d+)s/.exec(text);
  return m ? [+m[1], +m[2]] : [NaN, NaN];
};
/** worker 内视频包的常驻 / 预算 / 累计回收 */
const stats = () => page.evaluate(() => (window.__xvPackStats ? window.__xvPackStats() : null));
/** 视频面板上的错误遮罩文字（解码失败 / 页未装载） */
const alerts = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[role="alert"]')]
      .map((n) => n.textContent ?? "")
      .filter((s) => /解码|未装载|decode/i.test(s)),
  );
const mb = (n) => `${(n / MIB).toFixed(1)}MiB`;

try {
  // ---- 1. 深链到第 58 分钟：首帧 ----
  const t0 = Date.now();
  await page.goto(`${BASE}/?pkg=${PKG}&theme=dark&videoBudgetMB=${BUDGET_MB}&t=${DEEP_T}`, { waitUntil: "domcontentloaded" });
  await page.evaluate(async () => { for (const n of await caches.keys()) await caches.delete(n); });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), null, { timeout: 60_000 });
  const tReady = Date.now() - t0;
  await page.waitForFunction(() => [...document.querySelectorAll("canvas")].some((c) => c.width >= 640), null, { timeout: 60_000 });
  const tFirst = Date.now() - t0;
  const [pos, dur] = await timeOf();
  check(
    "1 小时的包深链到 58 分钟：工作区就绪 < 10s、首帧 < 20s",
    tReady < 10_000 && tFirst < 20_000,
    `就绪 ${tReady}ms，首帧 ${tFirst}ms（回归前：120 秒内视频画布都不出现）`,
  );
  check("深链位置与总时长正确", Math.abs(pos - DEEP_T) < 15 && Math.abs(dur - DUR) < 2, `${pos.toFixed(2)}s / ${dur.toFixed(1)}s`);

  // ---- 2. 连续播放：内存有界、不卡顿 ----
  const [startT] = await timeOf();
  const s0 = await stats();
  const budget = s0?.budget?.budget ?? 0;
  await page.keyboard.press("Space"); // 空格：播放
  const rows = [];
  let alertsSeen = [];
  for (let i = 0; i < PLAY_SECS / 5; i++) {
    await page.waitForTimeout(5000);
    const [t] = await timeOf();
    const s = await stats();
    rows.push({ wall: (i + 1) * 5, t, resident: s?.resident ?? 0, evicted: s?.budget?.evictedBytes ?? 0 });
    alertsSeen.push(...(await alerts()));
  }
  console.log("  媒体时间(s)  视频常驻   累计回收");
  for (const r of rows.filter((_, i) => i % 4 === 3)) {
    console.log(`   ${r.t.toFixed(1).padStart(9)}   ${mb(r.resident).padStart(9)}   ${(r.evicted / 1e6).toFixed(1).padStart(7)}MB`);
  }
  const last = rows[rows.length - 1];
  // 媒体时间推进量：从 58 分钟播 100 秒会到片尾并循环回开头，所以逐段累加（倒退 = 循环）
  const progress = rows.reduce((acc, r, i) => {
    const prev = i === 0 ? startT : rows[i - 1].t;
    const d = r.t - prev;
    return acc + (d >= 0 ? d : dur - prev + r.t);
  }, 0);
  const maxResident = Math.max(...rows.map((r) => r.resident), s0?.resident ?? 0);
  check(
    `播放不卡顿：${PLAY_SECS} 秒内媒体时间推进 ≥ ${Math.round(PLAY_SECS * 0.85)} 秒`,
    progress >= PLAY_SECS * 0.85,
    `推进 ${progress.toFixed(1)} 秒`,
  );
  check(
    `视频常驻内存有界：全程 ≤ 预算 × 1.75`,
    budget > 0 && maxResident <= budget * 1.75,
    `峰值 ${mb(maxResident)}，预算 ${mb(budget)}（回归前：涨到约 ${mb(s0.resident + PLAY_SECS * 1.04e6)} 不回落）`,
  );
  check("确实发生了回收（越过了预算，不是没到）", last.evicted > 50e6, `累计回收 ${(last.evicted / 1e6).toFixed(1)}MB`);
  check("播放过程中没有解码错误遮罩", alertsSeen.length === 0, alertsSeen.slice(0, 2).join(" | ") || "无");

  // ---- 3. 远距离 seek：末尾 / 开头，之后继续出帧 ----
  for (const [key, name] of [["End", "末尾"], ["Home", "开头"]]) {
    const before = (await stats())?.resident ?? 0;
    await page.keyboard.press(key);
    await page.waitForTimeout(6000);
    const [a] = await timeOf();
    await page.waitForTimeout(3000);
    const [b] = await timeOf();
    const after = await stats();
    const seen = await alerts();
    check(
      `seek 到${name}后继续播放、无解码错误`,
      Math.abs(b - a) > 0.5 && seen.length === 0,
      `${a.toFixed(1)}s → ${b.toFixed(1)}s${seen.length ? `；遮罩：${seen[0].slice(0, 40)}` : ""}`,
    );
    check(`seek 到${name}后常驻内存仍有界`, (after?.resident ?? 0) <= budget * 1.75, `${mb(before)} → ${mb(after?.resident ?? 0)}`);
  }

  // ---- 4. worker 没被占满：诊断请求往返 ----
  const rtt = await page.evaluate(async () => {
    const t = performance.now();
    await window.__xvWorkerRpc("pack_stats");
    return performance.now() - t;
  });
  check("worker 响应正常（诊断请求往返 < 1s）", rtt < 1000, `${rtt.toFixed(0)}ms`);
} finally {
  await browser.close();
}

check("无页面错误", errors.length === 0, errors.slice(0, 3).join(" | "));
const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 长录制回放：${failed} 项未通过` : `OK 长录制回放全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
