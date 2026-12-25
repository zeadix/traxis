/**
 * 审计开发服务器：它提供的每个模块是否与磁盘上的源码一致。
 *
 * vite 开发服务器的文件监听偶尔会漏掉一次写入，此后一直提供修改前的模块。
 * 实际观察到的一次（2026-11-26）：服务器记录的某模块最后一次变更是 18:37:17.955，
 * 而文件的修改时间是 18:37:17.966——最后那次写入没有被处理，原因未查明。
 * 对着旧代码跑 e2e，通过和失败都不可信——所以跑 e2e（尤其是性能门禁）之前先跑这个。
 *
 * CSS 另查一处：页面实际用的是 Vite 包装出的 JS 模块里注入的样式字符串，它与磁盘不一致（甚至为空）也算过期。
 *
 * 用法：node scripts/audit-devserver.mjs [源码目录] [服务器地址]
 * 发现过期模块时：touch 对应的文件让监听重新读一次；不行就重启开发服务器。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const norm = (s) => s.replace(/\r\n/g, "\n");

/** CSS：去掉注释、压掉空白差异（vite 会把 `a="b"` 规范化成 `a=b`）。 */
const cssNorm = (s) =>
  norm(s)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/["']/g, "")
    .replace(/\s+/g, " ")
    .trim();

function walk(dir, webRoot, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "wasm-pkg" && name !== "node_modules") walk(p, webRoot, out);
    } else if (/\.(ts|tsx|css)$/.test(name) && !name.endsWith(".d.ts")) {
      out.push({ file: p, url: "/" + relative(webRoot, p) });
    }
  }
  return out;
}

/**
 * @returns {Promise<{ total: number, stale: string[], unreachable: string[], unchecked: number }>}
 */
export async function auditDevServer(srcDir, base) {
  const webRoot = join(srcDir, "..");
  const files = walk(srcDir, webRoot);
  const out = { total: files.length, stale: [], unreachable: [], unchecked: 0 };
  for (const { file, url } of files) {
    let text;
    try {
      const r = await fetch(`${base}${url}${url.endsWith(".css") ? "?direct" : ""}`);
      if (!r.ok) {
        out.unreachable.push(`${url} HTTP ${r.status}`);
        continue;
      }
      text = await r.text();
    } catch (e) {
      out.unreachable.push(`${url} ${String(e).slice(0, 80)}`);
      continue;
    }
    const disk = readFileSync(file, "utf8");
    if (url.endsWith(".css")) {
      const stale = `${url}  磁盘修改于 ${statSync(file).mtime.toTimeString().slice(0, 8)}`;
      if (cssNorm(disk) !== cssNorm(text)) {
        out.stale.push(stale);
        continue;
      }
      // ?direct 不经过 Vite 的转换缓存；页面实际用的是 /src/x.css 这个 JS 模块里注入的 CSS 字符串。
      // 它可能停在旧状态：文件被清空再写入的空档里恰好被读到，就会缓存成空字符串，整张样式表失效。
      const mod = await (await fetch(`${base}${url}`)).text();
      const lit = mod.match(/const __vite__css = ("(?:[^"\\]|\\.)*")/);
      const injected = lit ? JSON.parse(lit[1]) : null;
      if (injected === null || cssNorm(injected) !== cssNorm(disk)) {
        out.stale.push(`${stale}（页面实际注入的样式与磁盘不一致${injected === "" ? "，是空的" : ""}）`);
      }
      continue;
    }
    // 转换后的 JS 模块内嵌 sourcemap，sourcesContent 就是它读到的源码
    const m = text.match(/sourceMappingURL=data:application\/json;base64,([A-Za-z0-9+/=]+)/);
    const served = m ? JSON.parse(Buffer.from(m[1], "base64").toString("utf8")).sourcesContent?.[0] : null;
    if (served == null) {
      out.unchecked++;
      continue;
    }
    if (norm(served) !== norm(disk)) out.stale.push(`${url}  磁盘修改于 ${statSync(file).mtime.toTimeString().slice(0, 8)}`);
  }
  return out;
}

const isMain = !!process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const srcDir = process.argv[2] ?? join(import.meta.dirname, "..", "src");
  const base = process.argv[3] ?? "http://localhost:5183";
  let r;
  try {
    r = await auditDevServer(srcDir, base);
  } catch (e) {
    console.log(`FAIL 开发服务器不可访问（${base}）：${String(e).slice(0, 120)}`);
    process.exit(2);
  }
  for (const s of r.stale) console.log(`  过期    ${s}`);
  for (const s of r.unreachable) console.log(`  取不到  ${s}`);
  if (r.unchecked) console.log(`  （${r.unchecked} 个模块没有内嵌源码，未比对）`);
  if (r.stale.length) {
    console.log(`FAIL 开发服务器提供的模块与磁盘源码不一致：${r.stale.length}/${r.total} 个过期。touch 这些文件后重试，不行就重启开发服务器`);
    process.exit(1);
  }
  if (r.unreachable.length) {
    console.log(`FAIL 有 ${r.unreachable.length} 个模块取不到`);
    process.exit(1);
  }
  console.log(`OK 开发服务器提供的 ${r.total} 个模块与磁盘源码一致`);
}
