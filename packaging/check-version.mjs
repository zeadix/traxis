#!/usr/bin/env node
/**
 * 版本一致性检查：发布时 tag 上的版本号必须与仓库里的几处一致。
 *
 *   node packaging/check-version.mjs <版本号>
 *
 * 不一致时列出差别并退出 1——免得打出来的安装包、命令行工具、文档各说各的版本。
 * CHANGELOG 里还得有这个版本的段落（发布前把 [Unreleased] 改成 [版本] - 日期）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const version = process.argv[2];
if (!version || !/^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(version)) {
  console.error("用法：check-version.mjs <版本号>（如 0.2.0）");
  process.exit(2);
}
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(repo, p), "utf8");

const found = [
  ["Cargo.toml（工作区）", /^version\s*=\s*"([^"]+)"/m.exec(read("Cargo.toml").split("[workspace.package]")[1] ?? "")?.[1]],
  ["apps/web/package.json", JSON.parse(read("apps/web/package.json")).version],
  ["apps/desktop/src-tauri/tauri.conf.json", JSON.parse(read("apps/desktop/src-tauri/tauri.conf.json")).version],
  ["CHANGELOG.md", new RegExp(`^##+ \\[?${version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]?(\\s|-|$)`, "m").test(read("CHANGELOG.md")) ? version : null],
];

let bad = 0;
for (const [where, got] of found) {
  if (got === version) console.log(`ok   ${where}：${got}`);
  else {
    bad += 1;
    console.log(`FAIL ${where}：${got ?? "没有这个版本"}（应为 ${version}）`);
  }
}
if (bad) {
  console.error(`\n${bad} 处不一致。发布前把它们改成同一个版本号（CHANGELOG 里把 [Unreleased] 改成 [${version}] - 日期）`);
  process.exit(1);
}
