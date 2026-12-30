import { cpSync, existsSync, readFileSync, readdirSync, statSync, createReadStream } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Connect, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { version } from "./package.json";

const MIME: Record<string, string> = {
  ".json": "application/json",
  ".bin": "application/octet-stream",
  ".xvp": "application/octet-stream",
};

/** 单个目录的静态服务（GET / HEAD / 单区间 Range），语义与 xvdata serve 一致。 */
function serveDir(dir: string): Connect.NextHandleFunction {
  return (req, res, next) => {
    const rel = decodeURIComponent((req.url ?? "/").split("?")[0]);
    const file = path.join(dir, rel);
    let size: number;
    try {
      if (!file.startsWith(dir + path.sep) || !statSync(file).isFile()) return next();
      size = statSync(file).size;
    } catch {
      return next();
    }
    const send = (status: number, start: number, end: number, contentRange?: string) => {
      res.statusCode = status;
      res.setHeader("Content-Type", MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream");
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Content-Length", String(Math.max(0, end - start + 1)));
      if (contentRange) res.setHeader("Content-Range", contentRange);
      if (req.method === "HEAD" || end < start) {
        res.end();
        return;
      }
      createReadStream(file, { start, end }).on("error", next).pipe(res);
    };
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
    if (!range || (range[1] === "" && range[2] === "")) {
      send(200, 0, size - 1);
      return;
    }
    const start = range[1] === "" ? Math.max(0, size - Number(range[2])) : Number(range[1]);
    const end = range[1] === "" || range[2] === "" ? size - 1 : Math.min(Number(range[2]), size - 1);
    // bytes=-0 没有字节；起点越界 / 区间为空 → 416，Content-Range 报总长
    if ((range[1] === "" && Number(range[2]) === 0) || start >= size || start > end) {
      send(416, 0, 0, `bytes */${size}`);
      return;
    }
    send(206, start, end, `bytes ${start}-${end}/${size}`);
  };
}

/**
 * 开发用样例：`.dev-samples/` 下的东西按 `/<名字>` 提供（开发服与预览服都有），不进构建产物。
 * 目录包 `<名字>/…` 和单文件包 `<名字>.xvp` 都行。放在 public/ 里的话构建会把整个目录复制进
 * dist——1 小时的长录制样例靠硬链接只占 40MB，复制出来是 3.5GB。
 * 挂载点按请求解析：样例可以在服务器起来之后再放进目录。
 */
function devSamples(): Plugin {
  const root = path.resolve(fileURLToPath(new URL("./.dev-samples", import.meta.url)));
  const robots = path.join(root, "robot-review");
  const install = (server: { middlewares: Connect.Server }) => {
    server.middlewares.use((req, res, next) => {
      // Only the two generated review projects supersede the pinned fixtures.
      // Never merge a missing part of one generation with the other one.
      const review = /^\/samples\/(arm|amr)\/(?:\.build-complete|manifest\.json|index\.bin|robot\.urdf|tracks\/track-\d+-pack-\d+\.bin)(?:\?|$)/.exec(req.url ?? "");
      if (review && existsSync(path.join(robots,"samples",review[1],".build-complete"))) {
        res.setHeader("Cache-Control","no-store");
        return serveDir(robots)(req,res,error=>{
          if(error)return next(error);
          res.statusCode=404;
          res.end();
        });
      }
      const seg = /^\/([^/]+)(\/.*)?$/.exec(req.url ?? "");
      if (!seg || seg[1] === "." || seg[1] === "..") return next();
      const target = path.resolve(root, seg[1]);
      if (!target.startsWith(root + path.sep) || !existsSync(target)) return next();
      let isFile = false;
      try {
        isFile = statSync(target).isFile();
      } catch {
        return next();
      }
      // 单文件包：只有 /<名字> 本身（不带后续路径）才是它
      if (isFile) {
        if (seg[2] !== undefined && seg[2] !== "/") return next();
        req.url = `/${path.basename(target)}`;
        return serveDir(path.dirname(target))(req, res, next);
      }
      req.url = seg[2] ?? "/";
      serveDir(target)(req, res, next);
    });
  };
  return { name: "xv-dev-samples", configureServer: install, configurePreviewServer: install };
}

/**
 * 进构建产物的 public 文件，白名单：只有入库的公开样例（ros-samples、samples/drive 都是合成的）。
 * 真实录制不要放在 public/ 里——开发服务器与 e2e 用的私有样例放 `.dev-samples/`（devSamples 插件
 * 照样按 /<名字> 提供，永远不会进构建产物）。public/ 下的东西开发服务器全提供，但构建只走这份白名单：
 * 2026-12-06 实测过一次，整目录复制让 355MB 的真实录制进了 dist。`check-dist.mjs` 在构建后再查一遍。
 */
const PUBLIC_IN_BUILD = process.env.TRAXIS_DISTRIBUTION === "1" ? ["ext-sandbox", "registry", "preview-card.png"] : ["ros-samples", "samples", "ext-sandbox", "registry", "convert-fixture.mcap", "preview-card.png"];

/**
 * /ext-sandbox/ 的文档要能进跨源隔离（COEP require-corp）页面的 iframe：被嵌文档自己必须带 COEP
 * （require-corp 或 credentialless），并带 CORP: cross-origin 让不透明源的 iframe 能嵌进来
 * （2026-12-08 实测：只带 CORP 或 COEP 关成 unsafe-none 都会被 ERR_BLOCKED_BY_RESPONSE 拒掉）。
 * 沙箱文档自己的资源（runtime.js、blob 入口）都是同源或 blob，require-corp 不拦。
 * 整个中间件自己应答——vite 的 server.headers 会把 COEP 盖回来。nginx 那边有对应的 location。
 */
function extSandboxHeaders(): Plugin {
  const root = path.resolve(fileURLToPath(new URL("./public/ext-sandbox", import.meta.url)));
  const types: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8" };
  const install = (server: { middlewares: Connect.Server }) => {
    server.middlewares.use((req, res, next) => {
      if (!req.url?.startsWith("/ext-sandbox/")) return next();
      const rel = req.url.slice("/ext-sandbox/".length).split("?")[0] || "index.html";
      const file = path.resolve(root, rel);
      if (!file.startsWith(root + path.sep) || !existsSync(file) || !statSync(file).isFile()) {
        res.statusCode = 404;
        res.end();
        return;
      }
      res.setHeader("Content-Type", types[path.extname(file)] ?? "application/octet-stream");
      res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      res.end(readFileSync(file));
    });
  };
  return { name: "xv-ext-sandbox-headers", configureServer: install, configurePreviewServer: install };
}

function publicAllowlist(): Plugin {
  let publicDir = "";
  let outDir = "";
  return {
    name: "xv-public-allowlist",
    apply: "build",
    configResolved(config) {
      publicDir = config.publicDir;
      outDir = path.resolve(config.root, config.build.outDir);
    },
    // Vite 自己的整目录复制关掉了（build.copyPublicDir: false），构建结束后按白名单拷
    closeBundle() {
      for (const name of PUBLIC_IN_BUILD) {
        const from = path.join(publicDir, name);
        if (!existsSync(from)) continue;
        cpSync(from, path.join(outDir, name), { recursive: true });
      }
    },
  };
}

// The deployed viewer can change independently of the native release channel.
function viewerVersion(): Plugin {
  const source = JSON.stringify({ version });
  return {
    name: "traxis-viewer-version",
    configureServer(server) {
      server.middlewares.use(server.config.base + "version.json", (_req, res) => {
        res.setHeader("Content-Type", "application/json");
        res.end(source);
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "version.json", source });
    },
  };
}

export default defineConfig({
  plugins: [react(), viewerVersion(), devSamples(), extSandboxHeaders(), publicAllowlist()],
  // D2 帧解码 worker 是 module worker（import 其他模块 → 构建期 code-splitting），
  // 默认 iife 格式不支持分包——用 ES 格式（与 new Worker(..., { type: "module" }) 一致）
  worker: {
    format: "es",
  },
  build: {
    copyPublicDir: false,
  },
  server: {
    // 跨域隔离（SharedArrayBuffer/多线程 WASM 需要）
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  },
});
