// 最小 XVP 流服务器（§7.1）：HELLO_ACK → INDEX_DELTA → BLOCK
import { WebSocketServer } from "ws";
import { writeFileSync, mkdtempSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = 9100;
const wss = new WebSocketServer({ port: PORT });

function frame(op, payload) {
  const out = Buffer.alloc(5 + payload.length);
  out[0] = op;
  out.writeUInt32LE(payload.length, 1);
  payload.copy(out, 5);
  return out;
}

wss.on("connection", (ws) => {
  let sent = false;
  ws.on("message", (data) => {
    if (sent) return;
    const op = data[0];
    if (op !== 1) return; // 等 HELLO
    sent = true;
    // 1) HELLO_ACK
    ws.send(frame(16, Buffer.from(JSON.stringify({ pkgId: "mock", start_ns: 0, end_ns: 1000, live: true }))));
    // 2) INDEX_DELTA（由 CLI 生成的 stream.index 片段；这里用极简合法索引）
    //    用一个只含 channel/track 的最小 XVIDXS01 由 Rust 侧单测保证，这里用
    //    预先构造的字节（与 xv-format::stream_index 编码一致）
    const idx = buildIndex();
    ws.send(frame(17, idx));
    // 3) BLOCK：pack_path_id u64 + offset u64 + 96 字节块头
    const blk = Buffer.alloc(96);
    blk.write("XVBLK002", 0, "ascii");
    const payload = Buffer.alloc(16 + 96);
    payload.writeBigUInt64LE(0n, 0);
    payload.writeBigUInt64LE(0n, 8);
    blk.copy(payload, 16);
    setTimeout(() => ws.send(frame(18, payload)), 200);
  });
});
console.log("mock xvp server on " + PORT);

/** 构造最小 XVIDXS01：header + ADD_SCHEMA + ADD_CHANNEL + ADD_TRACK */
function buildIndex() {
  const parts = [];
  const hdr = Buffer.alloc(12);
  hdr.write("XVIDXS01", 0, "ascii");
  hdr.writeUInt16LE(1, 8);
  hdr.writeUInt16LE(12, 10);
  parts.push(hdr);
  const rec = (op, payload) => {
    const b = Buffer.alloc(5 + payload.length);
    b[0] = op;
    b.writeUInt32LE(payload.length, 1);
    payload.copy(b, 5);
    return b;
  };
  const str = (s) => {
    const b = Buffer.from(s, "utf8");
    const out = Buffer.alloc(4 + b.length);
    out.writeUInt32LE(b.length, 0);
    b.copy(out, 4);
    return out;
  };
  const bytes = (b) => {
    const out = Buffer.alloc(4 + b.length);
    out.writeUInt32LE(b.length, 0);
    b.copy(out, 4);
    return out;
  };
  // ADD_SCHEMA: u16 id, str name, str encoding, bytes data
  let p = Buffer.alloc(2);
  p.writeUInt16LE(1, 0);
  parts.push(rec(1, Buffer.concat([p, str("test/Msg"), str("json"), bytes(Buffer.from("{}"))])));
  // ADD_CHANNEL: u16 id, str topic, str enc, u16 schema, u32 track
  p = Buffer.alloc(2);
  p.writeUInt16LE(7, 0);
  const t = Buffer.alloc(4);
  t.writeUInt32LE(0, 0);
  parts.push(rec(2, Buffer.concat([p, str("/live"), str("json"), Buffer.from([1, 0]), t])));
  // ADD_TRACK: u32 id, u8 kind
  const tr = Buffer.alloc(5);
  tr.writeUInt32LE(0, 0);
  tr[4] = 4; // State
  parts.push(rec(3, tr));
  return Buffer.concat(parts);
}
