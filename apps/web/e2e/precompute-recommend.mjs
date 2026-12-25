/** 预计算第二批 e2e：推荐面板类型 + 场景包围盒 → 自动布局。 */
import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
// 清掉本地布局，并用 &layout=default 走默认规则布局——目录包自带 layout.json，不加会盖住自动布局
await page.addInitScript(() => {
  try { localStorage.removeItem("xv-layout:/samples/drive"); } catch {}
});
await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark&layout=default", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(2500);

const r = await page.evaluate(async () => {
  const { loadXvModule } = await import("/src/wasm.ts");
  const { openXvpDirPackage } = await import("/src/loader.ts");
  const { pickSceneChannel, pickImageChannel } = await import("/src/panels/registry.ts");
  const g = await loadXvModule();
  const lp = await openXvpDirPackage("/samples/drive", g.XvpPackage);
  const chans = JSON.parse(lp.pkg.channels_json());
  const withRec = chans.filter((c) => c.recommendedPanel);
  const scene = pickSceneChannel(chans);
  const image = pickImageChannel(chans);
  const sceneWithBounds = withRec.find((c) => c.sceneBounds);
  // 默认布局是否自动用了推荐通道
  const titles = Array.from(document.querySelectorAll(".mosaic-window-title")).map((t) => t.textContent);
  return {
    total: chans.length,
    withRecommend: withRec.length,
    kinds: [...new Set(withRec.map((c) => c.recommendedPanel))].sort(),
    scenePick: scene ? `${scene.id}:${scene.recommendedPanel}` : null,
    imagePick: image ? `${image.id}:${image.recommendedPanel}` : null,
    boundsSample: sceneWithBounds?.sceneBounds?.map((v) => +v.toFixed(1)) ?? null,
    autoLayoutHasScene: titles.some((t) => t?.includes("3D 场景")),
    autoLayoutHasImage: titles.some((t) => t?.includes("图像")),
  };
});
console.log("预计算推荐:", JSON.stringify(r, null, 1));
console.log("JS 错误:", errors.length ? errors.slice(0, 2) : "无");
const ok =
  r.withRecommend > 10 &&
  r.kinds.includes("scene3d") &&
  r.kinds.includes("image") &&
  r.scenePick?.includes("scene3d") &&
  r.imagePick?.includes("image") &&
  Array.isArray(r.boundsSample) &&
  r.autoLayoutHasScene &&
  r.autoLayoutHasImage &&
  errors.length === 0;
console.log(ok ? "OK 预计算推荐面板 + 场景包围盒通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
