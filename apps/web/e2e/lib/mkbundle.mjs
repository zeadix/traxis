/**
 * 把目录包封成单文件 .xvp（zip，全部 store），条目顺序与 xv_convert::write_bundle 一致：
 * index.bin → tracks/ 下各 pack（文件名序 = 索引的 file_paths 序）→ manifest.json →
 * sidecar（annotations.json / layout.json / robot.urdf，有哪个带哪个）。
 *
 * 给 e2e 现场生成公开样例的单文件版：和目录包是同一份数据，不值得在库里再存一份；
 * 也不用为了一条用例在 CI 上装 Rust 工具链。正式产出单文件包用 `xvdata convert … --format bundle`。
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { zipStore } from "../../../../tools/xvext.mjs";

/** 与 xv_bundle::SIDECARS 同序 */
const SIDECARS = ["annotations.json", "layout.json", "robot.urdf"];

/** 包目录里该进 bundle 的条目（名字 → 内容）。 */
export function bundleEntriesOf(pkgDir) {
  const out = [["index.bin", readFileSync(path.join(pkgDir, "index.bin"))]];
  const tracks = path.join(pkgDir, "tracks");
  for (const f of readdirSync(tracks).sort()) {
    if (f.endsWith(".bin")) out.push([`tracks/${f}`, readFileSync(path.join(tracks, f))]);
  }
  out.push(["manifest.json", readFileSync(path.join(pkgDir, "manifest.json"))]);
  for (const name of SIDECARS) {
    let data = null;
    try {
      data = readFileSync(path.join(pkgDir, name));
    } catch {
      /* 没有这个 sidecar */
    }
    if (data) out.push([name, data]);
  }
  return out;
}

/** 封成单文件包的字节。 */
export const makeBundle = (pkgDir) => zipStore(bundleEntriesOf(pkgDir));
