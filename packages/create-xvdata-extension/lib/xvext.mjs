/**
 * 不依赖 Rust 的扩展包工具（Node）：把一个目录封成 `.xvext`（zip，全部 store，字节确定），算 sha256。
 *
 * 正式产出用 `xvdata ext pack`（crates/xv-cli/src/ext.rs，清单校验更全）；这里是给没有 Rust 工具链的场合：
 * 注册表的构建（registry/build.mjs）与 e2e 现场造测试扩展包。条目顺序与 CLI 一致：
 * manifest.json 第一，其余按路径排序；点开头的、node_modules、dist、.xvext、脚手架的工具文件（pack.mjs / package.json）不进包。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist"]);
/** 脚手架生成项目时带的工具文件，不属于扩展本身 */
const SKIP_FILES = new Set(["api3.d.ts", "pack.mjs", "package.json", "package-lock.json", "pnpm-lock.yaml"]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 一组条目（名字 → 内容，按给定顺序）封成 zip（全部 store）。时间取 1980-01-01，字节确定。 */
export function zipStore(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  const u16 = (n) => [n & 0xff, (n >>> 8) & 0xff];
  const u32 = (n) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
  for (const [name, data] of entries) {
    const nameBytes = Buffer.from(name, "utf8");
    const crc = crc32(data);
    // 本地文件头：版本 2.0、store、不用数据描述符、文件名按 UTF-8；dos 时间 0 不是合法日期，取 1980-01-01
    const local = Buffer.from([
      ...u32(0x04034b50), ...u16(20), ...u16(0x800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length),
      ...u16(nameBytes.length), ...u16(0), ...nameBytes,
    ]);
    chunks.push(local, data);
    central.push(
      Buffer.from([
        ...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length),
        ...u16(nameBytes.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset), ...nameBytes,
      ]),
    );
    offset += local.length + data.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.from([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(entries.length), ...u16(entries.length), ...u32(cd.length), ...u32(offset), ...u16(0)]);
  return Buffer.concat([...chunks, cd, eocd]);
}

function collect(dir, into, rel = "") {
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith(".") || name.endsWith(".xvext") || SKIP_DIRS.has(name) || SKIP_FILES.has(name)) continue;
    const full = path.join(dir, name);
    const r = rel ? `${rel}/${name}` : name;
    if (statSync(full).isDirectory()) collect(full, into, r);
    else into.push(r);
  }
  return into;
}

/** 把扩展目录封成 .xvext：返回字节、sha256 与清单。清单不合法（名字 / 版本 / 能力）直接抛。 */
export function packExtDir(dir) {
  const manifestBytes = readFileSync(path.join(dir, "manifest.json"));
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  if (!["3.0.0", ">=3.0.0", "^3.0.0", "~3.0.0"].includes(manifest.engines)) {
    throw Error('仅支持扩展 API v3，请在 manifest.json 中声明 "engines": ">=3.0.0"');
  }
  const errors = [];
  if (!/^[a-z0-9][a-z0-9-]*$/.test(manifest.name ?? "")) errors.push("name 只能是小写字母、数字与连字符");
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(manifest.version ?? "")) errors.push("version 要是语义化版本（1.2.0）");
  const known = ["data:read", "playback:control", "layout:read", "network", "storage"];
  for (const p of manifest.permissions ?? []) if (!known.includes(p)) errors.push(`不认识的能力：${p}`);
  if (manifest.dependencies !== undefined) {
    const dependencies = manifest.dependencies;
    const version = /^(?:>=|\^|~)?(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/;
    if (!Array.isArray(dependencies) || dependencies.length > 16 ||
        (dependencies.length && manifest.contributes?.models !== undefined) ||
        new Set(dependencies.map(row => row?.name)).size !== dependencies.length ||
        dependencies.some(row => !row || typeof row !== "object" || Object.keys(row).length !== 2 ||
          typeof row.name !== "string" || !/^[a-z0-9][a-z0-9-]{0,127}$/.test(row.name) ||
          row.name === manifest.name || typeof row.version !== "string" || !version.test(row.version))) {
      errors.push("扩展依赖需要有效且唯一的 name 与 version，模型资源包不能声明依赖");
    }
  }
  if (errors.length) throw new Error(`扩展清单不合法：${errors.join("；")}（${dir}）`);
  const entry = manifest.entry ?? "main.js";
  const files = collect(dir, []).filter((f) => f !== "manifest.json");
  if (!files.includes(entry)) throw new Error(`目录里没有入口文件 ${entry}：${dir}`);
  const bytes = zipStore([["manifest.json", manifestBytes], ...files.map((f) => [f, readFileSync(path.join(dir, f))])]);
  return { bytes, sha256: createHash("sha256").update(bytes).digest("hex"), manifest, entries: files.length + 1 };
}

export const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");
