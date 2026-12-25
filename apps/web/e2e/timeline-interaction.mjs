/**
 * 时间轴交互 e2e：拖动定位、滚轮缩放、标尺平移、概览条、循环区间、步进、倍速。
 *
 * 断言读画布上的 data-* 属性（可见范围、循环区间；秒，相对起始时刻）——它们是绘制时写的，
 * 与画面同源，比读像素稳定。纯计算（缩放时指针处的时刻不动、刻度档位）在页面里直接导入模块核对。
 *
 * 用公开样例 /samples/drive（30s、4 路 15fps 视频）：缩放后能看到关键帧刻度，步进长度是一帧视频。
 * 整段多长从包里读，不写死。
 */
import { chromium } from "playwright";

const URL = process.env.APP_URL || "http://localhost:5183/?pkg=/samples/drive";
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

try {
  await page.goto(URL, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  await page.waitForTimeout(2000);

  const box = await page.evaluate(() => {
    const c = document.querySelector("canvas.xv-timeline");
    const r = c.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height, cssH: getComputedStyle(c).height };
  });
  console.log("画布:", JSON.stringify(box));
  const data = () => page.evaluate(() => {
    const d = document.querySelector("canvas.xv-timeline").dataset;
    const num = (v) => (v === "" || v === undefined ? null : Number(v));
    return {
      a: num(d.viewA),
      b: num(d.viewB),
      zoomed: d.zoomed === "true",
      ra: num(d.regionA),
      rb: num(d.regionB),
    };
  });
  const time = () =>
    page.evaluate(() => parseFloat(document.querySelector(".xv-player__time")?.textContent ?? "NaN"));
  const at = (fx, fy) => ({ x: box.x + box.w * fx, y: box.y + box.h * fy });
  const RULER = 5 / box.h; // 标尺段的纵坐标比例
  const TRACK = 22 / box.h;
  const OVERVIEW = (box.h - 2) / box.h;
  const viewTime = async (fx) => {
    const d = await data();
    return d.a + fx * (d.b - d.a);
  };

  // ---- 1. 纯计算（页面里导入模块，与时间轴用的是同一份代码） ----
  const pure = await page.evaluate(async () => {
    const m = await import("/src/timeline/math.ts");
    const full = { a: 0, b: 40e9 };
    const out = {};
    // 缩放时指针处的时刻不动
    let v = { a: 0, b: 40e9 };
    for (let i = 0; i < 12; i++) v = m.zoomView(v, 12e9, 1.3, full);
    out.anchorKept = Math.abs((12e9 - v.a) / (v.b - v.a) - 0.3) < 1e-9;
    out.zoomedSpan = v.b - v.a;
    // 贴边缩放不越界、不短于下限
    const edge = m.zoomView({ a: 0, b: 40e9 }, 0, 1e6, full);
    out.edgeClamped = edge.a >= 0 && edge.b <= 40e9 && edge.b - edge.a === m.MIN_VIEW_NS;
    const right = m.zoomView({ a: 0, b: 40e9 }, 40e9, 1e6, full);
    out.rightClamped = right.b === 40e9 && right.a === 40e9 - m.MIN_VIEW_NS;
    // 平移被夹在整段内
    const p = m.panView({ a: 10e9, b: 20e9 }, -100e9, full);
    out.panClamped = p.a === 0 && p.b === 10e9;
    // 刻度：40 秒铺满 1568px 时是 5 秒一档；放大到 2 秒时是 200ms 一档
    out.stepFull = m.pickTickStep(full, 1568).ns;
    out.stepZoomed = m.pickTickStep({ a: 0, b: 2e9 }, 1568).ns;
    out.fmtSec = m.formatTick(75e9, 5e9);
    out.fmtHour = m.formatTick(3725e9, 5e9);
    out.fmtMs = m.formatTick(1.2e9, 2e8);
    out.fmtMs3 = m.formatTick(1.234e9, 1e6);
    out.fmtZero = m.formatTick(0, 1e9);
    const ticks = m.majorTicks({ a: 2.5e9, b: 11e9 }, 5e9, 0);
    out.ticks = ticks.map((t) => t / 1e9);
    // 循环区间：反着框选会排好序；不足 1ms 视为没有选中
    const sortedRegion = m.normalizeRegion({ a: 9e9, b: 3e9 });
    out.regionSorted = sortedRegion?.a === 3e9 && sortedRegion?.b === 9e9;
    out.regionTiny = m.normalizeRegion({ a: 9e9, b: 9e9 + 5e5 });
    const moved = m.dragRegionEnd({ a: 3e9, b: 9e9 }, "a", 4e9);
    out.regionHandle = [moved.a / 1e9, moved.b / 1e9];
    return out;
  });
  check("缩放时指针处的时刻不动", pure.anchorKept, `12 次放大后可见 ${f(pure.zoomedSpan / 1e9, 2)}s`);
  check("贴边缩放不越界", pure.edgeClamped && pure.rightClamped);
  check("平移被夹在整段内", pure.panClamped);
  check("刻度档位随可见范围变化", pure.stepFull === 5e9 && pure.stepZoomed === 2e8, `${pure.stepFull / 1e9}s → ${pure.stepZoomed / 1e6}ms`);
  check(
    "刻度标签",
    pure.fmtSec === "1:15" && pure.fmtHour === "1:02:05" && pure.fmtMs === "1.2s" && pure.fmtZero === "0:00" && pure.fmtMs3 === "1.234s",
    `${pure.fmtSec} ${pure.fmtHour} ${pure.fmtMs} ${pure.fmtMs3} ${pure.fmtZero}`,
  );
  check("主刻度落在档位上", JSON.stringify(pure.ticks) === "[5,10]", JSON.stringify(pure.ticks));
  check("循环区间：排序与过短", pure.regionSorted && pure.regionTiny === null);
  check("循环区间：拖一端", JSON.stringify(pure.regionHandle) === "[4,9]");

  // ---- 1b. 帧表的约定：时间轴的关键帧刻度与步进长度都建立在它上面 ----
  // frame_pts / frame_is_keyframe 用全包统一的帧下标，每条视频轨从自己的 frame_first 开始
  const frames = await page.evaluate(async () => {
    const { loadXvModule } = await import("/src/wasm.ts");
    const { openXvpDirPackage } = await import("/src/loader.ts");
    const mod = await loadXvModule();
    const lp = await openXvpDirPackage("/samples/drive", mod.XvpPackage);
    const t0 = lp.info.startNs;
    return {
      start: 0,
      end: (lp.info.endNs - t0) / 1e9,
      tracks: lp.info.videoTracks.map((t) => {
        const first = lp.pkg.frame_first(t.id);
        const n = lp.pkg.frame_count(t.id);
        return { id: t.id, first, n, firstPts: (lp.pkg.frame_pts(first) - t0) / 1e9, lastPts: (lp.pkg.frame_pts(first + n - 1) - t0) / 1e9 };
      }),
    };
  });
  const ft = frames.tracks;
  check(
    "每条视频轨有自己的帧下标范围",
    ft.length >= 2 &&
      ft.every((t, i) => (i === 0 ? t.first === 0 : t.first === ft[i - 1].first + ft[i - 1].n)) &&
      ft.every((t) => t.firstPts < 0.5 && Math.abs(t.lastPts - frames.end) < 0.5),
    ft.map((t) => `轨${t.id}:[${t.first}+${t.n}]`).join(" "),
  );

  // ---- 2. 初始：整段可见 ----
  const initial = await data();
  const total = initial.b;
  check("初始显示整段", !initial.zoomed && initial.a === 0 && near(total, frames.end, 0.05), `0 – ${total}s（包尾 ${f(frames.end, 2)}s）`);

  // ---- 3. 滚轮缩放：以指针处为中心 ----
  await page.mouse.move(box.x + box.w * 0.3, box.y + box.h * TRACK);
  const anchorBefore = await viewTime(0.3);
  await page.mouse.wheel(0, -400);
  await page.waitForTimeout(250);
  let d = await data();
  const anchorAfter = await viewTime(0.3);
  check("滚轮放大", d.zoomed && d.b - d.a < total * 0.8, `可见 ${f(d.a)} – ${f(d.b)}s`);
  check("指针处的时刻在缩放前后不变", near(anchorBefore, anchorAfter, (d.b - d.a) * 0.01), `${f(anchorBefore, 2)}s → ${f(anchorAfter, 2)}s`);
  const spanIn = d.b - d.a;
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(250);
  d = await data();
  check("反向滚轮缩小", d.b - d.a > spanIn * 1.2, `可见 ${f(d.a)} – ${f(d.b)}s`);

  // 放大到 8 秒左右、停在录制中段，方便后面平移
  await page.mouse.move(box.x + box.w * 0.5, box.y + box.h * TRACK);
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -300);
  await page.waitForTimeout(250);
  d = await data();
  const playheadBeforePan = await time();
  const span = d.b - d.a;

  // ---- 4. 标尺上拖动平移（不改变播放头） ----
  const from = at(0.5, RULER);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x - 200, from.y, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(200);
  const panned = await data();
  check(
    "标尺拖动平移",
    near(panned.a, d.a + (200 / box.w) * span, 0.08) && near(panned.b - panned.a, span, 0.01),
    `${f(d.a, 2)}s → ${f(panned.a, 2)}s（期望 +${f((200 / box.w) * span, 2)}s）`,
  );
  check("平移不改变播放头", near(await time(), playheadBeforePan, 0.02));

  // ---- 5. Shift+滚轮 / 横向滚动平移 ----
  await page.mouse.move(box.x + box.w * 0.5, box.y + box.h * TRACK);
  await page.keyboard.down("Shift");
  await page.mouse.wheel(0, -240);
  await page.keyboard.up("Shift");
  await page.waitForTimeout(200);
  const shifted = await data();
  // 平移量 = 滚轮像素 / 画布宽 × 可见范围（与标尺拖动同一个口径），按这个算期望值
  const wheelPan = (240 / box.w) * span;
  check(
    "Shift+滚轮平移",
    near(shifted.b - shifted.a, span, 0.01) && near(panned.a - shifted.a, wheelPan, 0.08) && shifted.a < panned.a,
    `${f(panned.a, 2)}s → ${f(shifted.a, 2)}s（期望 -${f(wheelPan, 2)}s）`,
  );

  // ---- 6. 轨道上按下并拖动：定位播放头，松手后停在原处 ----
  const t0 = await viewTime(0.6);
  await page.mouse.move(...Object.values(at(0.6, TRACK)));
  await page.mouse.down();
  await page.waitForTimeout(120);
  const afterDown = await time();
  await page.mouse.move(...Object.values(at(0.7, TRACK)), { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(150);
  const afterDrag = await time();
  const t1 = await viewTime(0.7);
  await page.waitForTimeout(400);
  check("按下即定位", near(afterDown, t0, 0.08), `${f(afterDown, 2)}s（期望 ${f(t0, 2)}s）`);
  check("拖动跟随", near(afterDrag, t1, 0.08) && afterDrag > afterDown + 0.1, `${f(afterDrag, 2)}s（期望 ${f(t1, 2)}s）`);
  check("松手后不再变化", near(await time(), afterDrag, 0.02));

  // ---- 7. 概览条：点哪里，可见窗口就移到哪里 ----
  await page.mouse.move(...Object.values(at(0.9, OVERVIEW)));
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(200);
  const ov = await data();
  check("概览条移动可见窗口", near((ov.a + ov.b) / 2, total * 0.9, 0.3) && ov.b <= total + 1e-6, `可见 ${f(ov.a, 2)} – ${f(ov.b, 2)}s`);

  // ---- 8. 回到整段：双击、「显示全部」 ----
  await page.mouse.dblclick(box.x + box.w * 0.4, box.y + box.h * TRACK);
  await page.waitForTimeout(200);
  d = await data();
  const fitByDbl = !d.zoomed && d.a === 0;
  await page.mouse.move(box.x + box.w * 0.5, box.y + box.h * TRACK);
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(200);
  const hasFitBtn = await page.evaluate(() => Array.from(document.querySelectorAll(".xv-player button")).some((b) => b.textContent === "显示全部"));
  await page.evaluate(() => Array.from(document.querySelectorAll(".xv-player button")).find((b) => b.textContent === "显示全部")?.click());
  await page.waitForTimeout(200);
  d = await data();
  check("双击回到整段", fitByDbl);
  check("「显示全部」回到整段", hasFitBtn && !d.zoomed && d.a === 0);

  // ---- 9. Alt+拖动框选循环区间 ----
  await page.keyboard.down("Alt");
  await page.mouse.move(...Object.values(at(0.25, TRACK)));
  await page.mouse.down();
  await page.mouse.move(...Object.values(at(0.55, TRACK)), { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await page.waitForTimeout(250);
  d = await data();
  const chip = await page.evaluate(() => {
    const b = document.querySelector('.xv-player button[aria-label^="清除循环区间"]');
    // W6：清除键只剩图标，区间说明是旁边的文字（起止数值输入在同一组里）
    return b ? { text: b.closest(".xv-tl-region")?.querySelector(".xv-tl-region__label")?.textContent, label: b.getAttribute("aria-label") } : null;
  });
  const loopTitle = await page.evaluate(() => document.querySelector('button[aria-label="循环播放"]')?.getAttribute("title"));
  check(
    "框选循环区间",
    d.ra !== null && near(d.ra, total * 0.25, 0.15) && near(d.rb, total * 0.55, 0.15) && d.ra < d.rb,
    `${f(d.ra, 2)} – ${f(d.rb, 2)}s`,
  );
  check("区间说明出现在播放条上", chip?.text === `区间 ${((d.rb - d.ra)).toFixed(2)}s`, `${chip?.text}｜${loopTitle}`);

  // 拖 A 端手柄：只有 A 动
  const hA = box.x + box.w * (d.ra / total);
  await page.mouse.move(hA, box.y + box.h * TRACK);
  await page.mouse.down();
  await page.mouse.move(hA + 100, box.y + box.h * TRACK, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(250);
  const d2 = await data();
  check(
    "拖动手柄调整区间",
    d2.ra > d.ra + 1 && near(d2.rb, d.rb, 0.02),
    `A ${f(d.ra, 2)} → ${f(d2.ra, 2)}s，B ${f(d2.rb, 2)}s 不变`,
  );

  // ---- 10. 在区间内循环 ----
  const loopA = d2.ra;
  const loopB = d2.rb;
  await page.mouse.click(box.x + box.w * ((loopB - 0.4) / total), box.y + box.h * TRACK);
  await page.waitForTimeout(200);
  const beforeLoop = await time();
  await page.evaluate(() => document.querySelector('button[aria-label="播放"]')?.click());
  await page.waitForTimeout(1300);
  const inLoop = await time();
  await page.evaluate(() => document.querySelector('button[aria-label="暂停"]')?.click());
  await page.waitForTimeout(200);
  check(
    "播放到区间末尾回到区间开头",
    near(beforeLoop, loopB - 0.4, 0.1) && inLoop >= loopA - 0.05 && inLoop < loopB - 1,
    `从 ${f(beforeLoop, 2)}s 播放 1.3s 后在 ${f(inLoop, 2)}s（区间 ${f(loopA, 2)} – ${f(loopB, 2)}s）`,
  );

  // Esc 清除区间
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  const cleared = await data();
  check("Esc 清除循环区间", cleared.ra === null, JSON.stringify(cleared));
  // 清除后循环按钮的说明回到整段
  const loopTitleAfter = await page.evaluate(() => document.querySelector('button[aria-label="循环播放"]')?.getAttribute("title"));
  check("清除后循环回到整段", loopTitleAfter === "循环播放：开（整段）", loopTitleAfter);

  // 帧表（第一条视频轨，绝对纳秒）与精确播放头：步进的期望值用应用里同一份 stepFrames 算（W6：按帧对齐）
  const setupFrames = () =>
    page.evaluate(async () => {
      const { loadXvModule } = await import("/src/wasm.ts");
      const { openXvpDirPackage } = await import("/src/loader.ts");
      const mod = await loadXvModule();
      const lp = await openXvpDirPackage("/samples/drive", mod.XvpPackage);
      const t = lp.info.videoTracks[0];
      const first = lp.pkg.frame_first(t.id);
      window.__xvPtsNs = Array.from({ length: lp.pkg.frame_count(t.id) }, (_, i) => lp.pkg.frame_pts(first + i));
      window.__xvStartNs = lp.info.startNs;
      window.__xvEndNs = lp.info.endNs;
    });
  const playheadSec = () =>
    page.evaluate(async () => {
      const { getPlayheadValue } = await import("/src/playheadStore.ts");
      return (getPlayheadValue() - window.__xvStartNs) / 1e9;
    });
  const nextFrame = (t, dir, count = 1) =>
    page.evaluate(async ([t, dir, count]) => {
      const { stepFrames } = await import("/src/timeline/step.ts");
      const out = stepFrames(window.__xvPtsNs, window.__xvStartNs + t * 1e9, dir, count, window.__xvStartNs, window.__xvEndNs);
      return (out - window.__xvStartNs) / 1e9;
    }, [t, dir, count]);
  // ---- 11. 步进（W6：按帧表对齐——每次落在相邻那一帧的时间戳上；播放头时间标签只有两位小数）----
  await setupFrames();
  await page.mouse.click(box.x + box.w * 0.5, box.y + box.h * TRACK);
  await page.waitForTimeout(250);
  const s0 = await playheadSec();
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(120);
  const s1 = await time();
  const e1 = await nextFrame(s0, 1);
  check("→ 步进到下一帧的时间戳上", near(s1, e1, 0.011) && e1 > s0, `${f(s0, 3)} → ${f(s1, 3)}s（下一帧 ${f(e1, 3)}s）`);
  await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(120);
  const s2 = await time();
  const e2 = await nextFrame(e1, -1);
  check("← 退到上一帧的时间戳上", near(s2, e2, 0.011) && s2 < s1, `${f(s2, 3)}s`);
  await page.keyboard.down("Shift");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.up("Shift");
  await page.waitForTimeout(120);
  const s3 = await time();
  const e3 = await nextFrame(e2, 1, 10);
  check("Shift+→ 前进十帧", near(s3, e3, 0.011), `${f(e2, 3)} → ${f(s3, 3)}s`);
  await page.keyboard.press("Home");
  await page.waitForTimeout(120);
  const home = await time();
  await page.keyboard.press("End");
  await page.waitForTimeout(120);
  const end = await time();
  check("Home / End 到两端", home < 0.02 && near(end, total, 0.02), `${f(home, 2)}s / ${f(end, 2)}s`);
  // 到末尾再往前步进被夹住
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(120);
  check("末尾再步进停在末尾", near(await time(), total, 0.02));

  // ---- 11b. 放大状态下向后步进出了可见范围：游标落在右边缘，前面留出内容 ----
  await page.mouse.move(box.x + box.w * 0.5, box.y + box.h * TRACK);
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -300);
  await page.waitForTimeout(200);
  d = await data();
  await page.mouse.click(box.x + box.w * 0.04, box.y + box.h * TRACK); // 紧贴左边缘内侧
  await page.waitForTimeout(200);
  // 一步一步退到出了左边缘为止（一帧比 4% 的可见范围还短时要退不止一步）
  let back = await data();
  let backT = await time();
  for (let i = 0; i < 6 && backT >= d.a; i++) {
    await page.keyboard.press("ArrowLeft");
    await page.waitForTimeout(250);
    back = await data();
    backT = await time();
  }
  check(
    "向后步进出界后游标落在右边缘",
    backT < d.a && back.a < d.a && near(back.b, backT, 0.06) && near(back.b - back.a, d.b - d.a, 0.01),
    `游标 ${f(backT, 2)}s，可见 ${f(back.a, 2)} – ${f(back.b, 2)}s`,
  );

  // ---- 12. 倍速 ----
  // U4：下拉只放冷门档（占位 option 值为空串→0，过滤掉），常用档在分段按钮里
  const speeds = await page.evaluate(() =>
    Array.from(document.querySelectorAll(".xv-player__speed option"))
      .map((o) => Number(o.value))
      .filter((v) => v > 0)
      .concat([0.5, 1, 2, 4]),
  );
  await page.selectOption(".xv-player__speed", "16");
  await page.evaluate(() => document.querySelector('button[aria-label="回到开头"]')?.click());
  await page.evaluate(() => document.querySelector('button[aria-label="播放"]')?.click());
  await page.waitForTimeout(800);
  const fast = await time();
  await page.evaluate(() => document.querySelector('button[aria-label="暂停"]')?.click());
    // U4 后：常用档是分段按钮（0.5/1/2/4），0.1/0.25/8/16 收进下拉
  check("倍速档位", speeds.includes(0.1) && speeds.includes(16) && speeds.includes(1), speeds.map((v) => `${v}×`).join(" "));
  check("16× 播放", fast > 8 && fast < 20, `0.8s 后播到 ${f(fast, 2)}s`);

  // ---- 13. 放大状态下播放：游标始终在可见范围里 ----
  // U4 后 1× 是分段按钮
  await page.locator('.xv-player .xv-seg [role=radio]', { hasText: "1×" }).click();
  await page.evaluate(() => document.querySelector('button[aria-label="回到开头"]')?.click());
  await page.mouse.move(box.x + box.w * 0.5, box.y + box.h * TRACK);
  await page.mouse.dblclick(box.x + box.w * 0.5, box.y + box.h * TRACK); // 复位到整段：缩放档位不依赖上一节残留
  await page.waitForTimeout(200);
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -300);
  await page.waitForTimeout(200);
  await page.evaluate(() => document.querySelector('button[aria-label="播放"]')?.click());
  let followed = true;
  const trail = [];
  for (let i = 0; i < 14; i++) {
    await page.waitForTimeout(300);
    const dd = await data();
    const t = await time();
    trail.push(`${f(t, 1)}[${f(dd.a, 0)}–${f(dd.b, 0)}]`);
    // 翻页在绘制帧里发生，长帧时会滞后一小段：容差 0.4s（约一个采样间隔）；
    // 「完全不跟随」（窗口停住不动）仍会在这里失败
    if (!dd.zoomed || t < dd.a - 0.1 || t > dd.b + 0.4) followed = false;
  }
  await page.evaluate(() => document.querySelector('button[aria-label="暂停"]')?.click());
  check("放大后播放，视图跟着游标翻页", followed, trail.join(" "));

  console.log("页面错误:", errors.length ? errors.slice(0, 3) : "无");
  check("无页面错误", errors.length === 0);
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 时间轴交互：${failed} 项未通过` : `OK 时间轴交互全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
