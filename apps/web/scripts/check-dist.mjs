#!/usr/bin/env node
/**
 * 构建产物检查：dist/ 里不能有真实录制。
 *
 * 真实录制（demo.xvp、shili-*、.dev-samples 这些开发机上的目录）含公司数据，只是给开发服务器与 e2e 用的；public/ 的复制走
 * vite.config.ts 里的白名单，这里在构建后再查一遍——白名单写宽了、或者有人把别的东西放进 public/，
 * 这一步拦住，不让它随部署发出去。
 *
 * 用法：node scripts/check-dist.mjs [dist 目录]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.resolve(process.argv[2] ?? path.join(webRoot, "dist"));

if (!fs.existsSync(dist)) {
  console.error(`FAIL 找不到构建产物：${dist}（先 pnpm build）`);
  process.exit(1);
}

/** 不许出现在产物里的名字：真实录制与开发用样例 */
const FORBIDDEN = [/^demo\.xvp$/, /^shili-/, /^\.dev-samples$/, /\.bak$/i, /^raw-/];

const bad = [];
/** 产物里允许的录制与数据包：入库的公开样例（转换用的小夹具、ROS 小包、合成的行车样例） */
const isRecording = (name) => name.endsWith(".xvp") || /\.(mcap|bag|db3)$/i.test(name);
const allowedPackages = (p) => process.env.TRAXIS_DISTRIBUTION !== "1" && (p.startsWith("ros-samples") || p.startsWith("samples") || p === "convert-fixture.mcap");

function walk(dir, rel) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (FORBIDDEN.some((re) => re.test(e.name))) bad.push(r);
    // 符号链接：录制常常是软链接进来的，产物里不该有
    if (e.isSymbolicLink()) bad.push(`${r}（符号链接）`);
    if (e.isDirectory()) {
      // 目录包只认公开样例
      if (fs.existsSync(path.join(dir, e.name, "index.bin")) && !allowedPackages(r)) bad.push(`${r}（目录包）`);
      walk(path.join(dir, e.name), r);
    } else if (isRecording(e.name) && !allowedPackages(r)) {
      bad.push(`${r}（录制或数据包）`);
    }
  }
}
walk(dist, "");

if (bad.length) {
  console.error(`FAIL 构建产物里有不该发出去的东西（${dist}）：`);
  for (const b of bad) console.error(`  ${b}`);
  process.exit(1);
}
const total = fs.readdirSync(dist).length;
console.log(`OK 构建产物里没有真实录制（${dist}，${total} 个顶层条目）`);
