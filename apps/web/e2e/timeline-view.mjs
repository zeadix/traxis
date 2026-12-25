/**
 * W6 时间轴视图保存、步进按帧对齐 e2e（公开样例 /samples/drive：30s、15fps 等帧率）。
 *
 *   1. 放大时间轴 → 刷新：可见范围原样回来；「显示整段」→ 刷新：还是整段；
 *   2. 循环区间：数值输入框填起止 → 时间轴上的区间跟着变；刷新后区间还在；清除后刷新不再出现；
 *      填反了对调、非法值退回；
 *   3. ← / → 每次落在帧表的下一个 / 上一个帧时间戳上（从同一位置连按十次，十次各不相同、都在帧表里）；
 *      对照：按帧间隔中位数等步长走（W6 之前的做法）会落空或落在同一帧上——公开样例是等帧率的
 *      （15fps），等步长在它上面也走不偏，所以对照用一张抖动的帧表在页面里直接算；
 *   4. 换包：另一个包不被上一个包保存的视图带跑，换回来还在。
 */
import { chromium } from "playwright";

const APP = "http://localhost:5183";
/** 第 4 节换包用的另一个包（入库的 ROS 小样例） */
const OTHER = "/ros-samples/markers-ros2";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const f = (n, d = 3) => Number(n).toFixed(d);

const open = async (pkg) => {
  await page.goto(`${APP}/?pkg=${encodeURIComponent(pkg)}&theme=dark`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelector("canvas.xv-timeline")?.dataset.viewB, null, { timeout: 120_000 });
  await page.waitForTimeout(1200);
};
const data = () =>
  page.evaluate(() => {
    const d = document.querySelector("canvas.xv-timeline").dataset;
    const num = (v) => (v === "" || v === undefined ? null : Number(v));
    return { a: num(d.viewA), b: num(d.viewB), zoomed: d.zoomed === "true", ra: num(d.regionA), rb: num(d.regionB) };
  });
const savedFor = (pkg) =>
  page.evaluate((p) => {
    const l = JSON.parse(localStorage.getItem(`xv-layout:${p}`) ?? "null");
    return { view: l?.timeline?.view ?? null, loop: l?.timeline?.loop ?? null };
  }, pkg);
const time = () => page.evaluate(() => parseFloat(document.querySelector(".xv-player__time")?.textContent ?? "NaN"));
const canvasBox = () =>
  page.evaluate(() => {
    const r = document.querySelector("canvas.xv-timeline").getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  });
/** 第一条视频轨的帧时间表：页面里按绝对纳秒（与应用里的 frameTimes 同口径），返回相对秒给断言用 */
const loadFrames = () =>
  page.evaluate(async () => {
    const { loadXvModule } = await import("/src/wasm.ts");
    const { openXvpDirPackage } = await import("/src/loader.ts");
    const mod = await loadXvModule();
    const lp = await openXvpDirPackage("/samples/drive", mod.XvpPackage);
    const t0 = lp.info.startNs;
    const t = lp.info.videoTracks[0];
    const first = lp.pkg.frame_first(t.id);
    const n = lp.pkg.frame_count(t.id);
    window.__xvPtsNs = Array.from({ length: n }, (_, i) => lp.pkg.frame_pts(first + i));
    window.__xvStartNs = t0;
    window.__xvEndNs = lp.info.endNs;
    return { n, total: (lp.info.endNs - t0) / 1e9, first: (window.__xvPtsNs[0] - t0) / 1e9, startNs: t0 };
  });
/** 与应用同一份 stepFrames：从相对秒 t 出发的期望落点（相对秒，3 位小数以内） */
const expectedStep = (t, dir, count) =>
  page.evaluate(async ([t, dir, count]) => {
    const { stepFrames } = await import("/src/timeline/step.ts");
    const out = stepFrames(window.__xvPtsNs, window.__xvStartNs + t * 1e9, dir, count, window.__xvStartNs, window.__xvEndNs);
    return (out - window.__xvStartNs) / 1e9;
  }, [t, dir, count]);
const isFrame = (t) => page.evaluate((t) => window.__xvPtsNs.some((p) => Math.abs(p - window.__xvStartNs - t * 1e9) < 6e6), t);

try {
  // ---- 1. 可见范围随布局保存 ----
  await open("/samples/drive");
  const frames = await loadFrames();
  const startNs = frames.startNs;
  const relView = (view) => (view ? view.map((ns) => (ns - startNs) / 1e9) : null);
  let box = await canvasBox();
  await page.mouse.move(box.x + box.w * 0.5, box.y + box.h * 0.3);
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -300);
  await page.waitForTimeout(900); // 攒 400ms 才写
  const zoomed = await data();
  let store = await savedFor("/samples/drive");
  check("放大后可见范围写进了布局（绝对纳秒）", zoomed.zoomed && !!store.view && near(relView(store.view)[0], zoomed.a, 0.002) && near(relView(store.view)[1], zoomed.b, 0.002), `${f(zoomed.a, 2)} – ${f(zoomed.b, 2)}s`);
  await open("/samples/drive");
  const afterReload = await data();
  check("刷新后可见范围原样回来", afterReload.zoomed && near(afterReload.a, zoomed.a, 0.01) && near(afterReload.b, zoomed.b, 0.01), `${f(afterReload.a, 2)} – ${f(afterReload.b, 2)}s`);
  await page.getByRole("button", { name: "时间轴显示整段" }).first().click().catch(async () => {
    await page.locator('button[title^="时间轴显示整段"]').first().click();
  });
  await page.waitForTimeout(900);
  store = await savedFor("/samples/drive");
  check("回整段后布局里不再存可见范围", store.view === null && !(await data()).zoomed);
  await open("/samples/drive");
  check("刷新后还是整段", !(await data()).zoomed);

  // ---- 2. 循环区间：数值输入 ----
  box = await canvasBox();
  const TRACK = 22 / box.h;
  await page.keyboard.down("Alt");
  await page.mouse.move(box.x + box.w * 0.2, box.y + box.h * TRACK);
  await page.mouse.down();
  await page.mouse.move(box.x + box.w * 0.3, box.y + box.h * TRACK, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await page.waitForTimeout(700);
  const a0 = page.locator('[data-xv-region-end="a"]');
  const b0 = page.locator('[data-xv-region-end="b"]');
  check("框选后出现起止两个数值输入", (await a0.count()) === 1 && (await b0.count()) === 1);
  await a0.fill("1.5");
  await a0.press("Enter");
  await page.waitForTimeout(250);
  await b0.fill("2.25");
  await b0.press("Enter");
  await page.waitForTimeout(700);
  let d = await data();
  check(
    "填数：时间轴上的区间跟着变",
    near(d.ra, 1.5, 0.002) && near(d.rb, 2.25, 0.002),
    `${f(d.ra, 3)} – ${f(d.rb, 3)}s`,
  );
  const loopTitle = await page.evaluate(() => document.querySelector('button[aria-label="循环播放"]')?.getAttribute("title"));
  check("循环按钮的说明写着区间长度", loopTitle?.includes("区间 0.75s"), loopTitle);
  store = await savedFor("/samples/drive");
  const relLoop = relView;
  check(
    "循环区间写进了布局（绝对纳秒）",
    !!store.loop && near(relLoop(store.loop)[0], 1.5, 0.002) && near(relLoop(store.loop)[1], 2.25, 0.002),
    JSON.stringify(relLoop(store.loop)),
  );
  await open("/samples/drive");
  const inputs = await page.evaluate(() => [...document.querySelectorAll("[data-xv-region-end]")].map((e) => [e.dataset.xvRegionEnd, e.value]));
  d = await data();
  check("刷新后循环区间还在，输入框显示保存的起止", near(d.ra, 1.5, 0.002) && near(d.rb, 2.25, 0.002) && inputs.some(([k, v]) => k === "a" && v === "1.500") && inputs.some(([k, v]) => k === "b" && v === "2.250"), JSON.stringify(inputs));
  // 填反了对调
  const a1 = page.locator('[data-xv-region-end="a"]');
  const b1 = page.locator('[data-xv-region-end="b"]');
  await a1.fill("3");
  await a1.press("Enter");
  await page.waitForTimeout(250);
  d = await data();
  check("起点填到终点之后：对调", near(d.ra, 2.25, 0.002) && near(d.rb, 3, 0.002), `${f(d.ra, 3)} – ${f(d.rb, 3)}s`);
  // 非法值：数字输入框里打不进字母，浏览器会把非法内容清成空串——空串 / 非法值都退回当前值
  await b1.evaluate((el) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, "");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await b1.press("Enter");
  await page.waitForTimeout(250);
  d = await data();
  check("清空后回车：保持当前值", near(d.ra, 2.25, 0.002) && near(d.rb, 3, 0.002), `${f(d.ra, 3)} – ${f(d.rb, 3)}s`);
  await page.locator(".xv-tl-region button[aria-label]").click();
  await page.waitForTimeout(700);
  store = await savedFor("/samples/drive");
  check("清除后布局里不再存区间", store.loop === null && (await page.locator("[data-xv-region-end]").count()) === 0);
  await open("/samples/drive");
  check("刷新后区间不再出现", (await page.locator("[data-xv-region-end]").count()) === 0);

  // ---- 3. 步进按帧对齐 ----
  await loadFrames(); // 上面刷新过页面：帧表重新挂到 window 上
  await page.keyboard.press("Home");
  await page.waitForTimeout(200);
  await page.evaluate(() => document.activeElement?.blur());
  const seen = [];
  let cur = await time();
  const startT = cur;
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(110);
    cur = await time();
    seen.push(cur);
  }
  const allOnFrames = (await Promise.all(seen.map(isFrame))).every(Boolean);
  check("连按十次 →：每次都落在帧表的帧时间戳上", allOnFrames, seen.map((x) => f(x, 2)).join(" "));
  check("十次各不相同（没有在同一帧上停两次）", new Set(seen.map((x) => f(x, 3))).size === 10);
  let expected = startT;
  const want = [];
  for (let i = 0; i < 10; i++) {
    expected = await expectedStep(expected, 1, 1);
    want.push(expected);
  }
  check("每一步都是帧表里的下一帧", seen.every((x, i) => near(x, want[i], 0.006)), want.map((x) => f(x, 2)).join(" "));
  // 对照：按帧间隔中位数等步长走（W6 之前的做法）。帧表取 100ms 与 250ms 交替的（中位间隔 100ms）：
  // 等步长走过一个长间隔时会停在同一帧上、落不到帧时间戳上；stepFrames 每一步都落在帧表里
  const fixed = await page.evaluate(async () => {
    const { stepFrames } = await import("/src/timeline/step.ts");
    const pts = [1_700_000_000_000_000_000];
    for (let i = 0; pts.length < 61; i++) pts.push(pts[pts.length - 1] + (i % 4 === 3 ? 250 : 100) * 1e6);
    const gaps = pts.slice(1, 61).map((p, i) => p - pts[i]).filter((g) => g > 0).sort((x, y) => x - y);
    const step = gaps[gaps.length >> 1];
    const frameAt = (t) => pts.findLast((p) => p <= t);
    const out = [];
    let t = pts[0];
    for (let i = 0; i < 10; i++) {
      t += step;
      out.push({ t, onFrame: pts.some((p) => Math.abs(p - t) < 2e5), frame: frameAt(t) });
    }
    // 同一张帧表上按帧步进：每一步都在帧表里、各不相同
    let s = pts[0];
    const stepped = [];
    for (let i = 0; i < 10; i++) {
      s = stepFrames(pts, s, 1, 1, pts[0], pts[pts.length - 1]);
      stepped.push(s);
    }
    return {
      step,
      out,
      steppedOk: stepped.every((x) => pts.includes(x)) && new Set(stepped).size === 10,
    };
  });
  const shown = fixed.out.map((o) => o.frame);
  const oldBad = fixed.out.some((o) => !o.onFrame) && new Set(shown.slice(0, 9)).size < 9;
  check("对照：等步长走这十步，有的落不到帧上、或两次停在同一帧", oldBad, `中位间隔 ${f(fixed.step / 1e6, 0)}ms：${fixed.out.map((o) => (o.onFrame ? "●" : "○")).join("")}`);
  check("同一张抖动帧表上按帧步进：十步都落在帧时间戳上、各不相同", fixed.steppedOk);
  // ← 与 Shift ×10
  await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(110);
  const back = await time();
  check("← 回到上一帧", near(back, seen[8], 0.006), `${f(back, 3)}s`);
  await page.keyboard.down("Shift");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.up("Shift");
  await page.waitForTimeout(110);
  const back10 = await time();
  const want10 = await expectedStep(seen[8], -1, 10);
  check("Shift+← 退十帧", near(back10, want10, 0.006), `${f(back10, 3)}s`);
  console.log(`注：第一帧在 ${f(frames.first, 3)}s，共 ${frames.n} 帧 / ${f(frames.total, 2)}s`);

  // ---- 4. 换包 ----
  box = await canvasBox();
  await page.mouse.move(box.x + box.w * 0.5, box.y + box.h * 0.3);
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -300);
  await page.waitForTimeout(900);
  const zoomA = await data();
  await open(OTHER);
  check("换到另一个包：可见范围是整段", !(await data()).zoomed);
  await open("/samples/drive");
  const backA = await data();
  check("换回来：放大范围还在", near(backA.a, zoomA.a, 0.01) && near(backA.b, zoomA.b, 0.01), `${f(backA.a, 2)} – ${f(backA.b, 2)}s`);

  check("无页面错误", errors.length === 0, errors.slice(0, 2).join(" | "));
} finally {
  await browser.close();
}
const ok = results.every(Boolean);
console.log(ok ? "OK 时间轴视图保存与步进对齐通过" : "FAIL");
process.exit(ok ? 0 : 1);
