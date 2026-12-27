// K2：最小 Foxglove WebSocket 服务器（wire 协议 v2 子集）：
// serverInfo + advertise（json/cdr 两通道）+ advertiseServices；订阅后周期推二进制 messageData；
// callService → serviceResponse 回显。
import { WebSocketServer } from "ws";

process.on("uncaughtException", (e) => console.error("MOCK-UNCAUGHT:", String(e).slice(0, 200)));
process.on("unhandledRejection", (e) => console.error("MOCK-REJECTION:", String(e).slice(0, 200)));

const wss = new WebSocketServer({ host: "127.0.0.1", port: process.send ? 0 : 9097 });
if (process.send) process.on("disconnect", () => process.exit(0));
wss.once("error", error => { console.error(error); process.exit(1); });
wss.once("listening", () => {
  if (process.send) process.send(wss.address().port);
  else console.log("mock foxglove on " + wss.address().port);
});

const channels = [
  {
    id: 1,
    topic: "/mock/json",
    encoding: "json",
    schemaName: "test/JsonMsg",
    schema: "",
    schemaEncoding: "ros2msg",
  },
  {
    id: 2,
    topic: "/mock/cdr",
    encoding: "cdr",
    schemaName: "test/CdrMsg",
    schema: "",
    schemaEncoding: "ros2msg",
  },
  {
    id: 3,
    topic: "/mock/scene",
    encoding: "json",
    schemaName: "foxglove.SceneUpdate",
    schema: "",
    schemaEncoding: "json",
  },
  {
    id: 4,
    topic: "/mock/cam",
    encoding: "raw",
    schemaName: "sensor_msgs/msg/Image",
    schema: "",
    schemaEncoding: "bmp",
  },
  {
    id: 6,
    topic: "/mock/tf",
    encoding: "json",
    schemaName: "foxglove.FrameTransform",
    schema: "",
    schemaEncoding: "json",
  },
  {
    id: 5,
    topic: "/mock/log",
    encoding: "json",
    schemaName: "test/LogMsg",
    schema: "",
    schemaEncoding: "json",
  },
];

// 32×24 24bpp BMP（移动亮条）
function bmp(w, h, fill, barX) {
  const rowSize = Math.ceil((w * 3) / 4) * 4;
  const dataSize = rowSize * h;
  const buf = Buffer.alloc(54 + dataSize);
  buf.write("BM", 0);
  buf.writeUInt32LE(54 + dataSize, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(w, 18);
  buf.writeInt32LE(h, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(dataSize, 34);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = 54 + y * rowSize + x * 3;
      buf[o] = fill[2]; buf[o + 1] = fill[1]; buf[o + 2] = fill[0];
      if (x >= barX && x < barX + 4) { buf[o] = 255; buf[o + 1] = 255; }
    }
  }
  return buf;
}

let tick = 0;
/** 每连接的订阅集合（与发送 interval 分离存储） */
const subIds = new Map();

const services = [{ id:1, name: "/mock/echo", type: "test/Echo" }];

const sendJson = (ws, obj) => ws.send(JSON.stringify(obj));

const timers = new Map();

wss.on("connection", (ws) => {
  sendJson(ws, {
    op: "serverInfo",
    name: "mock-foxglove",
    capabilities: ["clientPublish", "services", "connectionGraph"],
    supportedEncodings: ["json", "cdr"],
    metadata: {},
  });
  sendJson(ws, { op: "advertise", channels });
  sendJson(ws, { op: "advertiseServices", services });
  sendJson(ws, { op: "time", timestamp: "1700000000000000000" });

  ws.on("message", (data, isBinary) => {
    if (isBinary) {
      if(data[0]===2 && data.length>=17 && data.readUInt32LE(1)===1 && data.subarray(13,17).toString()==="json"){
        const frame=Buffer.concat([data.subarray(0,17),Buffer.from(JSON.stringify({echoed:JSON.parse(data.subarray(17)),ok:true}))]);
        frame[0]=3;
        ws.send(frame);
      }
      return;
    }
    let m;
    try {
      m = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (m.op === "subscribeConnectionGraph") {
      sendJson(ws, {op:"connectionGraphUpdate", publishedTopics:[{name:"/mock/json",publisherIds:["/sensor_node"]}]});
      sendJson(ws, {op:"connectionGraphUpdate", subscribedTopics:[{name:"/mock/json",subscriberIds:["/consumer_node"]}]});
    }
    if (m.op === "subscribe") {
      // K3 续：累积订阅（每条 subscribe 消息可能带不同 channelId）
      const ids = (m.subscriptions ?? []).map(s => s.channelId);
      const idSet = subIds.get(ws) ?? new Set();
      for (const id of ids) idSet.add(id);
      subIds.set(ws, idSet);
      if (timers.has(ws)) return;
      const t = setInterval(() => {
        if (ws.readyState !== 1) return;
        tick++;
        const now = String(BigInt(Date.now()) * 1000000n);
        for (const id of subIds.get(ws) ?? []) {
          let payload;
          if (id === 1) {
            payload = Buffer.from(JSON.stringify({ seq: tick, v: 0.42 }));
          } else if (id === 2) {
            payload = Buffer.from([0x00, 0x01, 0x00, 0x00, 0xde, 0xad, 0xbe, 0xef]); // CDR 封装头 + 负载
          } else if (id === 3) {
            // K3 续：JSON SceneUpdate——移动方块（frame ""，世界系直画）
            payload = Buffer.from(JSON.stringify({
              entities: [{
                id: "moving",
                frame_id: "",
                cubes: [{
                  pose: { position: { x: 1.5 + Math.sin(tick / 10), y: 0.3 * Math.cos(tick / 7), z: 0.5 } },
                  size: { x: 0.5, y: 0.5, z: 0.5 },
                  color: { r: 1, g: 0.6, b: 0.1, a: 1 },
                }],
              }],
            }));
          } else if (id === 6) {
            // X4.1：TF 树 map → base → lidar，base 随 tick 平移
            const j = (frame, parent, x, y, z) => ({
              timestamp: { sec: Math.floor(Number(now) / 1e9), nsec: Number(now) % 1e9 },
              frame_id: parent,
              child_frame_id: frame,
              translation: { x, y, z },
              rotation: { x: 0, y: 0, z: 0, w: 1 },
            });
            payload = Buffer.from(JSON.stringify({
              transforms: [
                j("base_link", "map", (tick % 100) / 20, 0, 0),
                j("lidar", "base_link", 0.6, 0, 1.1),
              ],
            }));
          } else if (id === 4) {
            payload = bmp(32, 24, [40, 90, 160], tick % 28);
          } else {
            payload = Buffer.from(JSON.stringify({ level: "info", msg: `tick ${tick}` }));
          }
          const frame = Buffer.alloc(13 + payload.length);
          frame.writeUInt8(1, 0);
          frame.writeUInt32LE(id, 1);
          frame.writeBigUInt64LE(BigInt(now), 5);
          payload.copy(frame, 13);
          ws.send(frame, { binary: true });
        }
      }, 100);
      timers.set(ws, t);
    }
    if (m.op === "unsubscribe") {
      const t = timers.get(ws);
      if (t) clearInterval(t);
      timers.delete(ws);
    }

  });

  ws.on("close", () => {
    const t = timers.get(ws);
    if (t) clearInterval(t);
    timers.delete(ws);
    subIds.delete(ws);
  });
});
