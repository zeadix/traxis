/**
 * 缓存层的区间覆盖查询（E4）：精确键没命中时，缓存里已有的区间能盖住就直接切出来，
 * 只有缺的尾巴才走网络。
 *
 *  - 被某个已缓存区间盖住：零网络，字节与整文件相同；
 *  - 跨两块相邻的缓存区间：零网络；
 *  - 开头盖得住、尾巴缺：只取缺的那一段（一次请求），取回后入缓存，再要一次零网络；
 *  - 开头就盖不住：按普通请求走；
 *  - 从前稠密模式整包存下的（原始 URL 键）：区间请求直接从整包里切；
 *  - 不支持 Range 的服务器（带 Range 回了 200）：按整包的键存，之后的区间从整包里切；
 *  - 缓存被清掉后索引是旧的：自动落回网络并重新入缓存；
 *  - 离线整包：指定区间 / 小资源整个存，重复调用幂等；
 *  - 写缓存失败（空间不足 / 条目超过上限）：读取照常、stored=false，离线整包如实报错。
 *
 * 直接驱动页面里的缓存层模块；样本：/ros-samples/misc-ros2.xvp（14KB，开发服支持 Range）。
 */
import { chromium } from "playwright";

const BASE = process.env.APP_URL || "http://localhost:5183";
const FILE = "/ros-samples/misc-ros2.xvp";

const browser = await chromium.launch();
const page = await browser.newPage();
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

/** 样本文件上的 GET 请求（区间头原文）；缓存命中不会产生请求 */
let net = [];
page.on("request", (r) => {
  if (r.method() !== "GET" || new URL(r.url()).pathname !== FILE) return;
  net.push(r.headers()["range"] ?? "(整个)");
});
const take = () => {
  const out = net;
  net = [];
  return out;
};

try {
  await page.goto(`${BASE}/favicon.ico`, { waitUntil: "domcontentloaded" }).catch(() => {});
  // 页面里的辅助：清缓存 / 经缓存层读一个区间并返回字节 / 跑离线整包
  await page.evaluate(() => {
    const w = window;
    w.__t = {
      clear: async () => {
        for (const n of await caches.keys()) await caches.delete(n);
      },
      req: async (file, init) => {
        const m = await import("/src/cacheLayer.ts");
        const r = await m.cachedBytes(file, init);
        if (!r) return { ok: false };
        return { ok: r.ok, status: r.status, stored: r.stored, contentRange: r.contentRange, bytes: Array.from(new Uint8Array(await r.arrayBuffer())) };
      },
      offline: async (spans) => (await import("/src/cacheLayer.ts")).prepareOffline(spans),
      keys: async (file) =>
        (await caches.open("xvp-packs-v1")).keys().then((ks) => ks.map((k) => k.url).filter((u) => new URL(u).pathname === file)),
    };
  });
  const R = (init) => page.evaluate(([f, i]) => window.__t.req(f, i), [FILE, init]);
  const CLEAR = () => page.evaluate(() => window.__t.clear());
  const eq = (got, a, b) => JSON.stringify(got.bytes) === JSON.stringify(ref.slice(a, b + 1));

  // 参照：整文件的字节（不经缓存层）
  const ref = await page.evaluate(async (file) => Array.from(new Uint8Array(await (await fetch(file, { cache: "no-store" })).arrayBuffer())), FILE);

  await CLEAR();
  take();
  let r = await R({ headers: { Range: "bytes=0-9999" } });
  check("首块走网络并入缓存", r.status === 206 && eq(r, 0, 9999) && take().length === 1);

  take();
  r = await R({ headers: { Range: "bytes=100-200" } });
  check("被已缓存区间盖住：零网络、字节相同", r.status === 206 && eq(r, 100, 200) && take().length === 0, `content-range ${r.contentRange}`);

  await R({ headers: { Range: "bytes=10000-13999" } });
  take();
  r = await R({ headers: { Range: "bytes=9900-10100" } });
  check("跨两块相邻的缓存区间：零网络、字节相同", eq(r, 9900, 10100) && take().length === 0);

  // 尾巴缺：只取缺的那一段
  await CLEAR();
  await R({ headers: { Range: "bytes=0-9999" } });
  take();
  r = await R({ headers: { Range: "bytes=9900-10500" } });
  check("开头盖得住、尾巴缺：只取缺的尾巴", eq(r, 9900, 10500) && JSON.stringify(take()) === JSON.stringify(["bytes=10000-10500"]));
  take();
  r = await R({ headers: { Range: "bytes=9900-10500" } });
  check("补过的尾巴入了缓存：再要一次零网络", eq(r, 9900, 10500) && take().length === 0);

  // 开头盖不住：按普通请求走
  take();
  r = await R({ headers: { Range: "bytes=10600-10700" } });
  check("开头盖不住的区间：按普通请求走", eq(r, 10600, 10700) && JSON.stringify(take()) === JSON.stringify(["bytes=10600-10700"]));
  // 前后都有缓存、中间有一段没取过：只取中间的缝
  take();
  r = await R({ headers: { Range: "bytes=10400-10700" } });
  check("前后都有缓存、中间缺一段：只取中间的缝", eq(r, 10400, 10700) && JSON.stringify(take()) === JSON.stringify(["bytes=10501-10599"]));
  take();
  r = await R({ headers: { Range: "bytes=10000-10700" } });
  check("补上之后再要更大的区间：零网络", eq(r, 10000, 10700) && take().length === 0);

  // 开区间 / 后缀区间：只走精确键
  take();
  await R({ headers: { Range: "bytes=14000-" } });
  const openFirst = take().length;
  await R({ headers: { Range: "bytes=14000-" } });
  check("开区间：首次走网络，再要一次命中精确键", openFirst === 1 && take().length === 0);
  await R({ headers: { Range: "bytes=-65536" } });
  take();
  r = await R({ headers: { Range: "bytes=-65536" } });
  const keys = await page.evaluate((f) => window.__t.keys(f), FILE);
  check(
    "后缀区间：有自己的键，不会再被存成整包的键",
    r.status === 206 && eq(r, 0, ref.length - 1) && take().length === 0 && keys.some((u) => u.includes("xv-range=-Infinity-65536")),
    `${keys.length} 个键`,
  );

  // 从前稠密模式整包存下的
  await CLEAR();
  take();
  r = await R(undefined);
  check("整包读取：走网络", r.status === 200 && eq(r, 0, ref.length - 1) && take().length === 1);
  take();
  r = await R({ headers: { Range: "bytes=3000-4000" } });
  check("整包在缓存里：区间直接从整包里切（零网络、字节相同）", r.status === 206 && eq(r, 3000, 4000) && take().length === 0);

  // 不支持 Range 的服务器：带 Range 的请求也回 200 + 整个文件
  await CLEAR();
  await page.route(`**${FILE}`, (route) => route.fulfill({ status: 200, body: Buffer.from(ref), headers: { "content-type": "application/octet-stream" } }));
  take();
  r = await R({ headers: { Range: "bytes=0-99" } });
  const wholeKeys = await page.evaluate((f) => window.__t.keys(f), FILE);
  check(
    "不支持 Range 的服务器：带 Range 的 200 按整包的键存",
    r.status === 200 && eq(r, 0, ref.length - 1) && wholeKeys.length === 1 && !wholeKeys[0].includes("xv-range="),
    `status ${r.status} stored ${r.stored} 键 ${JSON.stringify(wholeKeys)}`,
  );
  take();
  r = await R({ headers: { Range: "bytes=5000-5010" } });
  check("之后的区间从整包里切（零网络）", r.status === 206 && eq(r, 5000, 5010) && take().length === 0);
  await page.unroute(`**${FILE}`);

  // 缓存被清掉：索引还是旧的
  await CLEAR();
  take();
  r = await R({ headers: { Range: "bytes=100-200" } });
  check("缓存被清掉后（索引是旧的）：落回网络并重新入缓存", eq(r, 100, 200) && take().length === 1);
  await R({ headers: { Range: "bytes=120-130" } });
  check("重新入缓存后又能盖住", take().length === 0);

  // 离线整包
  await CLEAR();
  take();
  await page.evaluate((f) => window.__t.offline([{ url: f, range: [4000, 4999] }]), FILE);
  const offlineFirst = take().length;
  await page.evaluate((f) => window.__t.offline([{ url: f, range: [4000, 4999] }]), FILE);
  check("离线整包（指定区间）：首次取回，重复调用幂等", offlineFirst === 1 && take().length === 0);
  take();
  await page.evaluate((f) => window.__t.offline([{ url: f }]), FILE);
  const wholeFirst = take();
  await page.evaluate((f) => window.__t.offline([{ url: f }]), FILE);
  check("离线整包（小资源整个存）：首次整个取回，重复调用幂等", wholeFirst.length === 1 && wholeFirst[0] === "(整个)" && take().length === 0);

  // 写缓存失败
  await CLEAR();
  await page.evaluate(() => {
    window.__t.origPut = Cache.prototype.put;
    Cache.prototype.put = async () => {
      throw new Error("quota");
    };
  });
  r = await R({ headers: { Range: "bytes=0-99" } });
  check("写缓存失败：读取照常、stored=false", r.ok && eq(r, 0, 99) && r.stored === false);
  let offlineErr = "";
  await page.evaluate((f) => window.__t.offline([{ url: f }]), FILE).catch((e) => {
    offlineErr = String(e);
  });
  check("离线整包：写不进缓存时如实报错（原先异常被吞掉，照样显示完成）", /缓存写入失败/.test(offlineErr), offlineErr.slice(0, 70));
  await page.evaluate(() => {
    Cache.prototype.put = window.__t.origPut;
  });
} catch (e) {
  check("用例自身执行出错", false, String(e).slice(0, 200));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 缓存区间覆盖：${failed} 项未通过` : `OK 缓存区间覆盖全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
