/**
 * X5.2 URL 参数规范 e2e：逐个锁定公开参数的行为。
 *  公开（规范文档化）：pkg / t / layout / theme / skin / lang / sparse / ext / src?（暂无）
 *  调试（文档标注为内部）：worker / renderer / videoBudgetMB / layout=default
 */
import { chromium } from "playwright";
const BASE = process.env.XV_BASE ?? "http://localhost:5183";
const browser = await chromium.launch();
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 120)));

try {
  // pkg：包加载
  await page.goto(`${BASE}/?pkg=/samples/drive`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), null, { timeout: 120_000 });
  check("pkg：包加载", true);
  // lang=en：界面语言（换页验证，参数优先于本地偏好）
  const p1b = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await p1b.goto(`${BASE}/?pkg=/samples/drive&lang=en`, { waitUntil: "domcontentloaded" });
  await p1b.waitForFunction(() => document.body.innerText.includes("Camera 0"), null, { timeout: 120_000 });
  const en = await p1b.evaluate(() => {
    const btns = Array.from(document.querySelectorAll("button")).map((b) => b.textContent ?? "");
    return btns.includes("Open") && !btns.includes("打开");
  });
  check("lang=en：界面切英文", en, "");
  await p1b.close();
  await page.close();

  // theme=dark + skin
  const p2 = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await p2.goto(`${BASE}/?pkg=/samples/drive&theme=dark&skin=cockpit`, { waitUntil: "domcontentloaded" });
  await p2.waitForFunction(() => document.body.innerText.includes("视频轨"), null, { timeout: 120_000 });
  const skin = await p2.evaluate(() => ({ theme: document.documentElement.dataset.theme, skin: document.documentElement.dataset.skin }));
  check("theme=dark & skin=cockpit：双轴生效", skin.theme === "dark" && skin.skin === "cockpit", JSON.stringify(skin));
  await p2.close();

  // t=：深链定位
  const p3 = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await p3.goto(`${BASE}/?pkg=/samples/drive&t=10`, { waitUntil: "domcontentloaded" });
  await p3.waitForFunction(() => document.body.innerText.includes("视频轨"), null, { timeout: 120_000 });
  await p3.waitForTimeout(800);
  const t = await p3.evaluate(() => document.querySelector(".xv-player__time")?.textContent ?? "");
  check("t=10：打开即定位 10s", /^10\.00s/.test(t.trim()), t);
  await p3.close();

  // layout=default：强制默认规则布局
  const p4 = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  await p4.goto(`${BASE}/?pkg=/samples/drive&layout=default`, { waitUntil: "domcontentloaded" });
  await p4.waitForFunction(() => document.body.innerText.includes("视频轨"), null, { timeout: 120_000 });
  await p4.waitForTimeout(1200);
  const titles = await p4.evaluate(() => [...new Set(Array.from(document.querySelectorAll(".mosaic-window-title")).map((x) => x.textContent))]);
  check("layout=default：默认规则布局（相机 + 3D + Plot）", titles.some((x) => x === "相机 0") && titles.some((x) => x?.includes("3D 场景")) && titles.some((x) => x === "曲线图"), titles.join("、"));
  await p4.close();

  // sparse=0：关按块取数（调试参数：行为可观察——整包装载后 pack 全 loaded）
  const p5 = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await p5.goto(`${BASE}/?pkg=/samples/drive&sparse=0`, { waitUntil: "domcontentloaded" });
  await p5.waitForFunction(() => document.body.innerText.includes("视频轨"), null, { timeout: 120_000 });
  // 稠密模式的可观察结果：所有用到的 pack 整包驻留（resident == total）；
  // 稀疏开启时视频只拉 GOP 页（resident < total）
  let dense = false;
  let detail = "";
  for (let i = 0; i < 40 && !dense; i++) {
    await p5.waitForTimeout(500);
    const r = await p5.evaluate(() => {
      const pkg = window.__xvPkg;
      if (!pkg) return null;
      const paths = JSON.parse(pkg.pack_paths_json());
      const resident = paths.reduce((a, x) => a + pkg.pack_resident_bytes(x), 0);
      const total = paths.reduce((a, x) => {
        const info = JSON.parse(pkg.sparse_pack_info(x));
        return a + (info.totalLen || pkg.pack_resident_bytes(x));
      }, 0);
      return { resident, total };
    });
    if (r) {
      detail = `${r.resident}/${r.total}`;
      dense = r.resident > 0 && r.resident >= r.total;
    }
  }
  check("sparse=0：整包装载（调试参数）", dense, detail);
  await p5.close();

  // ext=：扩展加载（X1 已有专测 x4 里验证过 ?ext= 的行为，这里只锁参数被接受）
  const p6 = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await p6.goto(`${BASE}/?theme=dark`, { waitUntil: "domcontentloaded" });
  await p6.waitForTimeout(1200);
  const extBefore = await p6.evaluate(() => window.__xvExt.list().length);
  check("ext=：参数由 X1 的 e2e 锁定（此处确认钩子存在）", typeof extBefore === "number", `installed=${extBefore}`);
  await p6.close();
} catch (e) {
  check("用例自身执行出错", false, String(e?.stack ?? e).slice(0, 300));
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL X5.2 URL 参数：${failed} 项未通过` : `OK X5.2 URL 参数全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
