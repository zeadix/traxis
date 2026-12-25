/**
 * ULog 数据源扩展（X3.4）：把 PX4 的 ULog 飞行日志变成可回放的数据源。
 *
 * 地址栏里输入 `ulog:<文件的地址>`；这里把文件拉下来，按 ULog 规范解析
 * （魔数 → 各类消息 → 'F' 格式定义 → 'A'/'S' 订阅 → 'D' 数据），每个订阅话题作为
 * 一个通道逐条 publishMessage，推完 finishSource。数值字段平铺成顶层字段
 * （数组字段带下标：att.q.0）；_padding 字段跳过。
 *
 * 认识的消息类型：B（标志位）、F（格式）、I/I2（信息，跳过）、A/S（订阅）、D（数据）。
 * 嵌套类型按名字再查一层格式定义（PX4 的 q:float[4] 这类）。
 */
const MAGIC = [0x55, 0x4c, 0x6f, 0x67, 0x01, 0x12, 0x35];

/** ULog 的原始类型：编码字节 → DataView 读取函数（返回字节数） */
const READERS = {
  0x01: (dv, off) => [dv.getUint8(off), 1],
  0x02: (dv, off) => [dv.getInt8(off), 1],
  0x03: (dv, off) => [dv.getUint16(off, true), 2],
  0x04: (dv, off) => [dv.getInt16(off, true), 2],
  0x05: (dv, off) => [dv.getUint32(off, true), 4],
  0x06: (dv, off) => [dv.getInt32(off, true), 4],
  0x07: (dv, off) => [Number(dv.getBigUint64(off, true)), 8],
  0x08: (dv, off) => [Number(dv.getBigInt64(off, true)), 8],
  0x09: (dv, off) => [dv.getFloat32(off, true), 4],
  0x0a: (dv, off) => [dv.getFloat64(off, true), 8],
  0x0b: (dv, off) => [String.fromCharCode(dv.getUint8(off)), 1],
};

/** ULog 格式串里的类型名 → 二进制编码（READERS 的键） */
const TYPE_CODES = {
  uint8: 0x01,
  int8: 0x02,
  uint16: 0x03,
  int16: 0x04,
  uint32: 0x05,
  int32: 0x06,
  uint64: 0x07,
  int64: 0x08,
  float: 0x09,
  double: 0x0a,
  char: 0x0b,
  bool: 0x01,
};

/** "name:field:type;field:type" → { name, fields: [{ name, code, arrLen }] } */
function parseFormat(text, formats) {
  const at = text.indexOf(":");
  if (at < 0) return null;
  const name = text.slice(0, at);
  const body = text.slice(at + 1);
  const fields = [];
  for (const part of body.split(";")) {
    if (!part) continue;
    const colon = part.lastIndexOf(":");
    if (colon < 0) continue;
    const fname = part.slice(0, colon).trim();
    let ftype = part.slice(colon + 1).trim();
    let arrLen = 0;
    const m = /^([a-z0-9_]+)(?:\[(\d+)\])?$/.exec(ftype);
    if (!m) continue;
    ftype = m[1].toLowerCase();
    arrLen = m[2] ? Number(m[2]) : 0;
    if (TYPE_CODES[ftype]) {
      fields.push({ name: fname, code: TYPE_CODES[ftype], arrLen });
    } else {
      // 嵌套命名类型：一层展开（PX4 的 q:float[4]）
      const nested = formats.get(ftype);
      if (nested) {
        for (const f of nested.fields) {
          fields.push({ name: `${fname}.${f.name}`, code: f.code, arrLen: f.arrLen });
        }
      }
    }
  }
  return { name, fields };
}

function readFields(dv, offset, fields) {
  const out = {};
  for (const f of fields) {
    if (f.name.startsWith("_padding")) continue;
    const read = READERS[f.code];
    if (!read) continue;
    if (f.arrLen > 0) {
      const arr = [];
      for (let i = 0; i < f.arrLen; i++) {
        const [v, n] = read(dv, offset);
        arr.push(v);
        offset += n;
      }
      out[`${f.name}`] = arr.length > 0 ? arr : [];
      // 数值数组平铺出带下标的字段（e2e 与 Plot 的路径都用平铺形式）
      for (let i = 0; i < f.arrLen && i < 16; i++) out[`${f.name}.${i}`] = arr[i];
    } else {
      const [v, n] = read(dv, offset);
      out[f.name] = v;
      offset += n;
    }
  }
  return out;
}

xvdata.registerDataSource("ulog", {
  probe: (url) => /^ulog:/i.test(url) || /\.ulog(\?.*)?$/i.test(url),
  open: async (url) => {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`下载失败：HTTP ${resp.status}`);
    const buf = new Uint8Array(await resp.arrayBuffer());
    // 魔数
    for (let i = 0; i < MAGIC.length; i++) if (buf[i] !== MAGIC[i]) throw new Error("不是 ULog 文件（魔数不对）");
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let off = 8 + 8; // 魔数 + 头时间戳
    const formats = new Map();
    const subs = new Map(); // msg_id → { topic, fields }
    const publishes = [];
    while (off + 3 <= dv.byteLength) {
      const size = dv.getUint16(off, true);
      const type = dv.getUint8(off + 2);
      const body = off + 3;
      if (type === 0x42 && size >= 26) {
        // 'B' flag bits：兼容性标志里可能带「数据去掉」位；简单起见不处理
      } else if (type === 0x46) {
        // 'F' format：<u8 format_array_size><text（size-1 字节，末尾是 \0）>
        const len = dv.getUint8(body) - 1;
        const text = new TextDecoder().decode(buf.subarray(body + 1, body + 1 + len));
        const fmt = parseFormat(text, formats);
        if (fmt) formats.set(fmt.name, fmt);
      } else if ((type === 0x41 || type === 0x53) && size >= 7) {
        // 'A'/'S'：<u8 multi_id><u16 msg_id><u32 msg_size><topic>
        const multiId = dv.getUint8(body);
        const msgId = dv.getUint16(body + 1, true);
        const nameLen = size - 7;
        const topic = new TextDecoder().decode(buf.subarray(body + 7, body + 7 + nameLen)).replace(/\0.*$/, "");
        const fmt = formats.get(topic);
        subs.set(msgId, { topic: multiId > 0 ? `${topic}_${multiId}` : topic, fields: fmt ? fmt.fields : null });
      } else if (type === 0x44 && size >= 9) {
        // 'D' data：<u16 msg_id><u64 timestamp><fields…>
        const msgId = dv.getUint16(body, true);
        const tNs = Number(dv.getBigUint64(body + 2, true));
        const sub = subs.get(msgId);
        if (sub && sub.fields) {
          const value = readFields(dv, body + 10, sub.fields);
          const b64 = bytesToB64(buf.subarray(body + 10, off + 1 + size));
          publishes.push({ topic: sub.topic, schemaName: sub.topic, encoding: "json", logTimeNs: tNs, base64: b64, value });
        }
      }
      off += 3 + size; // size 不含 type 字节：一条消息 = u16 size + u8 type + payload
    }
    // 推给宿主：先把 JSON 文本作为负载，宿主按 encoding=json 解析
    for (const p of publishes) {
      const payload = new TextEncoder().encode(JSON.stringify(p.value));
      await xvdata.publishMessage({ topic: p.topic, schemaName: p.schemaName, encoding: "json", logTimeNs: p.logTimeNs, base64: bytesToB64(payload) });
    }
    await xvdata.finishSource();
    await xvdata.log(`ulog-source：${subs.size} 个话题、${publishes.length} 条消息`);
  },
});

function bytesToB64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
