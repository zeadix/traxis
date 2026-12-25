// 最小 rosbridge 服务器：接收 subscribe，周期推 publish
import { WebSocketServer } from "ws";
const wss = new WebSocketServer({ port: 9099 });
const topics = new Map();
wss.on("connection", (ws) => {
  let timer = null;
  ws.on("message", (data) => {
    let m;
    try { m = JSON.parse(data.toString()); } catch { return; }
    if (m.op === "subscribe") {
      topics.set(m.topic, m.type);
      if (!timer) {
        timer = setInterval(() => {
          for (const [topic, type] of topics) {
            ws.send(JSON.stringify({ op: "publish", topic, type, msg: { seq: Date.now() % 1000 } }));
          }
        }, 50);
      }
      ws.send(JSON.stringify({ op: "status", level: "info", msg: `subscribed ${m.topic}` }));
    }
    if (m.op === "unsubscribe") topics.delete(m.topic);
    if (m.op === "publish") {
      ws.send(JSON.stringify({ op: "publish", topic: m.topic, type: m.type, msg: m.msg }));
    }
    if (m.op === "call_service") {
      ws.send(JSON.stringify({ op: "service_response", id: m.id, service: m.service, values: { ok: true, echo: m.args ?? {} } }));
    }
  });
  ws.on("close", () => { if (timer) clearInterval(timer); });
});
console.log("mock rosbridge on 9099");
