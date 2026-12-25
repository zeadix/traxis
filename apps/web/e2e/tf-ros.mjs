/**
 * A5 端到端：二进制 tf2_msgs/TFMessage（ROS1 bag / ROS2 db3 转出的包）能当 TF 变换流用，
 * 并且 /tf 与 /tf_static 两个通道合并成一张完整的树。
 *
 * 此前 TF 链路只认 JSON 通道、只绑定一个通道：ROS 包里既选不到 /tf，解出来也是「回扫窗口内无 TF 消息」。
 * 而 ROS 的 TF 分两个话题——/tf（动态）与 /tf_static（静态，通常只在录制开头发一条），
 * 只取其中一个的话树是不完整的。
 *
 * 样例 misc-ros2（入库，见 tests/ros/README.md）：
 *   /tf         一条 TFMessage：map → base_link，平移 (1, 2, 0)，不旋转
 *   /tf_static  一条 TFMessage：base_link → laser，平移 (0.5, 0, 0.1)，不旋转
 *   /path       三个点都在 map 系，包围盒中心 (1, 2, 0)
 *   /scan       LaserScan，坐标系是 laser
 * 所以：固定帧取 base_link 时 Path 的场景中心是原点，取 map 时是 (1, 2, 0)；
 * LaserScan 只有在 /tf_static 并进来之后才会从 laser 原点挪到 (0.5, 0, 0.1)。
 * （场景包围盒按变换后的点算，解析器本身的用例在 scene-bounds 里。）
 */
import { chromium } from "playwright";
import { packageAvailable } from "./lib/pkg.mjs";

const BASE = "http://localhost:5183";
const PKG = "/ros-samples/misc-ros2";

if (!(await packageAvailable(BASE, PKG))) {
  console.log("SKIP TF ROS 用例：ros-samples 不可访问（样例应随仓库分发）");
  process.exit(0);
}

const manifest = await (await fetch(`${BASE}${PKG}/manifest.json`)).json();
const tfIds = manifest.channels.filter((c) => /tf/i.test(c.topic)).map((c) => c.id);
const tfTopics = manifest.channels.filter((c) => /tf/i.test(c.topic)).map((c) => c.topic);
const idOf = (topic) => manifest.channels.find((c) => c.topic === topic)?.id;

const browser = await chromium.launch({ args: ["--no-sandbox"] });
let failed = 0;
process.on("uncaughtException", (e) => {
  console.log(`FAIL 用例执行中断：${String(e).slice(0, 200)}（此前已有 ${failed} 项未通过）`);
  process.exit(1);
});
const check = (label, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${detail ? `  ${detail}` : ""}`);
};

const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
await page.goto(`${BASE}/?pkg=${PKG}`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.querySelector("select[data-tf-channel]"), null, { timeout: 60000 });

const TILE_3D = "3D 场景";
const TILE_TF = "TF 坐标系";

/** 标题包含 title 的面板里的各类文本。 */
const panelState = (title) =>
  page.evaluate((title) => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent?.includes(title),
    );
    if (!tile) return null;
    const sel = (name) => {
      const s = tile.querySelector(`select[data-${name}]`);
      return s
        ? { value: s.value, selected: s.options[s.selectedIndex]?.textContent.trim() ?? "", options: Array.from(s.options).map((o) => o.textContent.trim()) }
        : null;
    };
    // TF 窗口的树：每一行是一个带缩进（行内 padding-left）的 div，缩进量 = 层级
    const candidates = Array.from(tile.querySelectorAll("div")).filter((el) => el.querySelector(":scope > .xv-frame-age") && el.style.paddingLeft);
    const rows = candidates
      // 最外层的容器也带着行内边距、也含这些文字：只取不再包含别的候选行的
      .filter((el) => !candidates.some((other) => other !== el && el.contains(other)))
      .map((el) => ({ pad: parseFloat(el.style.paddingLeft), text: (el.textContent ?? "").trim() }));
    return { text: tile.textContent ?? "", rows, tf: sel("tf-channel"), fixed: sel("fixed-frame"), scene: sel("scene-channel") };
  }, title);

/** 在标题为 title 的面板里操作一个下拉。value 是 option 的 value。 */
async function pick(title, name, value) {
  await page.evaluate(
    ({ title, name, value }) => {
      const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
        t.querySelector(".mosaic-window-title")?.textContent?.includes(title),
      );
      const s = tile.querySelector(`select[data-${name}]`);
      if (!Array.from(s.options).some((o) => o.value === value)) throw new Error(`下拉 data-${name} 里没有「${value}」`);
      s.value = value;
      s.dispatchEvent(new Event("change", { bubbles: true }));
    },
    { title, name, value },
  );
  await page.waitForTimeout(1500);
}
/** 按通道短名选场景通道。 */
const pickScene = (name) => pick(TILE_3D, "scene-channel", String(idOf(name)));

/** 当前场景（面板挂在 window.__xvScene 上）的包围盒中心，保留 3 位小数。 */
const sceneCenter = () =>
  page.evaluate(() => {
    const s = window.__xvScene;
    return s?.center ? s.center.map((v) => Math.round(v * 1000) / 1000) : null;
  });
const same = (a, e) => JSON.stringify(a) === JSON.stringify(e);

// ───────────────── 3D 面板：默认把全部 TF 通道合并 ─────────────────
await page.waitForTimeout(1200);
const init = await panelState(TILE_3D);
check(
  "3D 面板的 TF 变换流默认是「全部」：/tf 与 /tf_static 都在下拉里",
  // C2 去掉了下拉里的 [通道 id] 前缀：按话题短名核对
  init?.tf?.value === "all" && tfTopics.every((t) => init.tf.options.some((o) => o === `TF ${t.split("/").pop()}`)),
  init?.tf ? `选中「${init.tf.selected}」，可选：${init.tf.options.join(" | ")}` : "没有 TF 通道下拉",
);
check("两个通道合并成一张树：帧列表是 base_link、laser、map", JSON.stringify(init?.fixed?.options) === '["base_link","laser","map"]', init?.fixed?.options.join(" | "));
check("默认固定帧取车身系 base_link，没有 TF 失效提示", init?.text.includes("TF:base_link") && !init.text.includes("TF失效"), init ? (init.text.match(/TF:?\w*/)?.[0] ?? "") : "");

// ───────────────── TF 坐标系窗口 ─────────────────
await page.locator('[data-window-switch="panels"]').click();
await page.waitForTimeout(200);
await page.locator('[data-panel-tool="tf"]').click();
await page.waitForFunction(
  (title) => Array.from(document.querySelectorAll(".mosaic-tile")).some((t) => t.querySelector(".mosaic-window-title")?.textContent === title),
  TILE_TF,
  { timeout: 15000 },
);
await page.waitForTimeout(1200);
{
  const win = await panelState(TILE_TF);
  const t = win?.text ?? "";
  check("TF 坐标系窗口默认也是「全部」", win?.tf?.value === "all", win?.tf?.selected ?? "");
  // 窗口显示的是每个坐标系在固定帧（这里是 map）里的位置：laser = base_link 的平移 + 它自己的边
  const treeOk =
    /3 帧/.test(t) &&
    win.rows.length === 3 &&
    win.rows[0].text.startsWith("map (固定坐标系)") &&
    /t\(0\.0, 0\.0, 0\.0\)/.test(win.rows[0].text) &&
    win.rows[1].text.startsWith("└ base_link") &&
    /t\(1\.0, 2\.0, 0\.0\)/.test(win.rows[1].text) &&
    win.rows[2].text.startsWith("└ laser静态") &&
    /t\(1\.5, 2\.0, 0\.1\)/.test(win.rows[2].text) &&
    // 层级：map 在最外层，base_link 深一层，laser 再深一层
    win.rows[1].pad - win.rows[0].pad === 14 &&
    win.rows[2].pad - win.rows[1].pad === 14;
  check("树形显示 map → base_link → laser（laser 缩进比 base_link 深一层），位置是它们在 map 系里的坐标", treeOk, JSON.stringify(win.rows));
  check("窗口里没有报错", !/无 TF|失败|无效/.test(t), t.match(/.*(无 TF|失败|无效).*/)?.[0] ?? "");
}

// ───────────────── 后端快照：合并与固定帧换算（不经界面） ─────────────────
const snap = await page.evaluate(() => {
  // Inspect the same WASM instance as the UI, including on the production
  // bundle where the Vite /src module URLs do not exist.
  const pkg = window.__xvPkg;
  const ids = JSON.parse(pkg.channels_json()).filter((c) => /tf/i.test(c.topic)).map((c) => c.id);
  const t = pkg.end_time_ns();
  const one = (channelIds, fixed) => {
    const s = JSON.parse(pkg.tf_snapshot_multi(Uint16Array.from(channelIds), t, fixed, 4));
    const position = (f) => (s.frames[f] ? s.frames[f].mat4.slice(12, 15) : null);
    return { fixed: s.fixed, parents: Object.fromEntries(Object.entries(s.frames).map(([k, v]) => [k, v.parent])), base_link: position("base_link"), laser: position("laser"), map: position("map") };
  };
  return { ids, inMap: one(ids, "map"), inBaseLink: one(ids, "base_link"), auto: one(ids, ""), tfOnly: one(ids.slice(0, 1), "map") };
});
check(
  "以 map 为固定帧：base_link 平移 (1,2,0)，laser 叠在其上是 (1.5,2,0.1)",
  snap.inMap.fixed === "map" && same(snap.inMap.base_link, [1, 2, 0]) && same(snap.inMap.laser, [1.5, 2, 0.1]) && snap.inMap.parents.laser === "base_link",
  JSON.stringify(snap.inMap),
);
check(
  "以 base_link 为固定帧：map 是它的逆 (−1,−2,0)，laser 是 (0.5,0,0.1)",
  snap.inBaseLink.fixed === "base_link" && same(snap.inBaseLink.map, [-1, -2, 0]) && same(snap.inBaseLink.laser, [0.5, 0, 0.1]),
  JSON.stringify(snap.inBaseLink),
);
check("不指定固定帧 → 自动取根 map", snap.auto.fixed === "map", JSON.stringify(snap.auto));
check("只取 /tf 一个通道时没有 laser——静态那一半来自 /tf_static", snap.tfOnly.laser === null, JSON.stringify(snap.tfOnly));

// ───────────────── 3D 里的坐标：实体按合并后的 TF 落位 ─────────────────
await pickScene("/scan");
const withAll = await sceneCenter();
await pick(TILE_3D, "tf-channel", String(idOf("/tf")));
const tfOnly = await sceneCenter();
check(
  "LaserScan（在 laser 系）：并入 /tf_static 后整体挪到 (0.5,0,0.1)；只留 /tf 时停在 laser 原点",
  withAll && tfOnly && same(withAll.map((v, i) => Math.round((v - tfOnly[i]) * 1000) / 1000), [0.5, 0, 0.1]),
  `全部 ${JSON.stringify(withAll)}，只留 /tf ${JSON.stringify(tfOnly)}`,
);
await pick(TILE_3D, "tf-channel", "all");
check("切回「全部」：位置恢复", same(await sceneCenter(), withAll), JSON.stringify(await sceneCenter()));

await pickScene("/path");
check("固定帧 base_link：Path（在 map 系，中心 (1,2,0)）画到了车身原点", same(await sceneCenter(), [0, 0, 0]), `场景中心 ${JSON.stringify(await sceneCenter())}`);
await pick(TILE_3D, "fixed-frame", "map");
check("固定帧换成 map：Path 回到 (1,2,0)", same(await sceneCenter(), [1, 2, 0]), `场景中心 ${JSON.stringify(await sceneCenter())}`);
await pick(TILE_3D, "fixed-frame", "base_link");
check("再换回 base_link：又是原点", same(await sceneCenter(), [0, 0, 0]), `场景中心 ${JSON.stringify(await sceneCenter())}`);

check("无页面错误", errors.length === 0, errors.slice(0, 2).join("；"));

await browser.close();
console.log(failed ? `FAIL TF 的 ROS 支持：${failed} 项未通过` : "OK 3D 面板与 TF 窗口支持二进制 tf2_msgs/TFMessage，/tf 与 /tf_static 合并成一张树（自动绑定、固定帧换算、实体按 TF 落位）");
process.exit(failed ? 1 : 0);
