/**
 * 单文件包的 sidecar（随包文件）：标注 / 布局 / 机器人模型是 bundle 里的条目。
 *
 * 流程：xvdata sidecar set 往样例包的副本里写三个条目 → 打开 → 三个都从条目区间读出来生效 →
 * 替换 / 移除后重开随之变化。
 *
 * 断言：
 *  - CLI：list / get；改完的包仍完整（validate）；同名的旧条目被替换；rm；包自己的条目不能当 sidecar 改；
 *  - Web：布局来自包内 layout.json、标注来自包内 annotations.json、URDF 来自包内 robot.urdf；
 *    三者的读取都是打到 .xvp 文件上的条目区间（206），没有一个按目录规律拼的地址（<包>/annotations.json）；
 *  - 移除后重开：不再有（清掉本地存储后标注为空、布局回默认）；
 *  - 没有页面错误。
 *
 * 样例：/ros-samples/misc-ros2.xvp 的副本（放进 .dev-samples/ 由开发服 / 预览服提供，用完删除）。
 */
import { chromium } from "playwright";
import {nativeBin} from "./lib/native.mjs";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BASE = process.env.APP_URL || "http://localhost:5183";
const NAME = "e2e-sidecar.xvp";
const PKG = `/${NAME}`;
const BUNDLE = `.dev-samples/${NAME}`;
const BIN = nativeBin("xvdata");
const LAYOUT_TITLE = "来自包内的布局";

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

const cli = (...args) => spawnSync(BIN, args, { encoding: "utf8", timeout: 120_000 });

const browser = await chromium.launch();
/** 每次打开都用全新的浏览器上下文：没有本地存储、没有缓存，sidecar 只能来自包里 */
const open = async (watch) => {
  const context = await browser.newContext({ viewport: { width: 1600, height: 950 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  const reqs = [];
  page.on("response", async (r) => {
    const path = new URL(r.url()).pathname;
    const hit = watch.some((p) => path === p || path.startsWith(`${p}/`) || /\/(annotations\.json|layout\.json|robot\.urdf)$/.test(path));
    if (!hit) return;
    let len = Number(r.headers()["content-length"]);
    if (!Number.isFinite(len)) {
      try {
        len = (await r.body()).length;
      } catch {
        return;
      }
    }
    reqs.push({ path, method: r.request().method(), range: r.request().headers()["range"] ?? "", status: r.status(), len });
  });
  await page.goto(`${BASE}/?pkg=${PKG}&theme=dark`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("轨道"), null, { timeout: 60_000 });
  await page.waitForTimeout(2500);
  return { context, page, errors, reqs };
};
const titles = (page) => page.evaluate(() => [...document.querySelectorAll(".mosaic-window-title")].map((n) => n.textContent ?? ""));
const sceneStats = (page) =>
  page.evaluate(() => {
    const tile = [...document.querySelectorAll(".mosaic-tile")].find((t) => t.querySelector(".mosaic-window-title")?.textContent?.includes("3D"));
    return tile?.querySelector("[data-scene-stats]")?.getAttribute("data-scene-stats") ?? "";
  });

let tmp = "";
try {
  if (!existsSync("public/ros-samples/misc-ros2.xvp")) {
    console.log("SKIP 单文件包 sidecar：样例 public/ros-samples/misc-ros2.xvp 不在");
    process.exit(0);
  }
  const built = spawnSync("cargo", ["build", "-q", "-p", "xv-cli", "--bin", "xvdata"], { encoding: "utf8", timeout: 600_000 });
  check("构建命令行工具", built.status === 0, (built.stderr ?? "").slice(-200));
  mkdirSync(".dev-samples", { recursive: true });
  copyFileSync("public/ros-samples/misc-ros2.xvp", BUNDLE);
  tmp = mkdtempSync(join(tmpdir(), "xv-sidecar-"));
  rmSync(`${BUNDLE}.journal`, { force: true });

  // ---- CLI：基线 ----
  let r = cli("sidecar", BUNDLE, "list");
  check("list：原样例包没有 sidecar", r.status === 0 && !r.stdout.includes("sidecar") && r.stdout.includes("index.bin"), r.stdout.replace(/\n/g, " | ").slice(0, 160));

  // ---- 先拿一份这个包的默认布局，改个标题当包内布局 ----
  const first = await open([PKG]);
  const defaultLayout = await first.page.evaluate((k) => localStorage.getItem(`xv-layout:${k}`), PKG);
  const defaultTitles = await titles(first.page);
  const statsBefore = await sceneStats(first.page);
  await first.context.close();
  check("基线：默认布局没有自定义标题、没有 URDF", !!defaultLayout && !defaultTitles.includes(LAYOUT_TITLE) && !statsBefore.includes("URDF"), statsBefore.slice(0, 80));
  const layout = JSON.parse(defaultLayout);
  // 改 Plot 面板的标题（3D 面板的标题留着：后面按标题找它读统计行）
  const plotWindow = Object.values(layout.inner.windows).find((w) => w.type === "plot") ?? Object.values(layout.inner.windows).at(-1);
  plotWindow.title = LAYOUT_TITLE;
  const annotations = [
    { id: "a1", timeNs: 1_000_000_000, note: "单文件包里的标注", createdAt: 1 },
    { id: "a2", timeNs: 2_000_000_000, note: "第二条", createdAt: 2 },
  ];
  writeFileSync(join(tmp, "annotations.json"), JSON.stringify(annotations));
  writeFileSync(join(tmp, "layout.json"), JSON.stringify(layout));
  writeFileSync(join(tmp, "robot.urdf"), readFileSync("e2e/fixtures-demo-robot.urdf"));

  // ---- CLI：set / list / get / validate ----
  r = cli("sidecar", BUNDLE, "set", `annotations.json=${join(tmp, "annotations.json")}`, `layout.json=${join(tmp, "layout.json")}`, `robot.urdf=${join(tmp, "robot.urdf")}`);
  check("set：一次写入三个条目", r.status === 0 && /已写入 annotations\.json/.test(r.stdout) && /已写入 robot\.urdf/.test(r.stdout), (r.stderr || r.stdout).replace(/\n/g, " | ").slice(0, 200));
  r = cli("sidecar", BUNDLE, "list");
  check("list：三个条目都在，标为 sidecar", r.status === 0 && ["annotations.json", "layout.json", "robot.urdf"].every((n) => r.stdout.includes(`${n} `) && r.stdout.includes("sidecar")) && (r.stdout.match(/sidecar\n/g) ?? []).length === 3, r.stdout.replace(/\n/g, " | ").slice(0, 260));
  r = cli("sidecar", BUNDLE, "get", "annotations.json");
  check("get：读回的内容与写入的一致", r.status === 0 && JSON.stringify(JSON.parse(r.stdout)) === JSON.stringify(annotations));
  r = cli("validate", BUNDLE);
  check("validate：改过 sidecar 的包仍然完整", r.status === 0 && /OK 包完整/.test(r.stdout), (r.stdout || r.stderr).slice(0, 120));
  r = cli("sidecar", BUNDLE, "set", `index.bin=${join(tmp, "annotations.json")}`);
  check("包自己的条目不能当 sidecar 改", r.status !== 0 && /包自己的条目/.test(r.stderr), (r.stderr ?? "").split("\n")[0]);

  // ---- Web：三个 sidecar 都从包里来 ----
  /** 三个 sidecar 条目各自的长度（list 的输出）：Web 端的请求区间应当正好是一个条目 */
  const sizes = {};
  for (const line of cli("sidecar", BUNDLE, "list").stdout.trim().split("\n")) {
    const m = /^(.+?)  (\d+) 字节  (包内|sidecar)$/.exec(line);
    if (m && ["annotations.json", "layout.json", "robot.urdf"].includes(m[1])) sizes[m[1]] = Number(m[2]);
  }
  const second = await open([PKG]);
  const tit = await titles(second.page);
  check("布局来自包内的 layout.json", tit.includes(LAYOUT_TITLE), tit.slice(0, 6).join(" | "));
  await second.page.waitForFunction((k) => localStorage.getItem(`xv-annots:${k}`) !== null, PKG, { timeout: 15_000 }).catch(() => {});
  const saved = await second.page.evaluate((k) => localStorage.getItem(`xv-annots:${k}`), PKG);
  check("标注来自包内的 annotations.json", saved !== null && JSON.stringify(JSON.parse(saved)) === JSON.stringify(annotations), String(saved).slice(0, 80));
  // 布局是异步到的：面板按包内布局重新挂载之后 3D 面板才去读 robot.urdf
  await second.page
    .waitForFunction(() => [...document.querySelectorAll(".mosaic-tile")].some((t) => t.querySelector(".mosaic-window-title")?.textContent?.includes("3D") && (t.querySelector("[data-scene-stats]")?.getAttribute("data-scene-stats") ?? "").includes("URDF")), null, { timeout: 20_000 })
    .catch(() => {});
  const stats = await sceneStats(second.page);
  check("URDF 来自包内的 robot.urdf", stats.includes("URDF"), stats.slice(0, 100));
  const sidecarReqs = second.reqs.filter((q) => q.status !== 0);
  const dirStyle = sidecarReqs.filter((q) => q.path.startsWith(`${PKG}/`));
  /** 打到包文件上的请求的区间长度（不是 bytes=a-b 形状的记成 -1） */
  const spanOf = (q) => {
    const m = /^bytes=(\d+)-(\d+)$/.exec(q.range);
    return m ? Number(m[2]) - Number(m[1]) + 1 : -1;
  };
  const off = sidecarReqs.filter((q) => q.path.endsWith("/robot.urdf") || q.path.endsWith("/annotations.json") || q.path.endsWith("/layout.json"));
  // 区间长度正好是某个 sidecar 条目的请求 = 读 sidecar 的那几个（尾部分布、索引、清单、页数据各有各的长度，不在其列）
  const bad = sidecarReqs.filter((q) => q.path !== PKG || q.status !== 206).filter((q) => Object.values(sizes).includes(spanOf(q)));
  check(
    "sidecar 都是按条目区间从包文件里读的（206），没有按目录规律拼的地址",
    dirStyle.length === 0 && off.length === 0 && bad.length === 0,
    [...dirStyle, ...off, ...bad].slice(0, 3).map((q) => `${q.path} ${q.range} ${q.status}`).join(" | "),
  );
  check("三个条目都读到了", Object.values(sizes).every((size) => sidecarReqs.some((q) => q.path === PKG && spanOf(q) === size)), JSON.stringify(sizes));
  check("打开过程无页面错误", second.errors.length === 0, second.errors.slice(0, 2).join(" | "));
  await second.context.close();

  // ---- 替换 + 移除 → 重开 ----
  const replaced = [{ id: "b1", timeNs: 3_000_000_000, note: "替换后的标注", createdAt: 3 }];
  writeFileSync(join(tmp, "annotations.json"), JSON.stringify(replaced));
  r = cli("sidecar", BUNDLE, "set", `annotations.json=${join(tmp, "annotations.json")}`);
  const r2 = cli("sidecar", BUNDLE, "rm", "layout.json");
  const list = cli("sidecar", BUNDLE, "list").stdout;
  check("替换同名条目 + 移除：目录里各只剩该剩的", r.status === 0 && r2.status === 0 && list.includes("annotations.json") && list.includes("robot.urdf") && !list.includes("layout.json"));
  r = cli("validate", BUNDLE);
  check("validate：再改之后仍然完整", r.status === 0 && /OK 包完整/.test(r.stdout));
  const third = await open([PKG]);
  const tit3 = await titles(third.page);
  await third.page.waitForFunction((k) => localStorage.getItem(`xv-annots:${k}`) !== null, PKG, { timeout: 15_000 }).catch(() => {});
  const saved3 = await third.page.evaluate((k) => localStorage.getItem(`xv-annots:${k}`), PKG);
  check("重开：标注是替换后的内容", saved3 !== null && JSON.stringify(JSON.parse(saved3)) === JSON.stringify(replaced), String(saved3).slice(0, 80));
  check("重开：布局回默认（layout.json 已移除）", !tit3.includes(LAYOUT_TITLE));
  check("重开：URDF 还在", (await sceneStats(third.page)).includes("URDF"));
  check("重开过程无页面错误", third.errors.length === 0, third.errors.slice(0, 2).join(" | "));
  await third.context.close();
} catch (e) {
  check("用例自身执行出错", false, String(e).slice(0, 240));
} finally {
  await browser.close().catch(() => {});
  rmSync(BUNDLE, { force: true });
  rmSync(`${BUNDLE}.journal`, { force: true });
  if (tmp) rmSync(tmp, { recursive: true, force: true });
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 单文件包 sidecar：${failed} 项未通过` : `OK 单文件包 sidecar 全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
