/**
 * V3 Markdown 面板 e2e：菜单开面板 → 设置里写 Markdown → 渲染出标题/列表/代码块；
 * 随布局保存（换页重开仍在）。
 */
import { chromium } from "playwright";
const BASE = process.env.XV_BASE ?? "http://localhost:5183";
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
  await page.goto(`${BASE}/?pkg=/samples/drive&theme=dark`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), null, { timeout: 120_000 });
  await page.waitForTimeout(1200);

  // 开面板
  await page.locator('[data-window-switch="panels"]').click();
  await page.waitForTimeout(250);
  await page.locator('[data-rail-type="markdown"]').click();
  await page.waitForTimeout(900);
  const panelId = await page.evaluate(() => {
    const el = Array.from(document.querySelectorAll("[data-panel-type=markdown]"))[0];
    return el?.getAttribute("data-panel-id") ?? null;
  });
  check("菜单里有 Markdown 面板并打开", !!panelId, panelId ?? "");

  // 写 Markdown（面板内自带编辑框）
  const md = "# 轮班手册\n\n1. 看 Plot 速度\n2. 回看 3D 场景\n\n- **注意**：先暂停\n- `seq` 波动属正常\n";
  await page.evaluate((id) => {
    const el = document.querySelector(`[data-panel-id="${id}"] textarea`);
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
    setter.call(el, "");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, panelId);
  await page.evaluate(([id, text]) => {
    const el = document.querySelector(`[data-panel-id="${id}"] textarea`);
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
    setter.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, [panelId, md]);
  await page.waitForTimeout(800);
  const html = await page.evaluate((id) => document.querySelector(`[data-panel-id="${id}"] .xv-markdown`)?.innerHTML ?? "", panelId);
  check("渲染出标题（h2）与有序列表", html.includes("<h2>") && html.includes("<ol>"), html.slice(0, 120));
  check("行内样式与代码样式渲染", html.includes("<strong>") && html.includes("<code>"), "");
  // 危险 HTML 被转义
  await page.evaluate(([id, text]) => {
    const el = document.querySelector(`[data-panel-id="${id}"] textarea`);
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
    setter.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, [panelId, "<img src=x onerror=window.__pwn=1>"]);
  await page.waitForTimeout(500);
  const pwn = await page.evaluate(() => (window).__pwn ?? false);
  check("HTML 注入被转义（onerror 不执行）", !pwn, "");

  // 随布局保存：刷新后内容仍在
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), null, { timeout: 120_000 });
  await page.waitForTimeout(1500);
  const still = await page.evaluate((id) => document.querySelector(`[data-panel-id="${id}"] textarea`)?.value ?? "", panelId);
  check("Markdown 随布局保存（刷新后仍在）", still.includes("onerror"), "");

  check("全程无页面错误", errors.length === 0, errors.slice(0, 2).join(" | "));
} catch (e) {
  check("用例自身执行出错", false, String(e?.stack ?? e).slice(0, 300));
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL V3 Markdown 面板：${failed} 项未通过` : `OK V3 Markdown 面板全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
