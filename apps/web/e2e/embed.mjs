/**
 * 嵌入模式 e2e：父页面（同源 5183）内嵌 iframe 应用，postMessage 控制回放。
 * 协议：in = { type: "xvdata.v2", action: seek/play/pause/setSpeed/getState }；
 * out = { type: "xvdata.v2", event: "state", timeNs, playing, speed, t0, t1 }。
 */
import { chromium } from "playwright";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

try {
  // 外层页面 = vite（同源）；body 替换为 iframe，控制用的收发函数直接定义在页面里
  // （不往页面里插内联 <script>：对着带内容安全策略的生产构建跑时会被挡——scripts/check-csp.mjs）
  await page.goto("http://localhost:5183/", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => {
    document.body.innerHTML = '<iframe id="app" src="/?pkg=/samples/drive&theme=dark" style="width:1400px;height:900px;border:1px solid #ccc"></iframe>';
    window.states = [];
    window.addEventListener("message", (e) => {
      if (e.data?.ok && e.data.type === "xvdata.v2" && e.data.event === "state") window.states.push(e.data);
    });
    window.send = (msg) => document.getElementById("app").contentWindow.postMessage({ ...msg, id: window.states.length + 1 }, location.origin);
  });
  await page.waitForFunction(() => {
    const f = document.getElementById("app");
    return f && f.contentWindow && f.contentWindow.document && f.contentWindow.document.body && f.contentWindow.document.body.innerText.includes("视频轨");
  }, { timeout: 120_000 });
  await page.waitForTimeout(1500);

  // ---- 1. getState：应答时长/初始状态 ----
  await page.evaluate(() => window.send({ type: "xvdata.v2", action: "getState" }));
  await page.waitForFunction(() => window.states.length >= 1, { timeout: 10_000 });
  const s0 = await page.evaluate(() => window.states[0]);
  check("getState 应答状态", s0 && s0.event === "state" && s0.t1 > 15 && s0.playing === false, JSON.stringify(s0).slice(0, 100));

  // ---- 2. play：开始播放 ----
  await page.evaluate(() => window.send({ type: "xvdata.v2", action: "play" }));
  await page.waitForTimeout(1200);
  const playing = await page.evaluate(() => {
    const f = document.getElementById("app");
    return !!f.contentWindow.document.querySelector('button[aria-label="Pause"]') || !!f.contentWindow.document.querySelector('button[aria-label="暂停"]');
  });
  check("play 动作开始播放", playing);

  // ---- 3. setSpeed + 期间持续收到 state 事件 ----
  await page.evaluate(() => window.send({ type: "xvdata.v2", action: "setSpeed", speed: 4 }));
  await page.waitForTimeout(800);
  const statesDuring = await page.evaluate(() => window.states.length);
  check("setSpeed 应答", statesDuring >= 2, `states ${statesDuring} 条`);

  // ---- 4. pause：时间停止 ----
  await page.evaluate(() => window.send({ type: "xvdata.v2", action: "pause" }));
  await page.waitForTimeout(400);
  const sPause = await page.evaluate(() => window.states[window.states.length - 1]);
  check("pause 应答 playing=false", sPause.playing === false, JSON.stringify(sPause).slice(0, 80));
  const frozen = await page.evaluate(() => window.states[window.states.length - 1].timeNs);
  await page.waitForTimeout(600);
  const still = await page.evaluate(() => window.states[window.states.length - 1].timeNs);
  check("暂停后时间不再走", still === frozen, `${frozen} → ${still}`);

  // ---- 5. seek：绝对 ns 跳转（t0 + 5s）----
  const target = s0.t0 + 5e9;
  await page.evaluate((t) => window.send({ type: "xvdata.v2", action: "seek", t }), target);
  await page.waitForTimeout(400);
  const sSeek = await page.evaluate(() => window.states[window.states.length - 1]);
  check("seek 到指定时刻（绝对 ns）", Math.abs(sSeek.timeNs - target) < 0.5e9, `timeNs ${sSeek.timeNs}（目标 ${target}）`);

  console.log("状态事件总数:", await page.evaluate(() => window.states.length));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 嵌入接口：${failed} 项未通过` : `OK 嵌入接口全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
