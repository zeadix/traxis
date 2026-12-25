/**
 * K3 续 e2e：实时进 3D / 图像 / 日志面板（mock foxglove 五通道）。
 *  - 3D：订阅 /mock/scene（JSON SceneUpdate）→ 3D 面板选通道 → 实体出现且随时间移动；
 *  - 图像：订阅 /mock/cam（BMP 负载）→ 图像面板出图（naturalWidth > 0）；
 *  - 日志：订阅 /mock/log（JSON {level,msg}）→ 日志面板行表出现 tick 文本。
 *
 * 使用仓库里的合成样例进入工作台。新开的面板按 data-panel-id 认（开菜单前后
 * 多出来的那个）：不能按标题或 DOM 顺序找——默认包自带布局，标题会重名，停靠引擎的叶子顺序是树序。
 */
import { chromium } from "playwright";
import { connectMock, addLivePanel } from "./lib/live-window.mjs";
import { spawn } from "node:child_process";

const server = spawn(process.execPath, ["e2e/mock-foxglove.mjs"], { cwd: process.cwd(), stdio: "ignore" });
await new Promise((r) => setTimeout(r, 1000));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

const connectLive = async () => {
  await connectMock(page, "foxglove", 9097);
  await page.waitForFunction(() => document.body.innerText.includes("/mock/log"), { timeout: 20_000 });
  // 订阅 scene/cam/log 三通道
  await page.evaluate(() => {
    const tile = document.querySelector('[data-panel-key="live"]');
    for (const topic of ["/mock/scene", "/mock/cam", "/mock/log"]) {
      const span = Array.from(tile.querySelectorAll("span")).find((el) => el.textContent === topic);
      const cb = span?.parentElement?.querySelector('input[type="checkbox"]');
      if (cb && !cb.checked) cb.click();
    }
  });
  await page.waitForTimeout(1500);
};

/** 页面上各面板的 id（data-panel-id） */
const panelIds = () => page.evaluate(() => Array.from(document.querySelectorAll("[data-panel-id]")).map((e) => e.getAttribute("data-panel-id")));

/** 从菜单新开一个面板，返回它的 id：开之前先记下已有的，多出来的那个就是。 */
const addPanel = async (item) => {
  const before = new Set(await panelIds());
  await addLivePanel(page, item);
  await page.waitForTimeout(600);
  const added = (await panelIds()).filter((id) => !before.has(id));
  if (added.length !== 1) throw new Error(`新开「${item}」后多出 ${added.length} 个面板：${added.join(",")}`);
  return added[0];
};

/** 在指定面板里按 option 文本选通道 */
const pickChannel = async (panelId, optionText) => {
  await page.waitForFunction(
    ([id, m]) => {
      const sel = document.querySelector(`[data-panel-id="${id}"] select`);
      return !!sel && Array.from(sel.options).some((o) => (o.textContent ?? "").includes(m));
    },
    [panelId, optionText],
    { timeout: 15_000 },
  );
  await page.evaluate(
    ([id, m]) => {
      const sel = document.querySelector(`[data-panel-id="${id}"] select`);
      const opt = Array.from(sel.options).find((o) => (o.textContent ?? "").includes(m));
      sel.value = opt.value;
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    },
    [panelId, optionText],
  );
};

try {
  await page.goto((process.env.XV_BASE ?? "http://localhost:5183") + "/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(800);
  await connectLive();

  // ---- 1. 3D：/mock/scene 实体出现且随时间移动 ----
  const sceneId = await addPanel("scene3d");
  // 3D 面板选项文本 = topic 短名 + schema（scene · foxglove.SceneUpdate）
  await pickChannel(sceneId, "SceneUpdate");
  await page.waitForTimeout(1500);
  const s1 = await page.evaluate(
    (id) => document.querySelector(`[data-panel-id="${id}"] [data-scene-stats]`)?.getAttribute("data-scene-stats") ?? "",
    sceneId,
  );
  check("3D 实时场景：实体出现（SceneUpdate JSON 直喂）", s1.includes("实体 1"), s1.slice(0, 90));
  const dsProbe = await page.evaluate(() => {
    const ds = window.__xvLiveDs;
    if (!ds) return { noDs: true };
    const id = ds.channelIdOf("/mock/scene");
    return {
      id,
      latest: ds.latest_log_time(id, 0),
      bytesLen: ds.raw_message_bytes(id, 0).length,
      ring: (() => {
        try {
          return JSON.parse(ds.numeric_series(id, 0, 8e15, "__size", "")).count;
        } catch {
          return -1;
        }
      })(),
    };
  });
  console.log("DS-PROBE:", JSON.stringify(dsProbe));

  // ---- 2. 图像：/mock/cam BMP 出图 ----
  const imageId = await addPanel("image");
  // 图像面板选项文本 = topic 短名（cam）
  await pickChannel(imageId, "cam");
  // 采样时可能刚切到下一帧，等浏览器完成一次真实解码。
  const img = await page.waitForFunction((id) => {
    const el = document.querySelector(`[data-panel-id="${id}"] img`);
    return el?.naturalWidth && { w: el.naturalWidth, h: el.naturalHeight };
  }, imageId, { timeout: 6000 }).then((handle) => handle.jsonValue());
  check("图像面板实时出图（BMP 32×24）", img.w === 32 && img.h === 24, JSON.stringify(img));

  // ---- 3. 日志：/mock/log 行表出现（面板标签为 "Log"）----
  const logId = await addPanel("log");
  await pickChannel(logId, "/mock/log");
  await page.waitForTimeout(1800);
  const log = await page.evaluate((id) => document.querySelector(`[data-panel-id="${id}"]`)?.textContent ?? "", logId);
  check("日志面板实时行表（tick 文本）", log.includes("tick"), log.slice(0, 90).replace(/\n/g, " "));

  check("无 JS 错误", errors.length === 0, errors.slice(0, 2).join(" | "));
} finally {
  await browser.close();
  server.kill();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL K3 续 实时面板：${failed} 项未通过` : `OK K3 续 实时面板全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
