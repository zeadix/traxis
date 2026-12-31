#!/usr/bin/env node
/**
 * 重新生成应用图标：icons/icon.svg → 1024×1024 的 PNG（用 Chromium 渲染，借用 apps/web 的
 * Playwright）→ `pnpm exec tauri icon` 出整套 PNG / icns / ico。
 *
 * 只在改了 icon.svg 之后需要跑（平时不用；生成的文件都在库里）：
 *   node apps/desktop/scripts/make-icons.mjs
 *
 * tauri icon 还会顺手生成 android/ 与 ios/ 下的移动端图标——这个应用只有桌面端，跑完删掉。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const icons = path.join(repo, "apps/desktop/src-tauri/icons");
const svgPath = path.join(icons, "icon.svg");
const outPng = path.join(icons, "icon.png");

const { chromium } = await import(pathToFileURL(path.join(repo, "apps/web/node_modules/playwright/index.mjs")).href);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1024, height: 1024 }, deviceScaleFactor: 1 });
await page.setContent(`<style>html,body{margin:0;background:transparent}</style>${fs.readFileSync(svgPath, "utf8")}`);
await page.screenshot({ path: outPng, omitBackground: true });
await browser.close();

const cli = fileURLToPath(import.meta.resolve("@tauri-apps/cli/tauri.js"));
const tauri = spawnSync(process.execPath, [cli, "icon", outPng, "-o", icons], { stdio: "inherit" });
if (tauri.status !== 0) process.exit(tauri.status ?? 1);
for (const dir of ["android", "ios"]) fs.rmSync(path.join(icons, dir), { recursive: true, force: true });
console.log(`图标已重新生成：${path.relative(repo, icons)}`);
