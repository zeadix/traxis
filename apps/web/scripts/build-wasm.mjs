#!/usr/bin/env node
/**
 * wasm 产物：构建、同步、登记指纹，以及一致性校验。
 *
 *   pnpm build:wasm   构建两个模块 → 同步到 src/{wasm-pkg,convert-pkg} → 写 wasm-build-stamp.json
 *   pnpm check:wasm   校验产物与源码一致（CI 用；纯 node，不需要 wasm-pack）
 *
 * 背景：产物是提交进仓库的。只靠人记得重建，很容易出现"Rust 源码改了、产物还是旧的"，
 * 而这类问题只会在运行时暴露。stamp 记两样东西：
 *   srcHash  参与 wasm 构建的全部源码与清单的指纹 → 改了源码没重建就不匹配
 *   artifacts 每个产物文件的 sha256              → 重建了没同步（或只同步了一半）就不匹配
 *
 * 两个模块：
 *   主模块 crates/xv-wasm          → src/wasm-pkg      首屏加载，占体积预算
 *   转换模块 crates/xv-convert-wasm → src/convert-pkg  拖入 .mcap/.bag 时才加载，不占首屏预算
 * 转换模块曾经靠手工构建，源码改了产物跟不上；现在同一套构建与校验。
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

/** 提交进仓库的产物（与 `git ls-files apps/web/src/wasm-pkg` 保持一致） */
const ARTIFACTS = ["xv_wasm.js", "xv_wasm.d.ts", "xv_wasm_bg.wasm"];
/** 转换模块的产物（与 `git ls-files apps/web/src/convert-pkg` 保持一致） */
const CONVERT_ARTIFACTS = ["xv_convert_wasm.js", "xv_convert_wasm.d.ts", "xv_convert_wasm_bg.wasm", "xv_convert_wasm_bg.wasm.d.ts"];
/**
 * wasm 体积预算（gzip 后字节）。首屏总预算 0.45 MB，wasm 最多占 215 KB。转换模块懒加载，不占这个预算。
 * 预算是防「不小心带进新依赖」，不是逐年上调的指标——再加功能先想着挪到懒加载的转换模块。
 *
 * 2026-12 的两次调整：
 *  - 230 → 234 KB：日志面板开始认结构化日志，实测 230.1 KB；之后 R10 的解码修正把主模块顶到 233.9 KB，只剩 100 字节；
 *  - 234 → 215 KB：wasm 改按体积优化（下面 WASM_OPT_LEVEL），实测主模块 204.8 KB（原 232.5 KB），所以预算跟着降下来，
 *    给后面的功能留出约 10 KB。
 */
const WASM_GZIP_BUDGET = 215 * 1024;
/**
 * 主模块按体积优化。懒加载的转换模块在连续播放时需要实时解压，按速度优化
 *（环境变量传给 cargo），CLI 与桌面端的 release 构建不变。
 *
 * 实测（同一台机器、同一份源码）：
 *   体积（gzip）      opt-level 3 → 232.5 KB    s → 204.8 KB    z → 190.3 KB
 *   整段数值序列      3 → 7.5 ms                s → 9.1 ms      （scan：15.3 → 19.1 ms）
 *   过滤查询          3 → 4.8 ms                s → 5.7 ms
 *   点云解码（e2e）   3 → 122 ms                s → 110–118 ms
 * 取 s：省 26 KB（首屏少 11%），代价是走 JSON 的那几条路径慢两成——绝对值是一两毫秒，界面感知不到；
 * z 没有量过速度，不冒险。
 */
const WASM_OPT_LEVEL = "s";
const KB = (n) => `${(n / 1024).toFixed(1)} KB`;

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(scriptDir, "..");
const repoRoot = path.resolve(webRoot, "..", "..");
const stampPath = path.join(scriptDir, "wasm-build-stamp.json");
const srcDir = path.join(webRoot, "src", "wasm-pkg");
const convertDir = path.join(webRoot, "src", "convert-pkg");

function fail(msg) {
  console.error(`FAIL ${msg}`);
  process.exit(1);
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const hashFile = (p) => sha256(fs.readFileSync(p));

function walk(dir, out) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === "target" || ent.name === "node_modules") continue;
      walk(p, out);
    } else if (ent.isFile() && ent.name.endsWith(".rs")) {
      out.push(p);
    }
  }
  return out;
}

/** 参与 wasm 构建的文件：各 crate 的 Cargo.toml、build.rs、src 下的 .rs，加根清单与锁文件。 */
export function collectSourceFiles(root) {
  const files = [];
  const crates = path.join(root, "crates");
  for (const ent of fs.readdirSync(crates, { withFileTypes: true })) {
    if (!ent.isDirectory() || ent.name === "target") continue;
    const crate = path.join(crates, ent.name);
    for (const name of ["Cargo.toml", "build.rs"]) {
      if (fs.existsSync(path.join(crate, name))) files.push(path.join(crate, name));
    }
    const src = path.join(crate, "src");
    if (fs.existsSync(src)) walk(src, files);
  }
  for (const name of ["Cargo.toml", "Cargo.lock", "rust-toolchain", "rust-toolchain.toml", path.join(".cargo", "config.toml")]) {
    if (fs.existsSync(path.join(root, name))) files.push(path.join(root, name));
  }
  // 路径排序后再散列：与遍历顺序、操作系统无关
  return files.map((f) => path.relative(root, f).split(path.sep).join("/")).sort().map((f) => path.join(root, f));
}

export function computeSrcHash(root) {
  const files = collectSourceFiles(root);
  const h = createHash("sha256");
  for (const f of files) {
    h.update(path.relative(root, f).split(path.sep).join("/"));
    h.update("\0");
    h.update(fs.readFileSync(f));
    h.update("\0");
  }
  return { hash: h.digest("hex"), files: files.length };
}

function toolchain() {
  const ver = (cmd, args) => {
    const r = spawnSync(cmd, args, { encoding: "utf8" });
    return r.status === 0 ? (r.stdout || "").trim().split("\n")[0] : "(不可用)";
  };
  return { wasmPack: ver("wasm-pack", ["--version"]), rustc: ver("rustc", ["--version"]) };
}

/** 指纹登记内容。不含时间戳：同样的源码 + 产物 → 同样的文件，避免提交历史里的无谓差异。 */
export function makeStamp(root, artifactsDir, convertDir) {
  const hashDir = (dir, names) => Object.fromEntries(names.map((name) => [name, hashFile(path.join(dir, name))]));
  const wasm = fs.readFileSync(path.join(artifactsDir, "xv_wasm_bg.wasm"));
  const convert = fs.readFileSync(path.join(convertDir, "xv_convert_wasm_bg.wasm"));
  const src = computeSrcHash(root);
  return {
    srcHash: src.hash,
    sourceFiles: src.files,
    artifacts: hashDir(artifactsDir, ARTIFACTS),
    wasmBytes: wasm.length,
    wasmGzipBytes: zlib.gzipSync(wasm, { level: 9 }).length,
    convertArtifacts: hashDir(convertDir, CONVERT_ARTIFACTS),
    convertWasmBytes: convert.length,
    convertWasmGzipBytes: zlib.gzipSync(convert, { level: 9 }).length,
    toolchain: toolchain(),
  };
}

/** wasm-pack 构建一个模块到 <crate>/pkg，再把登记的产物拷进目标目录 */
function buildModule(crate, destDir, names) {
  // Rust panic locations can otherwise expose the build host in public WASM.
  const flags = process.env.CARGO_ENCODED_RUSTFLAGS?.split("\x1f") ??
    (process.env.RUSTFLAGS || "").split(/ +/).filter(Boolean);
  const cargo = path.resolve(process.env.CARGO_HOME || path.join(homedir(), ".cargo"));
  flags.push("--remap-path-prefix=" + cargo + "=/cargo", "--remap-path-prefix=" + repoRoot + "=/traxis");
  const r = spawnSync("wasm-pack", ["build", crate, "--target", "web", "--release", "--out-dir", "pkg"], {
    cwd: repoRoot,
    stdio: "inherit",
    env: {
      ...process.env,
      CARGO_ENCODED_RUSTFLAGS: flags.join("\x1f"),
      CARGO_PROFILE_RELEASE_OPT_LEVEL: destDir === convertDir ? "3" : WASM_OPT_LEVEL,
      // Optimize across crates only for the startup module. Keep the native
      // release and lazy converter on their existing throughput profiles.
      ...(destDir === srcDir ? { CARGO_PROFILE_RELEASE_LTO: "fat", CARGO_PROFILE_RELEASE_CODEGEN_UNITS: "1" } : {}),
    },
  });
  if (r.status !== 0) fail(`wasm-pack build 失败：${crate}`);
  const pkg = path.join(repoRoot, crate, "pkg");
  // wasm-pack looks only in the crate directory for the workspace license.
  fs.copyFileSync(path.join(repoRoot, "LICENSE"), path.join(pkg, "LICENSE"));
  // Older local wasm-pack builds may have placed metadata beside the JS.
  const localManifest = path.join(destDir, "package.json");
  if (fs.existsSync(localManifest)) fs.copyFileSync(path.join(pkg, "package.json"), localManifest);
  for (const name of names) {
    const from = path.join(pkg, name);
    if (!fs.existsSync(from)) fail(`${crate} 的构建输出缺少 ${name}`);
    fs.copyFileSync(from, path.join(destDir, name));
  }
}

function build() {
  if (spawnSync("wasm-pack", ["--version"]).status !== 0) {
    fail("未找到 wasm-pack。安装：cargo install wasm-pack（或 npm i -g wasm-pack）");
  }
  buildModule("crates/xv-wasm", srcDir, ARTIFACTS);
  buildModule("crates/xv-convert-wasm", convertDir, CONVERT_ARTIFACTS);
  const stamp = makeStamp(repoRoot, srcDir, convertDir);
  fs.writeFileSync(stampPath, `${JSON.stringify(stamp, null, 2)}\n`);
  console.log(`OK wasm 已构建并同步（${stamp.sourceFiles} 个源文件；主模块 ${KB(stamp.wasmGzipBytes)} gzip / 预算 ${KB(WASM_GZIP_BUDGET)}；转换模块 ${KB(stamp.convertWasmGzipBytes)} gzip，懒加载）`);
  console.log("提交时把 src/wasm-pkg、src/convert-pkg 与 scripts/wasm-build-stamp.json 一并带上。");
}

function check() {
  if (!fs.existsSync(stampPath)) fail("缺少 scripts/wasm-build-stamp.json：请运行 pnpm build:wasm");
  const stamp = JSON.parse(fs.readFileSync(stampPath, "utf8"));
  const problems = [];
  const src = computeSrcHash(repoRoot);
  if (src.hash !== stamp.srcHash) {
    problems.push(`Rust 源码或 Cargo 清单已变化（${src.files} 个参与构建的文件），但 wasm 产物没有重建`);
  }
  const checkDir = (dir, label, names, hashes) => {
    for (const name of names) {
      const p = path.join(dir, name);
      if (!fs.existsSync(p)) problems.push(`产物缺失：${label}/${name}`);
      else if (hashFile(p) !== hashes?.[name]) problems.push(`产物与登记不一致：${label}/${name}`);
    }
  };
  checkDir(srcDir, "src/wasm-pkg", ARTIFACTS, stamp.artifacts);
  checkDir(convertDir, "src/convert-pkg", CONVERT_ARTIFACTS, stamp.convertArtifacts);
  let gzip = 0;
  let overBudget = false;
  if (fs.existsSync(path.join(srcDir, "xv_wasm_bg.wasm"))) {
    gzip = zlib.gzipSync(fs.readFileSync(path.join(srcDir, "xv_wasm_bg.wasm")), { level: 9 }).length;
    if (gzip > WASM_GZIP_BUDGET) {
      overBudget = true;
      problems.push(`wasm gzip 体积 ${KB(gzip)} 超出预算 ${KB(WASM_GZIP_BUDGET)}`);
    }
  }
  if (problems.length) {
    for (const p of problems) console.error(`  - ${p}`);
    const fixes = [];
    if (problems.length > (overBudget ? 1 : 0)) {
      fixes.push("源码与产物不一致：运行 pnpm build:wasm，然后把 src/wasm-pkg、src/convert-pkg 与 scripts/wasm-build-stamp.json 一并提交");
    }
    if (overBudget) fixes.push("体积超预算：排查新增依赖；有确凿理由再调整脚本里的 WASM_GZIP_BUDGET");
    fail(`wasm 检查未通过。${fixes.join("；")}`);
  }
  console.log(`OK wasm 产物与源码一致（${src.files} 个源文件；主模块 gzip ${KB(gzip)} / 预算 ${KB(WASM_GZIP_BUDGET)}；转换模块 gzip ${KB(stamp.convertWasmGzipBytes)}，懒加载）`);
}

function main() {
  const arg = process.argv[2];
  if (arg === "--check") return check();
  if (arg === undefined || arg === "--build") return build();
  fail(`未知参数 ${arg}（可用：--build 默认 / --check）`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
