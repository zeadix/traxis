#!/usr/bin/env node
/**
 * 部署镜像的冒烟（R8）：deploy/Dockerfile 的镜像起来以后，响应头与字节区间对不对，
 * 再把公开检出上跑得了的 e2e 对着它跑一遍。
 *
 *   node deploy/smoke.mjs                      构建 deploy/Dockerfile 的镜像并验它
 *   node deploy/smoke.mjs --image 名字:标签     验一个已经构建好的镜像（发布流水线用）
 *
 * 要先 pnpm build（镜像里装的就是 apps/web/dist）；需要 docker、gzip 与 Playwright 的 Chromium。
 * 取字节用 http.request 而不是 fetch：fetch 会把 gzip 悄悄解掉，这儿要看的正是线上发了什么编码。
 * 容器只监听 127.0.0.1:18080，跑完就删。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { request as httpRequest } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { listSuites, runSuiteAgainst } from "../apps/web/scripts/lib/run-against.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webRoot = path.join(repo, "apps/web");
const PORT = 18080;
const BASE = `http://127.0.0.1:${PORT}`;
const GZIP = { "Accept-Encoding": "gzip" };

const args = process.argv.slice(2);
const image = args[0] === "--image" ? args[1] : "xvdata-web:smoketest";
const failed = [];
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? `（${detail}）` : ""}`);
  if (!ok) failed.push(name);
};

if (!fs.existsSync(path.join(webRoot, "dist/index.html"))) {
  console.error("FAIL 找不到 apps/web/dist（先在 apps/web 下 pnpm build）");
  process.exit(1);
}
if (args[0] !== "--image") {
  console.log(`构建镜像 ${image}…`);
  const build = spawnSync("docker", ["build", "-q", "-f", "deploy/Dockerfile", "-t", image, "."], { cwd: repo, stdio: "inherit" });
  if (build.status !== 0) process.exit(build.status ?? 1);
}

// 挂两份样例：一份带预压缩版本（验「整份请求发 .gz、带 Range 的发原始字节」），一份不带
const packages = fs.mkdtempSync("/tmp/xv-smoke-pkgs.");
fs.chmodSync(packages, 0o755); // mkdtemp 建的是 0700，容器里的 nginx 进不去
const sample = path.join(webRoot, "public/ros-samples/misc-ros2");
const raw = fs.readFileSync(path.join(sample, "index.bin"));
fs.cpSync(sample, path.join(packages, "precompressed"), { recursive: true });
fs.cpSync(sample, path.join(packages, "plain"), { recursive: true });
spawnSync("gzip", ["-kf", path.join(packages, "precompressed/index.bin")]);

const container = `xv-web-smoke-${process.pid}`;
const cleanup = () => {
  spawnSync("docker", ["rm", "-f", container], { stdio: "ignore" });
  fs.rmSync(packages, { recursive: true, force: true });
};
process.on("SIGINT", () => {
  cleanup();
  process.exit(130);
});
const started = spawnSync("docker", ["run", "--name", container, "-d", "-p", `127.0.0.1:${PORT}:80`, "-v", `${packages}:/packages:ro`, ...["ros-samples","samples","convert-fixture.mcap"].flatMap(name=>["-v",`${webRoot}/public/${name}:/usr/share/nginx/html/${name}:ro`]), image], { encoding: "utf8" });
if (started.status !== 0) {
  console.error("FAIL 容器起不来：", started.stderr.trim());
  cleanup();
  process.exit(1);
}

try {
  let up = false;
  for (let i = 0; i < 30 && !up; i++) {
    try {
      up = (await fetch(`${BASE}/`)).ok;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  check("首页应答", up);
  const slice = (from, to) => raw.subarray(from, to + 1);
  const sameBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  /**
   * 原样取一份回来：body 是线上发的字节，bytes 是解压以后的（没压缩时两者相同）。
   * 路径不做规范化，`..` 原样发给 nginx。
   */
  const get = (url, headers = {}) =>
    new Promise((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port: PORT, path: url, headers }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const body = new Uint8Array(Buffer.concat(chunks));
          const encoding = res.headers["content-encoding"] ?? "";
          const bytes = encoding === "gzip" ? new Uint8Array(gunzipSync(body)) : body;
          const lower = Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k.toLowerCase(), v]));
          resolve({ body, bytes, status: res.statusCode, header: (name) => lower[name.toLowerCase()] ?? "" });
        });
      });
      req.on("error", reject);
      req.end();
    });
  const h = (g, name) => g.header(name);
  const expectSlice = async (name, url, headers, status, bytes) => {
    const g = await get(url, headers);
    check(name, g.status === status && sameBytes(g.bytes, bytes), `HTTP ${g.status}，${g.bytes.length} 字节`);
    return g;
  };

  // ---------------------------------------------------------------- 站点
  let g = await get("/");
  check("跨源隔离头（COOP / COEP）", h(g, "cross-origin-opener-policy") === "same-origin" && h(g, "cross-origin-embedder-policy") === "require-corp");
  check("入口页不缓存", /no-cache/.test(h(g, "cache-control")), h(g, "cache-control"));
  const asset = /assets\/index-[\w-]+\.js/.exec(fs.readFileSync(path.join(webRoot, "dist/index.html"), "utf8"))[0];
  g = await get(`/${asset}`, GZIP);
  check("带哈希的资源永久缓存", /immutable/.test(h(g, "cache-control")), h(g, "cache-control"));
  check("文本资源走压缩", h(g, "content-encoding") === "gzip");
  g = await get("/some/route");
  check("其它路径回首页", g.status === 200 && /text\/html/.test(h(g, "content-type")), `${g.status} ${h(g, "content-type")}`);

  // ---------------------------------------------------------------- 部署样例（没有预压缩版本）：区间是原始字节
  g = await expectSlice("样例的区间读：206，字节对得上", "/ros-samples/misc-ros2/index.bin", { ...GZIP, Range: "bytes=10-29" }, 206, slice(10, 29));
  check("Content-Range 报偏移与总长", h(g, "content-range") === `bytes 10-29/${raw.length}`, h(g, "content-range"));
  check("206 带缓存头", /max-age/.test(h(g, "cache-control")), h(g, "cache-control"));
  check("包文件的 Content-Type 是字节流", h(g, "content-type") === "application/octet-stream", h(g, "content-type"));
  g = await expectSlice("单文件包的后缀区间（读 zip 中央目录用）", "/ros-samples/misc-ros2.xvp", { ...GZIP, Range: "bytes=-22" }, 206, new Uint8Array(fs.readFileSync(path.join(webRoot, "public/ros-samples/misc-ros2.xvp"))).subarray(-22));
  g = await get("/ros-samples/misc-ros2/index.bin", { Range: `bytes=${raw.length + 5}-` });
  check("越界区间：416 并报总长", g.status === 416 && h(g, "content-range") === `bytes */${raw.length}`, `${g.status} ${h(g, "content-range")}`);
  g = await get("/ros-samples/misc-ros2/nothing.bin");
  check("包里没有的文件：404（不回首页）", g.status === 404, `HTTP ${g.status}`);

  // ---------------------------------------------------------------- 挂载的包：跨源头，与预压缩 / Range 的配合
  g = await get("/packages/plain/index.bin", { Range: "bytes=0-9" });
  check("挂载的包：跨源头（CORS，能读到 Content-Range）", h(g, "access-control-allow-origin") === "*" && /Content-Range/.test(h(g, "access-control-expose-headers")));
  g = await get("/packages/plain/index.bin", GZIP);
  check("没有预压缩版本的包：不压缩，整份原始字节", h(g, "content-encoding") !== "gzip" && sameBytes(g.bytes, raw), h(g, "content-encoding"));
  g = await get("/packages/precompressed/index.bin", GZIP);
  check("有预压缩版本的包：整份请求发压缩内容", h(g, "content-encoding") === "gzip" && g.body.length < raw.length && sameBytes(g.bytes, raw), `${h(g, "content-encoding")}，${g.body.length} 字节`);
  g = await expectSlice("有预压缩版本的包：带 Range 的回 206，不压缩", "/packages/precompressed/index.bin", { ...GZIP, Range: "bytes=0-99" }, 206, slice(0, 99));
  check("有预压缩版本的包：不压缩", h(g, "content-encoding") !== "gzip", h(g, "content-encoding"));
  check("有预压缩版本的包：Content-Range 报原始文件的总长", h(g, "content-range") === `bytes 0-99/${raw.length}`, h(g, "content-range"));
  g = await expectSlice("有预压缩版本的包：后缀区间也是原始字节", "/packages/precompressed/index.bin", { ...GZIP, Range: "bytes=-10" }, 206, slice(raw.length - 10, raw.length - 1));
  g = await get("/packages/precompressed/nothing.bin", { Range: "bytes=0-9" });
  check("挂载的包里没有的文件：404", g.status === 404, `HTTP ${g.status}`);

  // ---------------------------------------------------------------- 内部路径（带 Range 时改写用的）钻不出去
  for (const u of ["/__raw/nginx.conf", "/__raw/../../etc/passwd", "/__rawpkg/packages/../../etc/passwd", "/__rawpkg/etc/passwd"]) {
    g = await get(u);
    const harmless = g.status === 404 || /text\/html/.test(h(g, "content-type"));
    check(`内部路径 ${u}`, harmless, `${g.status} ${h(g, "content-type")}`);
  }

  // ---------------------------------------------------------------- e2e：公开样例的那些
  // bundle-sidecar 会现做一个单文件包放进开发服务器那棵树（.dev-samples/）再打开——镜像里没有这棵树
  const SKIP = new Set(["bundle-sidecar.mjs"]);
  const part = Number(process.env.TRAXIS_SHARD || 0);
  const count = Number(process.env.TRAXIS_SHARDS || 1);
  if (!Number.isSafeInteger(part) || !Number.isSafeInteger(count) || part < 0 || part >= count) {
    throw Error("Invalid browser test shard");
  }
  const suites = listSuites(webRoot, { publicOnly: true }).filter((f) => !SKIP.has(f))
    .filter((_, index) => index % count === part);
  if (!suites.length) throw Error("Empty browser test shard");
  console.log(`\n对着镜像跑 ${suites.length} 套 e2e：${suites.join(" ")}\n`);
  for (const f of suites) {
    const result = await runSuiteAgainst(webRoot, path.join(webRoot, "e2e", f), PORT);
    console.log(`${result.ok ? "ok  " : "FAIL"} ${f}${result.signal ? `（${result.signal}）` : ""}`);
    if (!result.ok) {
      console.log(`  └─ ${result.out.trim().split("\n").slice(-8).join("\n  ")}`);
      failed.push(f);
    }
  }
} finally {
  cleanup();
}

console.log(`\nTOTAL FAIL ${failed.length}${failed.length ? ": " + failed.join(", ") : ""}`);
process.exit(failed.length ? 1 : 0);
