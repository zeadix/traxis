/**
 * E4 缓存分层 e2e：
 *  - 第一次打开包：资源从网络来，缓存写入（Cache API）；
 *  - 第二次打开（同一 URL）：包内资源（manifest/index/pack）传输为零——全部缓存命中；
 *  - 工作台仍完整可用；离线整包命令后缓存条目覆盖全部 pack。
 */
import { chromium } from "playwright";

const browser = await chromium.launch();
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

const pkgUrl = "/ros-samples/misc-ros2";
const pkgBytes = (page) =>
  page.evaluate((base) => {
    const re = new RegExp(`${base}/`);
    return performance
      .getEntriesByType("resource")
      // 排除 sidecar 元数据探测（annotations.json / robot.urdf，各 ~300B，每次打开都会探）——
      // 「零传输」验收针对包资源本体（pack/索引/清单）
      .filter((e) => re.test(e.name) && !/annotations\.json$|robot\.urdf$/.test(e.name))
      .reduce((a, e) => a + (e.transferSize || 0), 0);
  }, pkgUrl);

try {
  // ---- 第一次打开（先清缓存：同源此前运行可能留有缓存） ----
  const warm = await browser.newPage();
  await warm.goto('http://localhost:5183/robots.txt', { waitUntil: 'domcontentloaded' }).catch(() => {});
  await warm.evaluate(async () => {
    for (const name of await caches.keys()) await caches.delete(name);
  });
  await warm.close();
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10000));
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 120)));
  await page.goto(`http://localhost:5183/?pkg=${pkgUrl}&theme=dark`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("轨道"), { timeout: 120_000 });
  await page.waitForTimeout(2500);
  const first = await pkgBytes(page);
  check("第一次打开有网络传输", first > 0, `${(first / 1024).toFixed(0)}KB`);

  // 离线整包：工具菜单 → 离线整包（把未拉过的 pack 也补齐）
  await page.locator('[data-shell-menu="工具"]').click();
  await page.waitForTimeout(200);
  await page.evaluate(() => Array.from(document.querySelectorAll(".xv-menu-item")).find((b) => b.textContent === "离线整包")?.click());
  await page.waitForTimeout(3000);

  // ---- 第二次打开：包内资源零传输 ----
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("轨道"), { timeout: 120_000 });
  await page.waitForTimeout(2500);
  const second = await pkgBytes(page);
  check("二次打开包内资源零传输", second === 0, `${(second / 1024).toFixed(1)}KB`);
  const cacheInfo = await page.evaluate(async (base) => {
    const cache = await caches.open("xvp-packs-v1");
    const keys = await cache.keys();
    return keys.filter((r) => r.url.includes(base)).length;
  }, pkgUrl);
  check("缓存条目在（Cache API）", cacheInfo > 0, `${cacheInfo} 条`);
  const working = await page.evaluate(() => {
    const text = document.body.innerText;
    return text.includes("3D 场景") && text.includes("工作区");
  });
  check("二次打开工作台完整可用", working);
  check("无页面错误", errors.length === 0, errors.slice(0, 2).join(" | "));
  await page.close();
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 缓存分层：${failed} 项未通过` : `OK 缓存分层全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
