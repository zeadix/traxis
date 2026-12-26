#!/usr/bin/env node
/**
 * 内容安全策略检查（R5）：桌面壳的 CSP 对着生产构建跑一遍真实 e2e。
 *
 * CSP 写在 apps/desktop/src-tauri/tauri.conf.json 里，只许加载应用自己的代码。写紧了会把功能
 * 悄悄弄坏——Worker 起不来、瓦片不显示、实时连接连不上——要在桌面上点到那一步才发现。
 * 这里把 dist/ 用同一份 CSP 起一个静态服务（COOP / COEP 与开发服务器一致），页面里埋一个探针
 * 收集 `securitypolicyviolation`，再挑磁盘上有样例的 e2e 对着它跑。有违规或有用例失败就红。
 *
 * 样例：dist 里只有公开样例；私有样例（真实录制，被 .gitignore 排除）在本机时从 apps/web/public
 * 与 .dev-samples/ 补着供，所以本机上全量都跑得到，公开检出上只跑不依赖私有样例的那些
 * （与 e2e/run-all.mjs 的取舍一致）。开发时直接拿源码模块（/src/…）的脚本跑不了，自动跳过。
 *
 * 在浏览器里验的是同一份前端代码；Tauri 自己注入的那几段脚本与 IPC 由 Tauri 加 nonce / 走 ipc:，
 * 这部分只能在桌面运行时验收里看（docs/desktop-release-checklist.md）。
 *
 * 用法：node scripts/check-csp.mjs [dist 目录] [e2e 脚本名…]
 *       跑之前先 pnpm build；需要 Playwright 的 Chromium。给了脚本名就只跑这几套（调试用）。
 *       本机上 116 套里能跑 78 套，公开检出上 13 套。
 */
import { shard } from "./lib/shard.mjs";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SAMPLES } from "../e2e/lib/samples.mjs";
import { cleanTempCopies, listSuites, runSuiteAgainst } from "./lib/run-against.mjs";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [distArg, ...only] = process.argv.slice(2);
const dist = path.resolve(distArg ?? path.join(webRoot, "dist"));
const PORT = Number(process.env.XV_CSP_PORT ?? 5189);

if (!fs.existsSync(path.join(dist, "index.html"))) {
  console.error(`FAIL 找不到构建产物：${dist}（先 pnpm build）`);
  process.exit(1);
}
const tauriConf = JSON.parse(
  fs.readFileSync(path.resolve(webRoot, "../desktop/src-tauri/tauri.conf.json"), "utf8"),
);
const csp = tauriConf?.app?.security?.csp;
if (typeof csp !== "string" || !csp) {
  console.error("FAIL apps/desktop/src-tauri/tauri.conf.json 里没有 app.security.csp");
  process.exit(1);
}

// ---------------------------------------------------------------- 带 CSP 的静态服务

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".urdf": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".map": "application/json",
};

/**
 * 开发服务器那棵活树。dist 是构建那一刻的快照，而用例会在服务器起来之后才往 public/… 或
 * .dev-samples/… 里写东西（随包文件、现做的单文件包）再让应用重读；dist 里没有的路径，按开发
 * 服务器的规矩去找（每个请求现看目录）：public/<名字> 直接在根下，.dev-samples/<名字> 也按 /<名字>
 * 供（与 vite.config.ts 的 devSamples 一致）。本机上的私有样例（真实录制）就是这样补着供的，
 * 所以本机能全量跑；服务只监听 127.0.0.1。
 */
const LIVE_ROOTS = [path.join(webRoot, "public"), path.join(webRoot, ".dev-samples")];
const isFile = (p) => !!p && fs.existsSync(p) && fs.statSync(p).isFile();
/** 解析符号链接，但不跟出根目录之外 */
function under(root, p) {
  const real = fs.existsSync(p) ? fs.realpathSync(p) : p;
  return real.startsWith(fs.realpathSync(root) + path.sep) ? real : null;
}

/** 一个 URL 路径落在哪个文件上：先看 dist，再看活树；都不是返回 null。 */
function fileFor(urlPath) {
  const rel = decodeURIComponent(urlPath).replace(/^\/+/, "");
  const inDist = under(dist, path.resolve(dist, rel));
  if (isFile(inDist)) return inDist;
  const seg = /^([^/]+)(\/.*)?$/.exec(rel);
  if (!seg) return null;
  for (const root of LIVE_ROOTS) {
    if (!fs.existsSync(root)) continue;
    const target = path.resolve(root, seg[1]);
    // 顶层那一段只能是普通名字（. 与 .. 解析后跑不出根目录）；后面的相对路径也不许跑出它之外
    if (!target.startsWith(root + path.sep) || !fs.existsSync(target)) continue;
    if (fs.statSync(target).isFile()) {
      // 单文件包：只有 /<名字> 本身（不带后续路径）才是它
      if (seg[2] === undefined || seg[2] === "/") return target;
      continue;
    }
    // seg[2] 以 / 开头：要当成 target 下的相对路径（直接 resolve 会被当成绝对路径）
    const p = under(target, path.resolve(target, seg[2] ? `.${seg[2]}` : "."));
    if (isFile(p)) return p;
  }
  return null;
}

const violations = [];
const PROBE = `addEventListener("securitypolicyviolation", (e) => {
  navigator.sendBeacon("/__csp_violation", JSON.stringify({
    directive: e.violatedDirective, blocked: e.blockedURI, source: e.sourceFile, line: e.lineNumber,
    document: location.href, sample: String(e.sourceFile ?? "").split("/").slice(-1)[0] + ":" + e.lineNumber + ":" + e.columnNumber,
  }));
});`;

/** 页面里的探针：同源的一个外链脚本（CSP 下内联脚本会被挡，探针自己也得守规矩）。 */
const indexHtml = fs
  .readFileSync(path.join(dist, "index.html"), "utf8")
  .replace(/<head([^>]*)>/i, '<head$1><script src="/__csp_probe.js"></script>');

// 被打断（Ctrl-C）时别把临时拷贝留在 e2e/ 里
process.on("SIGINT", () => {
  cleanTempCopies(webRoot);
  process.exit(130);
});

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  // 与开发服务器一致：跨源隔离头，且一律不缓存（用例会往包旁边写随包文件再让应用重读，
  // 缓存了就把找不到时回的首页一直拿着）
  const base = {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cache-Control": "no-cache",
  };
  if (url.pathname === "/__csp_violation") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      try {
        violations.push(JSON.parse(body));
      } catch {
        violations.push({ directive: "?", blocked: body.slice(0, 200) });
      }
      res.writeHead(204).end();
    });
    return;
  }
  const send = (status, type, body, extra = {}) => {
    res.writeHead(status, { ...base, "Content-Type": type, "Content-Length": body.length, ...extra });
    res.end(req.method === "HEAD" ? undefined : body);
  };
  // 文档带 CSP；其它响应也带上，多一层保险（比如被当成文档打开的 JSON）
  const cspHeader = { "Content-Security-Policy": csp };
  if (url.pathname === "/__csp_probe.js") return send(200, MIME[".js"], Buffer.from(PROBE), cspHeader);
  if (url.pathname === "/" || url.pathname === "/index.html") {
    return send(200, MIME[".html"], Buffer.from(indexHtml), cspHeader);
  }
  const file = fileFor(url.pathname);
  // 找不到的回首页——与开发服务器一致（应用会试探包旁边有没有 annotations.json / robot.urdf 这些
  // 随包文件，没有就是没有；回 404 的话浏览器会把每次试探都记成控制台错误，e2e 的「零错误」就失真了）
  if (!file) {
    if (process.env.XV_CSP_LOG404) console.log(`  回首页 ${url.pathname}`);
    return send(200, MIME[".html"], Buffer.from(indexHtml), cspHeader);
  }
  const type = MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  const isDocument = /\.(html?|xml|svg|json|txt|md)$/i.test(file);
  let headers = isDocument ? cspHeader : {};
  // 扩展沙箱文档（X1）：被嵌进 require-corp 页面的 iframe 文档自己也要带 COEP，再给 CORP 放行不透明源。
  // 桌面 CSP 不能往它身上带：沙箱文档有自己的更严 meta CSP（ext-sandbox/index.html），而响应级的
  // frame-ancestors 'none' 会把宿主嵌它的 iframe 整个拦掉（meta 里 frame-ancestors 本就无效，桌面
  // 真实环境 = 只有 meta）——在这上面发现的「违规」是检查环境自己造的，不是产品问题。
  if (url.pathname.startsWith("/ext-sandbox/")) {
    headers = { ...headers, "Cross-Origin-Resource-Policy": "cross-origin" };
    if (isDocument) headers = { "Cross-Origin-Resource-Policy": "cross-origin" };
  }
  const size = fs.statSync(file).size;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    let end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) {
      return send(416, "text/plain; charset=utf-8", Buffer.from("range not satisfiable"), {
        ...headers,
        "Content-Range": `bytes */${size}`,
        "Accept-Ranges": "bytes",
      });
    }
    // 一次最多读 64MB，免得畸形的区间把内存吃光
    end = Math.min(end, start + 64 * 1024 * 1024 - 1);
    const body = Buffer.alloc(end - start + 1);
    const fd = fs.openSync(file, "r");
    fs.readSync(fd, body, 0, body.length, start);
    fs.closeSync(fd);
    return send(206, type, body, { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Accept-Ranges": "bytes" });
  }
  send(200, type, fs.readFileSync(file), { ...headers, "Accept-Ranges": "bytes" });
});

await new Promise((ok) => server.listen(PORT, "127.0.0.1", ok));
console.log(`CSP 静态服务：http://127.0.0.1:${PORT}（${dist}）`);
console.log(`CSP：${csp}`);
console.log(`dist 之外按开发服务器的规矩补着供：${LIVE_ROOTS.filter((d) => fs.existsSync(d)).map((d) => path.basename(d)).join(" ")}\n`);

// ---------------------------------------------------------------- 挑 e2e：磁盘上有样例的（开发时直接 import 源码模块的跑不了）

// 命令行上给了脚本名就只跑这几套（调试用）；不给就是全部能跑的
// 桌面壳的内容安全策略里有 frame-ancestors 'none'：应用不许被嵌进 iframe（桌面应用本来就不该被嵌）。
// 嵌入是给网页部署用的，那套部署不带这条策略——所以嵌入那一套在这儿跑不了，单独跳过。
// x5-postmessage 同理（宿主页 iframe 嵌查看器）。
const NOT_UNDER_CSP = new Set(["embed.mjs", "x5-postmessage.mjs"]);
const suites = shard((only.length ? only : listSuites(webRoot))
  .filter((f) => fs.existsSync(path.join(webRoot, "e2e", f)) && !NOT_UNDER_CSP.has(f))
  .sort());
console.log(`跑 ${suites.length} 套：${suites.join(" ")}\n`);

// ---------------------------------------------------------------- 跑

const fails = [];
for (const f of suites) {
  // e2e 里写死了开发服务器的地址：拷一份改指到 CSP 服务上（相对 import 不受影响），跑完就删
  // The normal seven-minute test timeout would always kill the opt-in
  // one-hour stability check. Leave setup / final reporting time as well.
  const hour = f === "stability.mjs" && process.env.XV_STABILITY_MIN === "1";
  const stream = f === "stability.mjs" && (hour || process.env.XV_STABILITY_LOG === "1");
  const r = await runSuiteAgainst(webRoot, path.join(webRoot, "e2e", f), PORT,
    hour ? 65 * 60_000 : undefined, stream ? chunk => process.stdout.write(chunk) : undefined);
  const bad = !r.ok;
  console.log(`${bad ? "FAIL" : "ok  "} ${f}${r.signal ? `（${r.signal}）` : ""}`);
  if (bad) {
    console.log(`  └─ ${r.out.trim().split("\n").slice(-20).join("\n  ")}`);
    fails.push(f);
  }
  if (violations.length) {
    for (const v of violations.splice(0)) {
      console.log(`  CSP 违规：${v.directive} 挡了 ${v.blocked}（${v.document ?? "?"} ← ${v.source}:${v.line}:${v.sample?.split(":").pop() ?? "?"}）`);
      if (!fails.includes(f)) fails.push(f);
    }
  }
}
server.close();

console.log(`\nTOTAL ${suites.length}  FAIL ${fails.length}${fails.length ? ": " + fails.join(", ") : ""}`);
process.exit(fails.length ? 1 : 0);
