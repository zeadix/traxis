#!/usr/bin/env node
/**
 * Fill the package-manager manifest templates (the .in files under packaging/) with a released version.
 *
 *   node packaging/update-manifests.mjs <version> [--repo owner/name] [--sums SHA256SUMS]
 *                                        [--winget-publisher Name]
 *
 * Writes to packaging/generated/ (not committed): homebrew/xvdata.rb, aur/PKGBUILD,
 * winget/*.yaml — ready to copy into a Homebrew tap, the AUR, and a winget-pkgs PR.
 *
 * The checksums come from the release's SHA256SUMS (downloaded from GitHub, or --sums for a
 * local copy, e.g. when rehearsing with workflow artifacts). The repository is read from
 * `git remote get-url origin` unless --repo is given.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const version = args[0];
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
if (!version || !/^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(version)) {
  console.error("用法：update-manifests.mjs <版本号> [--repo owner/name] [--sums SHA256SUMS] [--winget-publisher 名字]");
  process.exit(2);
}
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

let repo = opt("--repo");
if (!repo) {
  try {
    const remote = execFileSync("git", ["remote", "get-url", "origin"], { cwd: root, encoding: "utf8" }).trim();
    repo = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(remote)?.[1];
  } catch {
    /* 没有 remote */
  }
}
if (!repo || !/^[^/]+\/[^/]+$/.test(repo)) {
  console.error("不知道仓库是哪个：给 --repo owner/name（仓库还没有 remote）");
  process.exit(2);
}

let sumsText = opt("--sums") ? fs.readFileSync(opt("--sums"), "utf8") : null;
if (!sumsText) {
  const base = `https://github.com/${repo}/releases/download/v${version}`;
  const res = await fetch(`${base}/SHA256SUMS`);
  if (!res.ok) {
    console.error(`下载 ${base}/SHA256SUMS 失败：HTTP ${res.status}`);
    process.exit(1);
  }
  sumsText = await res.text();
}
const sums = new Map(
  sumsText
    .split("\n")
    .map((l) => /^\s*([0-9a-f]{64})\s+\*?(.+?)\s*$/.exec(l))
    .filter(Boolean)
    .map((m) => [m[2], m[1]]),
);

const values = {
  "@@VERSION@@": version,
  "@@HOMEPAGE@@": `https://github.com/${repo}`,
  "@@DOWNLOAD_PAGE@@": `https://github.com/${repo}`,
  "@@DOWNLOAD_BASE@@": `https://github.com/${repo}/releases/download/v${version}`,
  "@@RELEASE_URL@@": `https://github.com/${repo}/releases/tag/v${version}`,
  "@@WINGET_PUBLISHER@@": opt("--winget-publisher") ?? "@@WINGET_PUBLISHER@@",
};
const missing = [];
const fill = (text) =>
  text.replace(/@@([^@]+)@@/g, (whole, key) => {
    if (key.startsWith("SHA256:")) {
      // cli:<target> = 命令行发布包；msi / nsis = Windows 的两个安装包；其余按文件名原样找
      const k = key.slice("SHA256:".length);
      const file = k.startsWith("cli:")
        ? `xvdata-${version}-${k.slice(4)}.tar.gz`
        : k === "msi"
          ? `traxis-desktop-windows-x86_64-${version}.msi`
          : k === "nsis"
            ? `traxis-desktop-windows-x86_64-${version}.exe`
            : k;
      const sum = sums.get(file);
      if (!sum) missing.push(file);
      return sum ?? whole;
    }
    return values[whole] ?? whole;
  });

const out = path.join(here, "generated");
const templates = [
  ["homebrew/xvdata.rb.in", "homebrew/xvdata.rb"],
  ["aur/PKGBUILD.in", "aur/PKGBUILD"],
  ["winget/xvdata.xvdata.yaml.in", "winget/xvdata.xvdata.yaml"],
  ["winget/xvdata.xvdata.installer.yaml.in", "winget/xvdata.xvdata.installer.yaml"],
  ["winget/xvdata.xvdata.locale.en-US.yaml.in", "winget/xvdata.xvdata.locale.en-US.yaml"],
];
for (const [src, dest] of templates) {
  const text = fill(fs.readFileSync(path.join(here, src), "utf8"));
  fs.mkdirSync(path.dirname(path.join(out, dest)), { recursive: true });
  fs.writeFileSync(path.join(out, dest), text);
  console.log(`写出 packaging/generated/${dest}`);
}
// 清单里留下没填上的占位符就提醒一句（比如 PRODUCT_CODE、没给 --winget-publisher）
for (const [, dest] of templates) {
  const left = [...new Set(fs.readFileSync(path.join(out, dest), "utf8").match(/@@[^@]+@@/g) ?? [])];
  if (left.length) console.log(`  ${dest} 里还有占位符要手填：${left.join(" ")}`);
}
if (missing.length) {
  console.error(`\nSHA256SUMS 里没有这些文件：${[...new Set(missing)].join(" ")}`);
  process.exit(1);
}
