/**
 * 四种内置皮肤 × 明暗 × 工作台、设置、命令面板、日志和 TF 窗口。
 * 仅使用合成样例 /samples/drive，禁止使用真实录制。
 * 用法：启动 5183 开发服务后执行 pnpm shots。XV_SHOTS_DIR 可指定本地验收目录。
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { skinIds } from "../e2e/lib/skins.mjs";

const OUT = process.env.XV_SHOTS_DIR ?? fileURLToPath(new URL("../../../docs/design/shots/u9/", import.meta.url));
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
try {
  for (const skin of skinIds) for (const theme of ["light", "dark"]) {
    // 每组使用独立上下文。日志面板和 TF 窗口的位置会自动持久化。
    const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
    const combo = `${skin}-${theme}`;
    const shot = async (view, locator) => {
      await locator.first().waitFor();
      await page.mouse.move(0, 0);
      await page.screenshot({ path: join(OUT, `${combo}-${view}.png`), animations: "disabled" });
    };
    const library = async () => {
      if (!await page.locator("[data-panel-dock]").isVisible()) {
        await page.locator('[data-window-switch="panels"]').click();
      }
    };

    await page.goto(`http://localhost:5183/?pkg=/samples/drive&lang=zh&skin=${skin}&theme=${theme}`);
    await page.locator(`html[data-skin="${skin}"][data-theme="${theme}"]`).waitFor();
    await shot("workbench", page.locator("canvas.xv-scene-canvas"));
    await page.locator(".xv-look-toggle").click();
    await shot("settings", page.locator("#xv-app-settings"));
    await page.locator(".xv-look-toggle").click();
    await page.keyboard.press("Control+k");
    await shot("palette", page.locator(".xv-palette__input"));
    await page.keyboard.press("Escape");

    const log = page.locator('[data-panel-type="log"]');
    if (!await log.first().isVisible()) {
      await library();
      await page.locator('[data-rail-type="log"]').click();
    }
    await shot("log", log);
    await library();
    await page.locator('[data-panel-tool="tf"]').click();
    await shot("tf", page.locator(".xv-tf-tree"));
    await page.close();
    console.log("shots", combo);
  }
} finally {
  await browser.close();
}
console.log(`OK 截图完成 → ${OUT}`);
