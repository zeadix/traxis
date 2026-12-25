/**
 * X4.1 实时 TF e2e：连 mock foxglove → 订阅 /mock/tf → 3D 面板选 /mock/tf 与 fixed=map →
 * TF 树就位（base_link / lidar 相对 map 的位移随 tick 走），3D 场景在实时源上正常出图。
 */
import { chromium } from "playwright";
import { connectMock } from "./lib/live-window.mjs";
import { spawn } from "node:child_process";

const server = spawn(process.execPath, ["e2e/mock-foxglove.mjs"], { cwd: process.cwd(), stdio: "ignore" });
await new Promise((r) => setTimeout(r, 800));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

try {
  await page.goto((process.env.XV_BASE ?? "http://localhost:5183") + "/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), null, { timeout: 120_000 });
  await page.waitForTimeout(1000);

  await connectMock(page, "foxglove", 9097);
  await page.waitForFunction(() => document.body.innerText.includes("/mock/tf"), null, { timeout: 20_000 });
  check("连接后出现 /mock/tf", true);
  // 订阅 /mock/tf 与 /mock/scene
  await page.evaluate(() => {
    const tile = document.querySelector('[data-panel-key="live"]');
    for (const name of ["/mock/tf", "/mock/scene"]) {
      const span = Array.from(tile.querySelectorAll("span")).find((el) => el.textContent === name);
      const cb = span?.parentElement?.querySelector('input[type="checkbox"]');
      if (cb && !cb.checked) cb.click();
    }
  });
  await page.waitForTimeout(1500);
  // 等场景通道的下拉选项就位（通道表随 advertise 到）
  await page.waitForFunction(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) => t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"));
    const panelId = tile?.querySelector("[data-panel-id]")?.getAttribute("data-panel-id");
    const sel = panelId ? document.querySelector(`[data-panel-id="${panelId}"] select[data-scene-channel]`) : null;
    return !!sel && Array.from(sel.options).some((o) => o.textContent?.includes("SceneUpdate"));
  }, null, { timeout: 20_000 });

  // 3D 面板：把场景通道绑到 /mock/scene（实时切换后默认面板绑的还是旧包通道——布局保留是有意的）；
  // 用 data-scene-channel 精确认那个下拉（面板里还有 TF/固定坐标系/视图预设的下拉）
  await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) => t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"));
    const panelId = tile?.querySelector("[data-panel-id]")?.getAttribute("data-panel-id");
    const sel = panelId ? document.querySelector(`[data-panel-id="${panelId}"] select[data-scene-channel]`) : null;
    const opt = sel ? Array.from(sel.options).find((o) => o.textContent?.includes("SceneUpdate")) : null;
    if (opt) {
      sel.value = opt.value;
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    }
  });
  await page.waitForTimeout(1000);
  // fixed = map（TF 通道面板自动选；fixed 下拉在 TF 帧就位后才出现）
  for (let i = 0; i < 10; i++) {
    const done = await page.evaluate(() => {
      const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) => t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"));
      const fixedSel = Array.from(tile?.querySelectorAll("select") ?? []).find((s) => Array.from(s.options).some((o) => o.value === "map"));
      if (!fixedSel) return false;
      if (fixedSel.value !== "map") {
        fixedSel.value = "map";
        fixedSel.dispatchEvent(new Event("change", { bubbles: true }));
      }
      return true;
    });
    if (done) break;
    await page.waitForTimeout(500);
  }
  let stats = "";
  for (let i = 0; i < 16; i++) {
    await page.waitForTimeout(500);
    stats = await page.evaluate(() => {
      const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) => t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"));
      return tile?.querySelector("[data-scene-stats]")?.getAttribute("data-scene-stats") ?? "";
    });
    if (stats && !/实体 0/.test(stats)) break;
  }
  check("3D 场景在实时源上出图（统计行非空）", stats.length > 0 && !/实体 0/.test(stats), stats.slice(0, 120));

  // TF 信息行：坐标系列表里有 base_link / lidar
  const tfInfo = await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) => t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"));
    return tile?.textContent ?? "";
  });
  check("TF 树就位（base_link / lidar / map 出现在面板里）", tfInfo.includes("base_link") || tfInfo.includes("lidar"), "");

  // 直接从 LiveDataSource 验证快照的形状与数值（e2e 的钩子 __xvLiveDs）
  const snap = await page.evaluate(() => {
    const ds = window.__xvLiveDs;
    if (!ds?.tf_snapshot_multi) return { err: "no hook / no method" };
    const all = [...ds.channels.values()].map((c) => `${c.id}:${c.topic}:${c.schemaName ?? ""}`);
    const ids = [...ds.channels.values()].filter((c) => c.topic === "/mock/tf" || /FrameTransform/i.test(c.schemaName ?? "")).map((c) => c.id);
    const snap = JSON.parse(ds.tf_snapshot_multi(new Uint16Array(ids), 0, "map", 4));
    return { ids, all, snap };
  });
  check("tf_snapshot_multi 出树：base_link 与 lidar 都相对 map", !!snap?.snap?.frames?.base_link && !!snap?.snap?.frames?.lidar, JSON.stringify(snap?.snap?.frames ? Object.keys(snap.snap.frames) : snap).slice(0, 120));
  const move = async () => {
    const a = await page.evaluate(() => {
      const ds = window.__xvLiveDs;
      const ids = [...ds.channels.values()].filter((c) => c.topic === "/mock/tf").map((c) => c.id);
      return JSON.parse(ds.tf_snapshot_multi(new Uint16Array(ids), 0, "map", 4)).frames.base_link.mat4[12];
    });
    return a;
  };
  const x1 = await move();
  await page.waitForTimeout(1200);
  const x2 = await move();
  check("base_link 的平移随实时数据走", Math.abs(x2 - x1) > 0.01, `x ${x1.toFixed(3)} → ${x2.toFixed(3)}`);
  const pause=page.locator('button[aria-label="暂停"]').first();
  await pause.click();
  await page.waitForFunction(()=>window.__xvLiveDs?.paused);
  const frozen=await move();
  await page.waitForTimeout(600);
  check("暂停时 TF 保持不变",frozen===await move());
  await page.keyboard.press("End");
  await page.waitForTimeout(100);
  check("End 跳至最近收到的时刻",frozen!==await move());
  await page.locator('button[aria-label="播放"]').first().click();
  await page.waitForFunction(()=>!window.__xvLiveDs.paused);
  await page.waitForTimeout(500);
  check("恢复后跟随消息时间",frozen!==await move());
  check("全程无页面错误", errors.length === 0, errors.slice(0, 2).join(" | "));
} catch (e) {
  check("用例自身执行出错", false, String(e?.stack ?? e).slice(0, 300));
} finally {
  await browser.close();
  server.kill();
}
const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL X4 实时 TF：${failed} 项未通过` : `OK X4 实时 TF 全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
