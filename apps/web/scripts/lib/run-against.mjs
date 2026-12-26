/**
 * 把 e2e 脚本对着「另一个端口上的服务」跑：脚本里写死了开发服务器的地址（localhost:5183），
 * 这里拷一份改掉地址再执行，跑完就删。
 *
 * scripts/check-csp.mjs（带内容安全策略的静态服务）与 deploy/smoke.mjs（部署镜像）共用——
 * 它们验的都是「生产构建在某个服务下能不能用」。
 *
 * 脚本里的 `from "playwright"` 改到 lib/static-playwright.mjs：静态服务对包里没有的可选 sidecar
 * 回 404，浏览器记的控制台行在那儿不算错误（见那个文件的说明）。
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { requirements, samplePresent } from "../../e2e/lib/samples.mjs";

const SKIP = /^(perf-gate|mock-.+|run-all)\.mjs$/;
const TEMP_PREFIX = ".against-";

const STATIC_PLAYWRIGHT = JSON.stringify(pathToFileURL(path.join(import.meta.dirname, "static-playwright.mjs")).href);

export function rewriteSource(source, port) {
  return source
    .replaceAll("localhost:5183", `127.0.0.1:${port}`)
    .replaceAll("5183", String(port))
    .replaceAll('from "playwright"', `from ${STATIC_PLAYWRIGHT}`);
}

/** 开发时直接拿源码模块（/src/….ts / .js，多半是 import()，连同它引的 e2e/lib/*）的脚本，
 *  对着生产构建跑不了：没有源码可供。116 套里 38 套是这种。 */
export function devOnly(webRoot, source) {
  const texts = [source];
  for (const m of source.matchAll(/from ["']\.\/lib\/([^"']+)["']/g)) {
    texts.push(fs.readFileSync(path.join(webRoot, "e2e", "lib", m[1]), "utf8"));
  }
  // 路径可能写在正则里（\/src\/loader\.ts），斜杠和点前带着反斜杠
  return texts.some((t) => /\\?\/src\\?\/[\w.\\/-]*?\.(ts|js|mts|tsx)\b/.test(t));
}

/**
 * 能对着生产构建跑的 e2e 脚本（文件名）。
 * publicOnly：只要不依赖私有样例的——公开检出与部署镜像里只有公开样例；
 * 否则磁盘上有样例的都算（本机补着供私有样例时全量都跑得到，与 e2e/run-all.mjs 的取舍一致）。
 */
export function listSuites(webRoot, { publicOnly = false } = {}) {
  return fs
    .readdirSync(path.join(webRoot, "e2e"))
    .filter((f) => f.endsWith(".mjs") && !f.startsWith(".") && !SKIP.test(f))
    .filter((f) => {
      const source = fs.readFileSync(path.join(webRoot, "e2e", f), "utf8");
      if (devOnly(webRoot, source)) return false;
      const needs = requirements(source);
      return needs.every((s) => (publicOnly ? !s.private : samplePresent(s)));
    })
    .sort();
}

/** 跑一套：{ ok, status, signal, out }。子进程要用异步的——spawnSync 会卡住同一进程里的服务。 */
export function runSuiteAgainst(webRoot, file, port, timeoutMs = 420_000, onProgress) {
  const tmp = path.join(webRoot, "e2e", `${TEMP_PREFIX}${path.basename(file)}`);
  fs.writeFileSync(tmp, rewriteSource(fs.readFileSync(file, "utf8"), port));
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [tmp], {
      cwd: webRoot,
      // 不传 APP_URL：脚本拷贝里的地址已经改到目标服务上，带着各自的查询参数
      env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "APP_URL")),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (c) => {
      out += c;
      onProgress?.(c);
    });
    child.stderr.on("data", (c) => (out += c));
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      resolve({ ok: status === 0 && !/\bFAIL\b/.test(out), status, signal, out });
    });
  }).finally(() => fs.rmSync(tmp, { force: true }));
}

/** 被打断时别把临时拷贝留在 e2e/ 里 */
export function cleanTempCopies(webRoot) {
  for (const f of fs.readdirSync(path.join(webRoot, "e2e"))) {
    if (f.startsWith(TEMP_PREFIX)) fs.rmSync(path.join(webRoot, "e2e", f), { force: true });
  }
}
