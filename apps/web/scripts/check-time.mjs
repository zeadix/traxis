// 从仓库根目录运行 node apps/web/scripts/check-time.mjs
// 只读核对随库公开样例中 /tf 的原始消息和同一时刻的变换。发现差异时退出码为 1。
import { readFileSync } from "node:fs";
import { initSync, XvpPackage } from "../src/wasm-pkg/xv_wasm.js";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url));
const fromDrive = (p) => read("public/samples/drive/" + p);
initSync({ module: read("src/wasm-pkg/xv_wasm_bg.wasm") });
const pkg = new XvpPackage(fromDrive("index.bin"));
pkg.load_manifest(fromDrive("manifest.json"));
for (const path of JSON.parse(pkg.pack_paths_json())) pkg.add_pack(path, fromDrive(path));
const channel = JSON.parse(pkg.channels_json()).find((c) => c.topic === "/tf");
const start = pkg.start_time_ns();
const measurements = [0, 500, 1000, 1500, 1800].map((ms) => {
  const t = start + ms * 1e6;
  const message = JSON.parse(new TextDecoder().decode(pkg.raw_message_bytes(channel.id, t)));
  const edge = message.frameTransforms.find((e) => e.parent_frame_id === "map" && e.child_frame_id === "base_link");
  const sourceMs = (edge.timestamp.sec * 1e9 - start + edge.timestamp.nsec) / 1e6;
  const { x, y } = edge.translation;
  const tf = JSON.parse(pkg.tf_snapshot(channel.id, t, "map", 4)).frames.base_link;
  const [tx, ty] = tf.mat4.slice(12, 14);
  const error = Math.hypot(x - tx, y - ty);
  const round = (v) => Number(v.toFixed(4));
  return { ms, sourceMs, x: round(x), y: round(y), tx: round(tx), ty: round(ty),
    errorM: round(error), ageNs: tf.ageNs, pass: sourceMs === ms && error < 1e-5 };
});
console.table(measurements);
if (measurements.some((m) => !m.pass)) process.exitCode = 1;
pkg.free();
