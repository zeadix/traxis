#!/usr/bin/env node
/**
 * 从 CHANGELOG.md 里取出某个版本的发布说明（Markdown 原文，直接贴到 GitHub Release）。
 *
 *   node packaging/release-notes.mjs <版本号>          没有这个版本的段落就退出 1
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const version = process.argv[2];
const text = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "CHANGELOG.md"), "utf8");
const lines = text.split("\n");
const esc = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const start = lines.findIndex((l) => new RegExp(`^## \\[${esc}\\]`).test(l));
if (start < 0) {
  console.error(`CHANGELOG.md 里没有「## [${version}]」这一段`);
  process.exit(1);
}
let end = lines.findIndex((l, i) => i > start && /^## /.test(l));
if (end < 0) end = lines.length;
process.stdout.write(lines.slice(start + 1, end).join("\n").trim() + "\n");
