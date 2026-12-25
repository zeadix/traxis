/**
 * C5 空状态与主题 e2e：
 *  - 无数据源（打开失败的包）时保留出错信息和空工作区，可从启动页选择示例；
 *  - 主题跟随系统（清掉偏好后 matchMedia 决定 light/dark）；
 *  - 图像面板未绑定时显示引导文字。
 */
import { chromium } from "playwright";

const browser = await chromium.launch();
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

try {
  // ---- 1. 打开一个不存在的包，验证报错与恢复路径 ----
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 120)));
  await page.goto("http://localhost:5183/?pkg=/no-such-pkg.xvp&theme=light", { waitUntil: "domcontentloaded" });
  await page.locator(".xv-neterror").waitFor();
  const blank = page.locator(".xv-blank-workspace");
  await blank.waitFor();
  check("无效地址打开空工作区", await page.locator("dialog[data-launch]").count() === 0);
  await blank.getByRole("button",{name:"浏览示例"}).click();
  await page.locator('[data-sample-id="misc-ros2"]').click();
  await page.locator("[data-panel-id]").first().waitFor();
  check("示例加载后清理错误和空状态", await page.locator(".xv-neterror,.xv-blank-workspace").count() === 0);
  check("无页面错误", errors.length === 0);
  await page.close();

  // ---- 2. 主题跟随系统 ----
  const ctx = await browser.newContext({ colorScheme: "dark" });
  const pdark = await ctx.newPage();
  await pdark.goto("http://localhost:5183/?pkg=/samples/drive", { waitUntil: "domcontentloaded" });
  await pdark.evaluate(() => localStorage.removeItem("xv-theme"));
  await pdark.reload({ waitUntil: "domcontentloaded" });
  await pdark.waitForTimeout(1200);
  const darkTheme = await pdark.evaluate(() => document.documentElement.dataset.theme);
  check("系统偏好深色 → dark", darkTheme === "dark", darkTheme);
  await ctx.close();

  const ctx2 = await browser.newContext({ colorScheme: "light" });
  const plight = await ctx2.newPage();
  await plight.goto("http://localhost:5183/?pkg=/samples/drive", { waitUntil: "domcontentloaded" });
  await plight.evaluate(() => localStorage.removeItem("xv-theme"));
  await plight.reload({ waitUntil: "domcontentloaded" });
  await plight.waitForTimeout(1200);
  const lightTheme = await plight.evaluate(() => document.documentElement.dataset.theme);
  check("系统偏好浅色 → light", lightTheme === "light", lightTheme);
  // 显式偏好仍然优先：存了 dark 就用 dark（即便系统是 light）
  await plight.evaluate(() => localStorage.setItem("xv-theme", "dark"));
  await plight.reload({ waitUntil: "domcontentloaded" });
  await plight.waitForTimeout(1200);
  const override = await plight.evaluate(() => document.documentElement.dataset.theme);
  check("显式偏好优先于系统", override === "dark", override);
  await ctx2.close();

  // ---- 3. 图像面板空状态引导 ----
  // 图像面板要露出来：随包布局把它收进标签组，这里强制默认规则布局
  const p3 = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  await p3.goto("http://localhost:5183/?pkg=/samples/drive&theme=light&layout=default", { waitUntil: "domcontentloaded" });
  await p3.evaluate(() => localStorage.clear());
  await p3.reload({ waitUntil: "domcontentloaded" });
  await p3.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  const imagePanel = p3.locator('[data-panel-type="image"]').first();
  await imagePanel.locator("[data-image-channel]").selectOption("");
  await imagePanel.getByText(/等待图像…/).waitFor();
  check("图像面板空状态指向面板配置", (await imagePanel.innerText()).includes("面板配置"));
  await p3.close();
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 空状态与主题：${failed} 项未通过` : `OK 空状态与主题全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
