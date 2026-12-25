/**
 * 核心快捷键 e2e（B6）：空格播放/暂停、全局 ←/→ 步进（Shift ×10）、Home/End、Alt+O 聚焦数据源、
 * `?` 打开快捷键一览、输入框里打字不触发快捷键。
 *
 * 时间轴画布上的同名键（画布有焦点时）已在 timeline-interaction.mjs 覆盖；这里验证全局路径
 * （焦点在 body / 其它面板上时）。
 */
import { chromium } from "playwright";

const URL = process.env.APP_URL || "http://localhost:5183/?pkg=/samples/drive&theme=dark";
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
const time = () => page.evaluate(() => parseFloat(document.querySelector(".xv-player__time")?.textContent ?? "NaN"));
const playing = () => page.evaluate(() => !!document.querySelector('button[aria-label="暂停"]'));
const bodyFocus = () => page.evaluate(() => document.activeElement === document.body);

try {
  await page.goto(URL, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  await page.waitForTimeout(2500);
  const tlBox = await page.evaluate(() => {
    const c = document.querySelector("canvas.xv-timeline");
    const r = c?.getBoundingClientRect();
    return r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
  });

  // ---- 1. 空格：播放 / 暂停 ----
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press(" ");
  await page.waitForTimeout(500);
  const started = await playing();
  const t1 = await time();
  await page.keyboard.press(" ");
  await page.waitForTimeout(200);
  const stopped = !(await playing());
  const t2 = await time();
  check("空格开始播放", started, `t=${t1}`);
  check("空格暂停", stopped);
  await page.waitForTimeout(400);
  check("暂停后时间不再走", near(await time(), t2, 0.02), `${t2} → ${await time()}`);

  // ---- 2. 全局 ←/→ 步进（焦点不在时间轴画布上；W6：落在帧表的时间戳上）----
  check("焦点在 body", await bodyFocus());
  // 帧表（第一条视频轨，绝对纳秒）与精确播放头：步进的期望值用应用里同一份 stepFrames 算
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
  await setupFrames();
  const s0 = await playheadSec();
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(150);
  const s1 = await time();
  const e1 = await nextFrame(s0, 1);
  check("→ 全局步进到下一帧的时间戳上", near(s1, e1, 0.011) && e1 > s0, `${f(s0, 3)} → ${f(s1, 3)}s（下一帧 ${f(e1, 3)}s）`);
  await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(150);
  const s2 = await time();
  const e2 = await nextFrame(e1, -1);
  check("← 退到上一帧的时间戳上", near(s2, e2, 0.011) && s2 < s1, `${f(s2, 3)}s`);
  await page.keyboard.down("Shift");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.up("Shift");
  await page.waitForTimeout(150);
  const s3 = await time();
  const e3 = await nextFrame(e2, 1, 10);
  check("Shift+→ 前进十帧", near(s3, e3, 0.011), `${f(e2, 3)} → ${f(s3, 3)}s`);

  // ---- 3. Home / End ----
  await page.keyboard.press("End");
  await page.waitForTimeout(150);
  const end = await time();
  await page.keyboard.press("Home");
  await page.waitForTimeout(150);
  const home = await time();
  // 末尾 = 包的结束时刻（帧表与 info 里都有，页面上下文里存了一份）
  const total = await page.evaluate(() => (window.__xvEndNs - window.__xvStartNs) / 1e9);
  check("End 到末尾", near(end, total, 0.05) && end > total - 0.5, `${f(end, 2)}s / ${f(total, 2)}s`);
  check("Home 到开头", home < 0.02, `${f(home, 2)}s`);

  // ---- 4. Alt+O 聚焦数据源输入框 ----
  await page.keyboard.press("Alt+o");
  await page.waitForTimeout(200);
  const focused = await page.evaluate(() => document.activeElement?.classList.contains("xv-header__source"));
  check("Alt+O 聚焦数据源输入框", focused === true);
  // 输入框里打字不触发快捷键：空格是字符（不是播放）、问号是字符（Alt+O 全选了原值，输入会替换）
  await page.keyboard.type("ab c");
  const valAfter = await page.evaluate(() => document.querySelector(".xv-header__source").value);
  check("输入框里打字不触发快捷键", valAfter === "ab c" && !(await playing()), `「${valAfter}」`);
  await page.keyboard.press("Escape");
  await page.evaluate(() => document.activeElement?.blur());
  await page.waitForTimeout(150);

  // ---- 5. `?` 打开快捷键一览 ----
  await page.keyboard.press("?");
  await page.waitForTimeout(500);
  const win = await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile"))
      .filter((x) => !x.querySelector(".mosaic-tile"))
      .find((x) => x.querySelector(".mosaic-window-title")?.textContent === "快捷键");
    if (!tile) return null;
    const text = tile.textContent ?? "";
    return { rows: tile.querySelectorAll("kbd").length, hasSpace: text.includes("空格") && text.includes("播放"), hasComma: text.includes(",") };
  });
  check("`?` 打开快捷键一览", !!win && win.rows >= 7 && win.hasSpace && win.hasComma, JSON.stringify(win));
  const shortcuts = page.locator(".xv-shortcuts");
  const search = shortcuts.getByRole("searchbox");
  await search.fill("   ctrl + shift + k  ");
  check("快捷键组合忽略大小写和空格", (await shortcuts.locator("kbd").allTextContents()).join("") === "Ctrl+Shift+K");
  await search.fill("playback");
  check("中文界面支持按英文分组搜索", (await shortcuts.innerText()).includes("播放与时间轴") && await shortcuts.locator("section").count() === 1);
  await search.fill("nosuchcommand");
  check("无匹配时显示反馈", (await shortcuts.getByRole("status").innerText()) === "没有匹配项" && await shortcuts.locator("kbd").count() === 0);
  await search.fill("");
  // 输入框里的 ? 是字符
  await page.keyboard.press("Alt+o");
  await page.keyboard.type("?");
  const qVal = await page.evaluate(() => document.querySelector(".xv-header__source").value);
  check("输入框里的 ? 是普通字符", qVal.endsWith("?"), `「${qVal.slice(-6)}」`);

  // ---- 6. 时间轴画布有焦点时：全局不重复步进 ----
  await page.evaluate(() => document.activeElement?.blur());
  await page.mouse.click(tlBox.x + tlBox.w * 0.5, tlBox.y + 22);
  await page.waitForTimeout(200);
  const c0 = await playheadSec();
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(150);
  const c1 = await time();
  const ce = await nextFrame(c0, 1);
  // 只走一步（全局监听不重复触发）：落在下一帧的时间戳上；重复触发会到再下一帧
  check("画布有焦点时步进一次（不重复）", near(c1, ce, 0.011), `${f(c0, 3)} → ${f(c1, 3)}s（下一帧 ${f(ce, 3)}s）`);

  console.log("页面错误:", errors.length ? errors.slice(0, 3) : "无");
  check("无页面错误", errors.length === 0);
} finally {
  await browser.close();
}

function f(n, d = 3) { return Number(n).toFixed(d); }

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 核心快捷键：${failed} 项未通过` : `OK 核心快捷键全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
