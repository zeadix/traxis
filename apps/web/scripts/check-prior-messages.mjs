// 从仓库根目录运行 node apps/web/scripts/check-prior-messages.mjs（Node 22.18+）。
// 使用已恢复的公开 drive，整段顺序解码为参考，检验 XVP 点查和原始负载跨块一致。
import { existsSync, readFileSync } from "node:fs";
import { initSync, XvpPackage } from "../src/wasm-pkg/xv_wasm.js";

function readDrive(path) {
  const file = new URL("../public/samples/drive/" + path, import.meta.url);
  if (!existsSync(file)) throw Error("缺少公开 drive 样例文件，请先恢复样例：" + path);
  return readFileSync(file);
}

// 仅从 JSON 原文字面值恢复 ns。先转 Number 再转 BigInt 会在采样边界抹掉亚微秒偏差。
function exactTimes(text) {
  return JSON.parse(text, (key, value, context) => key === "t" ? BigInt(context.source) : value);
}

const totals = { channels: 0, samples: 0, queries: 0, rawQueries: 0, future: 0, missing: 0, wrong: 0, badRaw: 0 };
const failures = [];
function mismatch(field, id, timeNs) {
  totals[field]++;
  if (failures.length < 8) failures.push({ field, id, timeNs: BigInt(timeNs).toString() });
}

function checkChannel(pkg, id, start, end) {
  const limit = 20_000;
  const { messages } = exactTimes(pkg.query_messages(id, start, end, "", limit));
  if (!messages.length || messages.length >= limit) throw Error("通道参考数据为空或可能被截断，id=" + id);
  totals.channels++;
  totals.samples += messages.length;
  const times = new Set();
  for (let offset = 0; offset <= end - start; offset += 5_000_000) times.add(start + offset);
  // WASM 点查接口的输入是 f64，在本样例的 Unix 纳秒时间量级相邻可表示值相差 256ns。
  for (const { t } of messages) {
    const at = Number(t);
    times.add(at - 256).add(at).add(at + 256);
  }
  let cursor = 0;
  for (const at of [...times].sort((a, b) => a - b)) {
    const ns = BigInt(at);
    while (cursor < messages.length && messages[cursor].t <= ns) cursor++;
    const prior = messages[cursor - 1];
    const stamp = pkg.latest_log_time(id, at);
    totals.queries++;
    if (stamp > at) mismatch("future", id, at);
    else if (stamp !== Number(prior?.t ?? -1)) mismatch(stamp === -1 ? "missing" : "wrong", id, at);
    // 首次采样前原始接口保留首条钳制，时间接口必须返回 -1。
    if (!prior) continue;
    totals.rawQueries++;
    const raw = exactTimes(pkg.raw_message(id, at));
    if (raw.t !== prior.t || raw.base64 !== prior.base64) mismatch("badRaw", id, at);
  }
}

initSync({ module: readFileSync(new URL("../src/wasm-pkg/xv_wasm_bg.wasm", import.meta.url)) });
const pkg = new XvpPackage(readDrive("index.bin"));
try {
  for (const path of JSON.parse(pkg.pack_paths_json())) pkg.add_pack(path, readDrive(path));
  const start = pkg.start_time_ns();
  const end = start + Math.ceil((pkg.end_time_ns() - start) / 1e9) * 1e9;
  const channels = JSON.parse(pkg.channels_json()).filter(({ kind }) => kind !== "video" && kind !== "image");
  if (!channels.some(({ id }) => id === 39) || !channels.some(({ id }) => id === 12)) {
    throw Error("公开 drive 缺少跨块回归所需的相机或车辆状态通道");
  }
  for (const { id } of channels) checkChannel(pkg, id, start, end);
  console.log(JSON.stringify(totals));
  if (failures.length) {
    console.table(failures);
    process.exitCode = 1;
  }
} finally {
  pkg.free();
}
