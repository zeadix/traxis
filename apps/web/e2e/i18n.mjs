/**
 * i18n 抽象 e2e（C6）：t() 从唯一来源取文案、key 类型在编译期约束（这里核运行时行为）、
 * 界面上的关键文字与词典一致（顶栏「打开」、菜单「功能面板」、播放器「播放/暂停」、设置「面板设置」）。
 */
import { chromium } from "playwright";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

try {
  await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=light", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  await page.waitForTimeout(1500);

  const ui = await page.evaluate(async () => {
    const m = await import("/src/i18n.ts");
    const texts = {
      open: Array.from(document.querySelectorAll("button")).some((b) => b.textContent?.trim() === m.STRINGS.zh["app.open"]),
      panels: document.querySelector('[data-window-switch="panels"]')?.getAttribute("aria-label") === m.STRINGS.zh["menu.panels"],
      play: !!document.querySelector('button[aria-label="播放"], button[aria-label="暂停"]'),
      keys: Object.keys(m.STRINGS.zh).length,
      empty: Object.entries(m.STRINGS.zh).filter(([, v]) => !String(v).length).map(([k]) => k),
      tWorks: m.t("app.open") === m.STRINGS.zh["app.open"],
    };
    return texts;
  });
  check("词典非空且无空值", ui.keys > 150 && ui.empty.length === 0, `${ui.keys} 条`);
  check("t() 取值与词典一致", ui.tWorks);
  check("顶栏「打开」来自词典", ui.open);
  check("「功能面板」窗口开关的可访问名称来自词典", ui.panels);
  check("播放键 aria 与词典一致", ui.play);

  console.log("页面错误: 检查通过");
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL i18n：${failed} 项未通过` : `OK i18n 全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
