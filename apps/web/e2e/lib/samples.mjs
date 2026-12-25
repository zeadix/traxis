/**
 * e2e 依赖的样例数据：哪些脚本要哪些包，包在不在。
 *
 * 样例分两类，差别在能不能进公开仓库：
 *   公开  ros-samples（入库，tests/ros/fixtures 转出来的小包）、samples/drive
 *         （入库，tests/synth/gen_drive.py 合成的 30 秒行车：4 路相机、3D、曲线、日志）、
 *         drive-long-1h（不入库，由合成录制拼出的 1 小时长包：tests/synth/make-long.sh 现做）、
 *         drive.xvp（不入库，samples/drive 的单文件版，e2e/lib/mkbundle.mjs 现封）
 *   私有  demo.xvp、shili-40s-v——真实录制，含公司数据，被 .gitignore 排除，只存在于开发机和
 *         自托管 runner 上。公开 CI 跑不了依赖它们的脚本。
 *
 * run-all.mjs 开跑前逐个脚本看一眼：缺样例的跳过并写明缺哪个；`XV_E2E_REQUIRE_ALL=1`（夜间档，
 * 自托管 runner）时缺样例算失败——免得样例没挂上、整批被静默跳过还报绿。
 *
 *   node e2e/run-all.mjs --list   只列清单不跑
 *
 * XV_E2E_ASSUME_MISSING=demo.xvp,shili-40s-v   把这些样例当成不在（本地模拟「干净的公开检出」，
 *                                                看公开 CI 上到底会跑哪些脚本）
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * 样例登记。`match` 用来在脚本的源码文本里认出这个样例（脚本里写的是 URL 路径或相对路径），
 * `at` 是它在磁盘上的位置（相对 apps/web）。
 */
export const SAMPLES = [
  {
    key: "demo.xvp",
    match: /\/demo\.xvp|\/demo\.xvp\//,
    at: "public/demo.xvp",
    private: true,
    note: "真实录制转出的目录包（131 通道）",
  },
  {
    key: "shili-40s-v",
    match: /shili-40s-v(?!\.xvp)/,
    at: "public/shili-40s-v",
    private: true,
    note: "40 秒真实行车录制（4 路相机）",
  },
  {
    key: "shili-40s-v.xvp",
    match: /shili-40s-v\.xvp/,
    at: ".dev-samples/shili-40s-v.xvp",
    private: true,
    note: "同一个录制的单文件包",
  },
  {
    key: "drive-long-1h",
    match: /drive-long-1h/,
    at: ".dev-samples/drive-long-1h",
    private: false,
    note: "1 小时长包（公开的合成录制拼的；不在磁盘上时跑 tests/synth/make-long.sh）",
  },
  {
    key: "samples-humanoid",
    match: /\/samples\/humanoid\b/,
    at: "public/samples/humanoid",
    private: false,
    note: "Synthetic humanoid with joint feedback and bilateral support forces",
  },
  {
    key: "samples-drive",
    match: /\/samples\/drive/,
    at: "public/samples/drive",
    private: false,
    note: "合成行车录制 30 秒（入库：4 路相机、3D 场景、曲线、日志，随包带布局）",
  },
  {
    key: "drive.xvp",
    match: /\/drive\.xvp/,
    at: ".dev-samples/drive.xvp",
    private: false,
    note: "公开样例 /samples/drive 的单文件版（不入库：bundle-sparse 开跑时用 lib/mkbundle.mjs 现封）",
    // 现封的：源目录在就算在
    present: () => samplePresent(sampleByKey("samples-drive")),
  },
  {
    key: "ros-samples",
    match: /ros-samples\//,
    at: "public/ros-samples",
    private: false,
    note: "ROS 消息小样例（入库，一个目录下几个小包）",
    // 它是装包的目录，不是包：里面至少得有一个包
    present: (p) => readdirSync(p).some((n) => existsSync(path.join(p, n, "index.bin")) || n.endsWith(".xvp")),
  },
];

export function sampleByKey(key) {
  return SAMPLES.find((s) => s.key === key);
}

/** 这个样例在磁盘上吗：目录包看 index.bin，单文件包看文件本身。 */
const ASSUME_MISSING = (process.env.XV_E2E_ASSUME_MISSING ?? "").split(",").filter(Boolean);

export function samplePresent(sample) {
  if (ASSUME_MISSING.includes(sample.key)) return false;
  const p = path.join(webRoot, sample.at);
  if (!existsSync(p)) return false;
  if (sample.present) return sample.present(p);
  if (statSync(p).isDirectory()) {
    return existsSync(path.join(p, "index.bin")) || existsSync(path.join(p, "manifest.json"));
  }
  return true;
}

/** 一个脚本的源码依赖哪些样例（按登记顺序）。 */
export function requirements(source) {
  return SAMPLES.filter((s) => s.match.test(source));
}

/** run-all 之外的入口（perf-gate、stability）也用它判断能不能跑。 */
export function missingRequirements(source) {
  return requirements(source).filter((s) => !samplePresent(s));
}
