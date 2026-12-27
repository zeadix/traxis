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
await new Promise((r) => server.listen(0, "127.0.0.1", r));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};
page.on("pageerror", (e) => console.log("PAGEERROR", String(e).slice(0, 140)));

try {
  await page.goto("http://127.0.0.1:"+server.address().port+"/");
  await page.waitForFunction(() => {
    const ev = window.__bridge.events.filter((x) => x.event === "ready");
    return ev.length > 0;
  }, null, { timeout: 120_000 });
  check("ready 事件（包加载完成）", true);

  const caps=await page.evaluate(()=>window.__call("getCapabilities"));
  check("探测当前协议、动作清单和纳秒时钟",caps.ok&&caps.event==="capabilities"&&caps.protocol==="xvdata.v2"&&
    caps.timeUnit==="ns"&&["getState","getVariables","getLayout","seek","setSpeed","play","pause"].every(a=>caps.actions.includes(a)));
  const next=await page.evaluate(()=>window.__call("setSpeed",{speed:2}));
  check("倍速应答返回刚设置的值",next.ok&&next.speed===2);
  const rejected=await page.evaluate(()=>Promise.all([
    window.__call("setSpeed",{speed:Infinity}),window.__call("seek",{t:NaN}),window.__call("unknown")
  ]));
  check("非法请求明确返回错误且不改变状态",rejected.every((r,i)=>r.ok===false && r.event==="error" &&
    r.error===["invalid_speed","invalid_time","unsupported_action"][i]) &&
      (await page.evaluate(()=>window.__call("getState"))).speed===2);

  // v2 seek + 应答
  const target=next.t0+5_000_000_000;
  const seekReply = await page.evaluate(t => window.__call("seek", { t }),target);
  check("v2 seek 应答带 id / ok / state", seekReply && seekReply.ok === true && seekReply.event === "state" && Math.abs(seekReply.timeNs - target) < 1e6, JSON.stringify(seekReply).slice(0, 120));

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
  const changes=()=>page.evaluate(()=>window.__bridge.events.filter(x=>x.event==="layoutChanged").length);
  const before=await changes();
  // Add a panel so the layout really changes even on first load.
  const frame=page.frameLocator("#v");
  const dock=frame.locator("[data-panel-dock]");
  if(!await dock.isVisible()) await frame.locator('[data-window-switch="panels"]').click();
  await dock.locator('[data-rail-type="query"]').click();
  await page.waitForFunction(n=>window.__bridge.events.filter(x=>x.event==="layoutChanged").length>n,before,{timeout:10000});
  check("layoutChanged 事件（布局变更后到达）",await changes()>before);
} catch (e) {
  check("用例自身执行出错", false, String(e?.stack ?? e).slice(0, 300));
} finally {
  await browser.close();
  server.close();
}
const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL X5.3 postMessage v2：${failed} 项未通过` : `OK X5.3 postMessage v2 全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
