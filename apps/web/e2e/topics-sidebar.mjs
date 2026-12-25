/**
 * Topics 侧栏 e2e（B4）：搜索、频率、拖拽建面板、拖到已有面板换绑定、不兼容通道新建面板。
 * 拖拽用 Playwright 的 dragAndDrop（HTML5 DnD，dragstart 里的 dataTransfer 会被带到 drop）。
 */
import { chromium } from "playwright";

const URL = process.env.APP_URL || "http://localhost:5183/?pkg=/ros-samples/misc-ros2&theme=light";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1100 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);}
/**
 * 合成一次 HTML5 拖拽：只派发一个冒泡的 drop（应用的处理在冒泡委托上）。
 * tileLevel=true 时整个窗格是落点（「工作区」窗格包着内层面板，落点用窗格本身 = 新建面板；
 * 不指定则落到窗格里的面板内容根 = 换绑定）。
 */
const dnd = (fromSel, toTitlePrefix, tileLevel = false) =>
  page.evaluate(
    ([from, toPrefix, atTile]) => {
      const src = document.querySelector(from);
      if (!src) return "no-source";
      const dt = new DataTransfer();
      dt.setData("text/x-xv-channel", JSON.stringify({ channelId: Number(src.getAttribute("data-xv-topic-row")) }));
      // 只派发一个冒泡的 drop：dragstart/dragover 是给浏览器真实拖拽用的（光标、命中检测），
      // 合成地派发会被工作区的 react-dnd 后端看到并抛 invariant。
      // 应用的 drop 监听在容器上（冒泡委托），处理完 stopPropagation 不会再传到后端。
      const tile = Array.from(document.querySelectorAll(".mosaic-tile"))
        .filter((x) => atTile || !x.querySelector(".mosaic-tile"))
        .find((x) => x.querySelector(".mosaic-window-title")?.textContent?.startsWith(toPrefix));
      const target = atTile ? tile.querySelector("[data-xv-workspace]") : tile?.querySelector("[data-panel-id]");
      if (!target) return "no-target";
      target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
      return "ok";
    },
    [fromSel, toTitlePrefix, tileLevel],
  );

const titles = () =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll(".mosaic-tile"))
      .filter((x) => !x.querySelector(".mosaic-tile"))
      .map((x) => x.querySelector(".mosaic-window-title")?.textContent),
  );
const rowSel = (id) => `[data-xv-topic-row="${id}"]`;
/** 内层画布里第一个面板的内容根（drop 目标） */
const panelSel = (titlePrefix) =>
  page.evaluate((p) => {
    const el = Array.from(document.querySelectorAll(".mosaic-tile"))
      .filter((x) => !x.querySelector(".mosaic-tile"))
      .find((x) => x.querySelector(".mosaic-window-title")?.textContent?.startsWith(p));
    if (!el) return null;
    const r = el.querySelector("[data-panel-id]")?.getBoundingClientRect();
    return r ? { x: r.left + r.width / 2, y: Math.min(r.top + r.height / 2, 1000) } : null;
  }, titlePrefix);

try {
  await page.goto(URL, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨") || document.body.innerText.includes("轨道"), { timeout: 120_000 });
  await page.waitForTimeout(2500);

  // 打开 Topics 窗口（窗口菜单）
  await page.locator('[data-shell-menu="窗口"]').click();
  await page.waitForTimeout(200);
  await page.evaluate(() => Array.from(document.querySelectorAll(".xv-menu-item")).find((b) => b.textContent === "话题")?.click());
  await page.waitForTimeout(600);
  const open = await page.evaluate(() => Array.from(document.querySelectorAll(".mosaic-window-title")).some((t) => t.textContent === "话题"));
  check("窗口菜单打开 Topics 窗口", open);

  // 行数 = 通道数；频率显示
  const rows = await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll("[data-xv-topic-row]"));
    return {
      n: rows.length,
      hz: rows.filter((r) => /\d+\.\d+ Hz/.test(r.textContent)).length,
      sample: rows.slice(0, 3).map((r) => r.textContent.slice(0, 60)),
    };
  });
  check("每个通道一行", rows.n >= 5, `${rows.n} 行｜${JSON.stringify(rows.sample)}`);
  // 这个样例所有消息挤在同一时刻（时长≈0），Hz 无意义、不显示是正确行为；
  // 频率本身用真实录制包核对
  {
    const p2 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await p2.goto("http://localhost:5183/?pkg=/samples/drive&theme=light", { waitUntil: "domcontentloaded" });
    await p2.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
    await p2.waitForTimeout(2000);
    await p2.locator('[data-shell-menu="窗口"]').click();
    await p2.waitForTimeout(200);
    await p2.evaluate(() => Array.from(document.querySelectorAll(".xv-menu-item")).find((b) => b.textContent === "话题")?.click());
    await p2.waitForTimeout(600);
    const hz = await p2.evaluate(() => {
      const r = Array.from(document.querySelectorAll("[data-xv-topic-row]"));
      return { n: r.length, withHz: r.filter((x) => /\d+\.\d+ Hz/.test(x.textContent)).length };
    });
    check("真实包上显示频率", hz.n >= 5 && hz.withHz === hz.n, `${hz.n} 行，${hz.withHz} 行有 Hz`);
    // 不兼容的通道拖到面板上：Plot 不接受视频通道 → 新建面板而不是硬换绑定。
    // 公开样例的话题表按字典序排，最后一行是 /visualization/markers（有数值路径，Plot 接受）——
    // 要挑的是视频通道 raw_image（无数值路径，Plot 拒收）
    const videoCh = await p2.evaluate(() => {
      const rows = Array.from(document.querySelectorAll("[data-xv-topic-row]"));
      const r = rows.find((x) => /raw_image/.test(x.textContent));
      return r ? Number(r.getAttribute("data-xv-topic-row")) : rows[rows.length - 1] && Number(rows[rows.length - 1].getAttribute("data-xv-topic-row"));
    });
    const pTitles = () =>
      p2.evaluate(() =>
        Array.from(document.querySelectorAll(".mosaic-tile"))
          .filter((x) => !x.querySelector(".mosaic-tile"))
          .map((x) => x.querySelector(".mosaic-window-title")?.textContent),
      );
    const plotTitleBefore = (await pTitles()).find((t) => t?.startsWith("曲线图"));
    const nBefore = (await pTitles()).length;
    await p2.waitForTimeout(600);
    const drop = await p2.evaluate(
      ([rowId]) => {
        const dt = new DataTransfer();
        dt.setData("text/x-xv-channel", JSON.stringify({ channelId: rowId }));
        const tile = Array.from(document.querySelectorAll(".mosaic-tile"))
          .filter((x) => !x.querySelector(".mosaic-tile"))
          .find((x) => x.querySelector(".mosaic-window-title")?.textContent === "曲线图");
        const target = tile?.querySelector("[data-panel-id]");
        if (!target) return "no-target";
        target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
        return "ok";
      },
      [videoCh],
    );
    const plotTitleAfter = (await pTitles()).find((t) => t?.startsWith("曲线图"));
    const nAfter = (await pTitles()).length;
    check(
      "不兼容通道 → 新建面板而不是换绑定",
      drop === "ok" && plotTitleBefore === plotTitleAfter && nAfter === nBefore + 1,
      `${drop}｜Plot 标题 ${plotTitleBefore}→${plotTitleAfter}，面板数 ${nBefore}→${nAfter}`,
    );
    await p2.close();
  }

  // 搜索过滤
  await page.fill('input[aria-label="搜索话题"]', "scan");
  await page.waitForTimeout(300);
  const filtered = await page.evaluate(() => ({
    n: document.querySelectorAll("[data-xv-topic-row]").length,
    first: document.querySelector("[data-xv-topic-row]")?.textContent.slice(0, 40),
  }));
  check("搜索过滤话题", filtered.n >= 1 && filtered.n < rows.n && /scan/i.test(filtered.first ?? ""), JSON.stringify(filtered));
  await page.fill('input[aria-label="搜索话题"]', "");
  await page.waitForTimeout(200);

  // 拖到没有 data-panel-id 的窗体（设置窗口）→ 走「新建推荐面板」分支
  const chanIds = await page.evaluate(() => Array.from(document.querySelectorAll("[data-xv-topic-row]")).map((r) => Number(r.getAttribute("data-xv-topic-row"))));
  const before = await titles();
  const dropped = await dnd(rowSel(chanIds[chanIds.length - 1]), "工作区", true);
  await page.waitForTimeout(800);
  const after = await titles();
  const added = after.filter((t) => !before.includes(t));
  check("拖到窗格空白处新建推荐面板", dropped === "ok" && added.length === 1, `${dropped}｜新增：${JSON.stringify(added)}`);

  // 拖到已有面板上换绑定（3D 面板接受场景通道）
  const sceneCh = await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll("[data-xv-topic-row]"));
    const r = rows.find((x) => /scan|path|map/i.test(x.textContent));
    return r ? Number(r.getAttribute("data-xv-topic-row")) : null;
  });
  if (sceneCh !== null) {
    const t3before = (await titles()).find((t) => t?.startsWith("3D 场景"));
    await dnd(rowSel(sceneCh), "3D 场景");
    await page.waitForTimeout(600);
    const t3after = (await titles()).find((t) => t?.startsWith("3D 场景"));
    check("拖到已有面板换绑定", t3before !== t3after, `${t3before} → ${t3after}`);
  }

  // 「+」按钮：不拖也能按推荐类型建面板
  {
    const beforeN = (await titles()).length;
    await page.evaluate(() => document.querySelector('[aria-label^="新建面板显示"]')?.click());
    await page.waitForTimeout(800);
    const afterN = (await titles()).length;
    check("「+」按钮新建面板", afterN === beforeN + 1, `面板数 ${beforeN} → ${afterN}`);
  }

  console.log("页面错误:", errors.length ? errors.slice(0, 3) : "无");
  check("无页面错误", errors.length === 0);
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL Topics 侧栏：${failed} 项未通过` : `OK Topics 侧栏全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
