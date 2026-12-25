/**
 * A2 端到端：Plot 能画标准 ROS 消息（ROS1 bag / ROS2 db3 转出的包）的数值字段。
 *
 * 此前 Plot 只认 JSON 通道：ROS 通道在路径下拉里没有可选项，取序列也只按 JSON 解析。
 * 这里验证整条链路——转换期预计算的路径出现在建议列表 → 选路径添加曲线 →
 * 曲线的条数与值域 → 过滤表达式 → 画布上确实有曲线——并与原素材的数值规律比对
 * （生成脚本：Int32 的 data = i，PoseStamped 的 position.x = i、y = 2·i，i = 0..99）。
 *
 * 样例 apps/web/public/ros-samples/（入库）由 tests/ros/fixtures 经 xvdata convert 生成，
 * 再生成命令见 tests/ros/README.md。
 */
import { chromium } from "playwright";
import { packageAvailable } from "./lib/pkg.mjs";

const BASE = process.env.XV_BASE ?? "http://localhost:5183";
const PKG_ROS1 = "/ros-samples/simple-ros1";
const PKG_ROS2 = "/ros-samples/simple-ros2";

if (!(await packageAvailable(BASE, PKG_ROS1)) || !(await packageAvailable(BASE, PKG_ROS2))) {
  console.log("SKIP Plot ROS 用例：ros-samples 不可访问（样例应随仓库分发）");
  process.exit(0);
}

const browser = await chromium.launch({ args: ["--no-sandbox"] });
let failed = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${detail ? `  ${detail}` : ""}`);
};

/** 打开一个包，返回页面与错误收集。 */
async function open(pkg) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  // The dev server serves modules separately. Keep late WASM and loader requests.
  await page.addInitScript(() => performance.setResourceTimingBufferSize(2048));
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  await page.goto(`${BASE}/?pkg=${pkg}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelector('canvas[data-plot="1"]'), null, { timeout: 60000 });
  await page.waitForTimeout(1200);
  return { page, errors };
}

/** Plot 面板的根容器（默认布局里只有一个 Plot）。 */
const ROOT = ".xv-plot";

/** Plot 面板里可选的通道名。 */
const channelOptions = (page) => page.evaluate((root) => Array.from(document.querySelector(root).querySelectorAll("select")[0].options).map((o) => o.textContent.trim()), ROOT);

/** 选中通道后，路径建议列表里的选项。 */
async function pathSuggestions(page, topic) {
  return page.evaluate(
    ({ root, topic }) => {
      const sel = document.querySelector(root).querySelectorAll("select")[0];
      const opt = Array.from(sel.options).find((o) => o.textContent.includes(topic));
      if (!opt) return null;
      sel.value = opt.value;
      sel.dispatchEvent(new Event("change", { bubbles: true }));
      return opt.value;
    },
    { root: ROOT, topic },
  ).then(() =>
    page.evaluate((root) => {
      const dl = document.querySelector(root).querySelector("input.xv-plot-field--path").list;
      return dl ? Array.from(dl.options).map((o) => o.value) : [];
    }, ROOT),
  );
}

/** 图例里带统计的行数。 */
const legendRows = (page) => page.locator(ROOT+" [data-plot-count]").count();

/** 填路径（与过滤）并添加曲线，返回新图例行的统计：条数 / 最小 / 最大 / 新增行数。 */
async function addSeries(page, topic, path, filter = "") {
  const before = await legendRows(page);
  await page.evaluate(
    ({ root, topic }) => {
      const sel = document.querySelector(root).querySelectorAll("select")[0];
      sel.value = Array.from(sel.options).find((o) => o.textContent.includes(topic)).value;
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    },
    { root: ROOT, topic },
  );
  await page.evaluate(
    ({ root, path, filter }) => {
      const set = (el, value) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      };
      const inputs = Array.from(document.querySelector(root).querySelectorAll("input"));
      set(inputs.find((i) => i.list), path);
      set(inputs.find((i) => i.placeholder?.startsWith("过滤")), filter);
    },
    { root: ROOT, path, filter },
  );
  await page.evaluate((root) => {
    Array.from(document.querySelector(root).querySelectorAll("button")).find((b) => b.textContent?.includes("添加曲线")).click();
  }, ROOT);
  await page.waitForTimeout(900);
  const stat = await page.evaluate((root) => {
    // In a split workspace the compact legend shows these exact stats in its tooltip.
    const stats = document.querySelector(root).querySelectorAll("[data-plot-count]");
    const text = stats[stats.length - 1]?.title ?? "";
    const match = text.match(/ · n=(\d+) · (-?[\d.]+) … (-?[\d.]+)$/);
    return { rows: stats.length, text, count: Number(match?.[1]), min: Number(match?.[2]), max: Number(match?.[3]) };
  }, ROOT);
  // 行数增量在 Node 侧算（页面回调里访问不到外面的变量）
  return { ...stat, added: stat.rows - before };
}

/** 画布上有某种颜色的像素分布在多少个不同的列上。
 *  只数「列数」而不是像素数：播放头竖线也是强调色，但只占一两列，不会冒充曲线。 */
const columnsWith = (page, test) =>
  page.evaluate((src) => {
    const plot = document.querySelector('canvas[data-plot="1"]');
    const { width, height } = plot;
    const d = plot.getContext("2d").getImageData(0, 0, width, height).data;
    const is = (0, eval)(`(${src})`);
    const cols = new Set();
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (is(d[(y * width + x) * 4], d[(y * width + x) * 4 + 1], d[(y * width + x) * 4 + 2])) cols.add(x);
    return cols.size;
  }, test.toString());
// U1 后序列色按皮肤×主题分表（--xv-series-N），不再与强调色/状态色绑定：
// 匹配器是序列化进页面执行的，必须自包含——在页面里读令牌值再比对（容差吸收抗锯齿混色）
const seriesMatcherSrc = (idx) => `(function () {
  const hex = getComputedStyle(document.documentElement).getPropertyValue("--xv-series-${idx}").trim();
  const n = parseInt(hex.slice(1), 16);
  const t = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return (r, g, b) => Math.abs(r - t[0]) + Math.abs(g - t[1]) + Math.abs(b - t[2]) < 150;
})()`;
const ACCENT_BLUE = seriesMatcherSrc(1); // 第一条曲线：--xv-series-1
const ORANGE = seriesMatcherSrc(2); // 第二条曲线：--xv-series-2
const OK_GREEN = seriesMatcherSrc(3); // 第三条曲线：--xv-series-3

// ───────────────── ROS1（bag）：三个通道，其中 PoseStamped 有嵌套数值字段 ─────────────────
{
  const { page, errors } = await open(PKG_ROS1);
  const options = await channelOptions(page);
  check("ROS1 通道都在 Plot 的可选列表里", ["/test/int", "/test/str", "/test/pose"].every((t) => options.some((o) => o.includes(t))), options.join(" | "));

  const suggestions = await pathSuggestions(page, "/test/pose");
  check(
    "PoseStamped 的嵌套数值字段出现在路径建议里（转换期预计算）",
    ["pose.position.x", "pose.position.y", "pose.orientation.w", "header.seq"].every((p) => suggestions?.includes(p)),
    JSON.stringify(suggestions),
  );
  const none = await pathSuggestions(page, "/test/str");
  check("String 通道没有数值字段，路径建议为空", none !== null && none.length === 0, JSON.stringify(none));

  const y = await addSeries(page, "/test/pose", "pose.position.y");
  check("pose.position.y：100 个点，0 → 198（原素材 y = 2·i）", y.count === 100 && y.min === 0 && y.max === 198, y.text);
  check("新增的 pose.position.y 曲线占了一行图例", y.added === 1, `新增 ${y.added} 行`);
  const x = await addSeries(page, "/test/pose", "pose.position.x");
  check("pose.position.x：100 个点，0 → 99（原素材 x = i）", x.added === 1 && x.count === 100 && x.min === 0 && x.max === 99, x.text);
  const data = await addSeries(page, "/test/int", "data");
  check("Int32 的 data：100 个点，0 → 99（原素材 data = i）", data.added === 1 && data.count === 100 && data.min === 0 && data.max === 99, data.text);
  const filtered = await addSeries(page, "/test/int", "data", "data > 95");
  check("过滤表达式对 ROS 消息的解码结果生效：data > 95 → 4 个点", filtered.added === 1 && filtered.count === 4 && filtered.min === 96 && filtered.max === 99, filtered.text);

  const orange = await columnsWith(page, ORANGE);
  check("新增的 ROS 曲线确实画在画布上（第二条曲线的颜色铺满横向）", orange > 200, `橙色覆盖 ${orange} 列`);
  check("ROS1 包：无页面错误", errors.length === 0, errors.slice(0, 2).join("；"));
  await page.close();
}

// ───────────────── ROS2（db3，CDR）：同一线格式的另一种封装 ─────────────────
{
  const { page, errors } = await open(PKG_ROS2);
  const suggestions = await pathSuggestions(page, "/test/int");
  check("ROS2 通道的数值字段出现在路径建议里", suggestions?.includes("data"), JSON.stringify(suggestions));
  const data = await addSeries(page, "/test/int", "data");
  check("ROS2 Int32 的 data：100 个点，0 → 99", data.count === 100 && data.min === 0 && data.max === 99, data.text);
  // 没有数值字段的通道仍然能画消息大小
  const size = await addSeries(page, "/test/str", "__size");
  check("ROS2 String 通道按消息大小可画：100 个点", size.added === 1 && size.count === 100, size.text);
  // 自动播种的那条就是 /test/int 的 data（见 plotSeed.ts），与这里手动加的第二条重合：
  // 第二条画在上面，第一条的顔色只剩抗锯齿的边。所以看第二、第三条
  const orange = await columnsWith(page, ORANGE);
  const green = await columnsWith(page, OK_GREEN);
  check(
    "调色板里用 CSS 变量的曲线颜色解析正确（第二条序列色、第三条成功色都画得出来）",
    orange > 200 && green > 200,
    `序列色 ${orange} 列，成功色 ${green} 列`,
  );

  // 直接核对取出的数值（不经界面）
  const values = await page.evaluate(async (pkg) => {
    const loaded = performance.getEntriesByType("resource").map((e) => e.name);
    // 用应用实际加载的模块实例，避免再初始化一份 wasm
    const imp = (0, eval)("u => import(u)");
    const { XvpPackage } = await imp(loaded.find((u) => /\/src\/wasm-pkg\/xv_wasm\.js/.test(u)));
    const { openXvpDirPackage } = await imp(loaded.find((u) => /\/src\/loader\.ts/.test(u)));
    const lp = await openXvpDirPackage(pkg, XvpPackage);
    for (const p of lp.packPaths) lp.pkg.add_pack(p, new Uint8Array(await (await fetch(`${pkg}/${p}`)).arrayBuffer()));
    const ch = JSON.parse(lp.pkg.channels_json()).find((c) => c.topic === "/test/int");
    const s = JSON.parse(lp.pkg.numeric_series(ch.id, lp.info.startNs - 1e6, lp.info.endNs + 1e9, "data", ""));
    return { first: s.values.slice(0, 3), last: s.values.slice(-3), count: s.count };
  }, PKG_ROS2);
  check("取出的数值逐点等于原素材（0,1,2 … 97,98,99）", values.count === 100 && values.first.join() === "0,1,2" && values.last.join() === "97,98,99", JSON.stringify(values));
  check("ROS2 包：无页面错误", errors.length === 0, errors.slice(0, 2).join("；"));
  await page.close();
}

await browser.close();
console.log(failed ? `FAIL Plot 的 ROS 支持：${failed} 项未通过` : "OK Plot 支持标准 ROS 消息的数值字段（ROS1 bag / ROS2 db3：路径建议、取值、过滤、绘制）");
process.exit(failed ? 1 : 0);
