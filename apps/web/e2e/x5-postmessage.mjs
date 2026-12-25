/**
 * X5.3 postMessage API v2 e2e：父页面（测试页）iframe 嵌查看器。
 *  - v2 动作：seek / play / pause / setSpeed / getState / getLayout / getVariables；
 *  - 主动事件：ready（包加载完成）、state（播放状态变化）、layoutChanged（布局变化）；
 *  - 确认旧协议无法控制播放或读取状态。
 */
import { chromium } from "playwright";
import http from "node:http";
const BASE = process.env.XV_BASE ?? "http://localhost:5183";

// 宿主页：iframe 嵌查看器，桥接 postMessage 到 window.__bridge 供断言
const hostHtml = `<!doctype html><html><body>
<iframe id="v" src="${BASE}/?pkg=/samples/drive&theme=dark" style="width:1400px;height:800px"></iframe>
<script>
  window.__bridge = { events: [], lastReply: null, idSeq: 0 };
  const pending = new Map();
  window.addEventListener("message", (e) => {
    const d = e.data;
    if (!d || typeof d !== "object") return;
    if (d.type === "xvdata.v2") {
      window.__bridge.events.push({ event: d.event, ok: d.ok, t: Date.now() });
      if (d.id != null && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
    } else if (d.type === "xvdata" && d.event === "state") {
      window.__bridge.lastReply = d;
    }
  });
  window.__call = (action, extra = {}) =>
    new Promise((resolve) => {
      const frame = document.getElementById("v");
      const id = ++window.__bridge.idSeq;
      pending.set(id, resolve);
      frame.contentWindow.postMessage({ type: "xvdata.v2", id, action, ...extra }, "*");
      setTimeout(() => { if (pending.has(id)) { pending.delete(id); resolve({ timeout: true }); } }, 5000);
    });
  window.__callV1 = (action, extra = {}) => {
    document.getElementById("v").contentWindow.postMessage({ type: "xvdata", action, ...extra }, "*");
  };
</script></body></html>`;

const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end(hostHtml);
});
await new Promise((r) => server.listen(9140, "127.0.0.1", r));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};
page.on("pageerror", (e) => console.log("PAGEERROR", String(e).slice(0, 140)));

try {
  await page.goto("http://127.0.0.1:9140/");
  await page.waitForFunction(() => {
    const ev = window.__bridge.events.filter((x) => x.event === "ready");
    return ev.length > 0;
  }, null, { timeout: 120_000 });
  check("ready 事件（包加载完成）", true);

  // v2 seek + 应答
  const seekReply = await page.evaluate(() => window.__call("seek", { t: 5_000_000_000 }));
  check("v2 seek 应答带 id / ok / state", seekReply && seekReply.ok === true && seekReply.event === "state" && Math.abs(seekReply.timeNs - 5_000_000_000) < 1e6, JSON.stringify(seekReply).slice(0, 120));

  // v2 play / pause + 主动 state 事件
  const evCount0 = await page.evaluate(() => window.__bridge.events.length);
  await page.evaluate(() => window.__call("play"));
  await page.waitForTimeout(600);
  await page.evaluate(() => window.__call("pause"));
  await page.waitForTimeout(400);
  const bridge = await page.evaluate(() => ({ events: window.__bridge.events.map((x) => x.event), last: window.__bridge.lastReply }));
  const statePushes = bridge.events.filter((x) => x === "state").length;
  check("play/pause 后有主动 state 事件", statePushes >= 2, `events=${bridge.events.join(",")}`);
  void evCount0;

  // getLayout
  const layoutReply = await page.evaluate(() => window.__call("getLayout"));
  check("v2 getLayout 返回布局 JSON", layoutReply && layoutReply.ok === true && layoutReply.layout && typeof layoutReply.layout === "object" && layoutReply.layout.version === 2, "");

  // getVariables
  const varsReply = await page.evaluate(() => window.__call("getVariables"));
  check("v2 getVariables 返回（数组，可为空）", varsReply && varsReply.ok === true && Array.isArray(varsReply.vars), JSON.stringify(varsReply?.vars ?? "").slice(0, 80));

  const beforeOld = await page.evaluate(() => window.__call("getState"));
  await page.evaluate(() => window.__callV1("seek", { t: 1_000_000_000 }));
  const afterOld = await page.evaluate(() => window.__call("getState"));
  check("旧版消息无响应且播放头不变", beforeOld.ok && afterOld.ok && beforeOld.timeNs === afterOld.timeNs &&
    await page.evaluate(() => window.__bridge.lastReply === null));
  // layoutChanged：改布局（加载默认面板布局）→ 事件到达
  const hadLayoutChangedBefore = await page.evaluate(() => window.__bridge.events.some((x) => x.event === "layoutChanged"));
  await page.evaluate(() => {
    const frame = document.getElementById("v");
    frame.contentWindow.postMessage({ type: "xvdata.v2", id: 0, action: "seek", t: 1_000_000_000 }, "*");
  });
  // 布局变化：跨源 iframe 用 Playwright 的 frame API 点「恢复默认面板布局」
  const viewerFrame = page.frames().find((f) => f.url().includes(BASE.replace("http://", "")));
  const resetBtn = viewerFrame?.getByRole("button", { name: /恢复默认面板布局/ });
  await resetBtn?.click();
  await page.waitForTimeout(1800);
  const hadLayoutChangedAfter = await page.evaluate(() => window.__bridge.events.some((x) => x.event === "layoutChanged"));
  check("layoutChanged 事件（布局变更后到达）", !hadLayoutChangedBefore && hadLayoutChangedAfter, `before=${hadLayoutChangedBefore} after=${hadLayoutChangedAfter}`);
} catch (e) {
  check("用例自身执行出错", false, String(e?.stack ?? e).slice(0, 300));
} finally {
  await browser.close();
  server.close();
}
const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL X5.3 postMessage v2：${failed} 项未通过` : `OK X5.3 postMessage v2 全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
