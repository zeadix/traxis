/**
 * E2 Range 加载器 e2e：
 *  - 相邻请求合并：同 tag 的近邻区间在一次窗口内只发一次 HTTP 请求，数据切片正确；
 *  - 取消：cancelGroup 后未发出的请求不再产生网络流量，已挂起的以空数据结束；
 *  - 不支持 Range 的资源（200）：标记之后每个请求都拿到整包（上层据此整包装载）；
 *  - 串行：同一资源上有请求在途时，后来的请求等它结束；相邻的并成一发，相隔远的各发各的
 *    （传输量不因合并而膨胀）。
 * 合并/取消逻辑在页面里直接操作 RangeLoader 实例核对。
 */
import { chromium } from "playwright";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

const PACK = "/ros-samples/markers-ros2/tracks/track-000-pack-00000.bin";

try {
  await page.goto("http://localhost:5183/?pkg=/ros-samples/markers-ros2&theme=dark", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("轨道"), { timeout: 120_000 });
  await page.waitForTimeout(1500);

  const shared = await page.evaluate(async () => {
    const {RangeLoader} = await import("/src/rangeLoader.ts");
    const ld = new RangeLoader("");
    let finish;
    const result = new Promise(resolve => { finish = resolve; });
    const span = {path:"camera",from:0,to:65535};
    const attempts = [];
    const read = tag => ld.readShared({...span,tag}, async active => {
      await result;
      if (active()) attempts.push(tag);
      return new Uint8Array([3]);
    });
    const old = read("old"), current = read("current");
    ld.cancelGroup("old");
    const cancelled = await Promise.race([old, new Promise(resolve=>setTimeout(()=>resolve("late"),300))]);
    finish();
    const value = await current;
    return cancelled === null && value?.[0] === 3 && attempts.join() === "current";
  });
  check("跳转立即取消共享页等待，过期的页校验不会再次触发请求", shared);

  // ---- 1+2. 合并与切片正确性 ----
  const merged = await page.evaluate(async (packUrl) => {
    const { RangeLoader } = await import("/src/rangeLoader.ts");
    const ld = new RangeLoader("");
    const a = ld.request("t", packUrl, 0, 99);
    const b = ld.request("t", packUrl, 120, 219);
    const [da, db] = await Promise.all([a, b]);
    const ref = new Uint8Array(await (await fetch(packUrl)).arrayBuffer());
    const okA = da.length === 100 && da.every((v, i) => v === ref[i]);
    const okB = db.length === 100 && db.every((v, i) => v === ref[120 + i]);
    return { requests: ld.getStats().requests, saved: ld.getStats().coalescedSaved, okA, okB };
  }, PACK);
  check("相邻请求合并成一次", merged.requests === 1 && merged.saved === 1, JSON.stringify(merged));
  check("合并后各区间数据正确", merged.okA && merged.okB);

  // ---- 3. 取消：窗口内取消 → 无网络请求、以空数据结束 ----
  const cancelled = await page.evaluate(async (packUrl) => {
    const { RangeLoader } = await import("/src/rangeLoader.ts");
    const ld = new RangeLoader("");
    const p = ld.request("t", packUrl, 0, 999999);
    ld.cancelGroup("t");
    const data = await p;
    return { empty: data.length === 0, requests: ld.getStats().requests };
  }, PACK);
  check("取消后以空数据结束且不发请求", cancelled.empty && cancelled.requests === 0, JSON.stringify(cancelled));

  // ---- 4. 不支持 Range 的资源：首请求拿到 200，之后该 URL 被标记为不支持 Range；
  //      之后的请求不再发 Range，直接拿到整包（上层据此按稠密装载）。
  //      此前是直接拒绝——只有第一个区间的页装得进来，视频出得了首帧、往后每帧「页未装载」----
  const bad = await page.evaluate(async (packUrl) => {
    const { RangeLoader } = await import("/src/rangeLoader.ts");
    const ld = new RangeLoader("");
    // vite dev server 对未知路径回退 index.html（200）——正好用来验证 200 分支
    const first = await ld.request("t", packUrl, 0, 10);
    const marked = !ld.supportsRange(packUrl);
    // 第二个请求要的是 5000-5099（越界区间）：拿到的应是整包本身，而不是切片或空
    const second = await ld.request("t", packUrl, 5000, 5099);
    const ref = new Uint8Array(await (await fetch(packUrl)).arrayBuffer());
    return {
      gotData: first.length === ref.length && first.every((v, i) => v === ref[i]),
      marked,
      whole: second.length === ref.length && second.every((v, i) => v === ref[i]),
      requests: ld.getStats().requests,
    };
  }, PACK.replace(".bin", "-nope.bin"));
  check("200（不支持 Range）被标记，之后的请求直接拿到整包", bad.gotData && bad.marked && bad.whole, JSON.stringify(bad));

  // ---- 5. 同一资源串行：有请求在途时到达的请求先等着，在途结束后（同 tag 的）合并成一发 ----
  //      用 route 把每个请求推迟 300ms，保证 A 还在途时 B、C 已经到了（合并窗 16ms 早就过了）；
  //      在 route 里记下每个请求发出的时刻，断言后一个是在前一个结束之后才发的。
  //      track-000 pack 有 1,898,664 字节：A 取前 900KB（离 B/C 很远），B/C 在 1.5MB 处相邻 400 字节。
  const BIG = "/samples/drive/tracks/track-000-pack-00000.bin";
  const BIG_SPANS = { a: [0, 899_999], b: [1_500_000, 1_500_099], c: [1_500_400, 1_500_499] };
  const sent = [];
  let busyUntil = 0;
  await page.route(`http://localhost:5183${BIG}`, async (route) => {
    const range = route.request().headers()["range"];
    if (!range) return route.continue(); // 参考数据的整包下载不算
    const t = Date.now();
    sent.push({ range, overlapped: t < busyUntil });
    busyUntil = t + 300;
    await new Promise((r) => setTimeout(r, 300));
    await route.continue();
  });
  const serial = await page.evaluate(async ({ packUrl, spans }) => {
    const { RangeLoader } = await import("/src/rangeLoader.ts");
    const ld = new RangeLoader("");
    const a = ld.request("t", packUrl, spans.a[0], spans.a[1]);
    const b = ld.request("t", packUrl, spans.b[0], spans.b[1]); // 离 A 很远：另一组
    const c = ld.request("t", packUrl, spans.c[0], spans.c[1]); // 离 B 近：并入 B 的组
    const [da, db, dc] = await Promise.all([a, b, c]);
    const ref = new Uint8Array(await (await fetch(packUrl)).arrayBuffer());
    const same = (d, off, n) => d.length === n && d.every((v, i) => v === ref[off + i]);
    return {
      requests: ld.getStats().requests,
      okA: same(da, spans.a[0], spans.a[1] - spans.a[0] + 1),
      okB: same(db, spans.b[0], spans.b[1] - spans.b[0] + 1),
      okC: same(dc, spans.c[0], spans.c[1] - spans.c[0] + 1),
    };
  }, { packUrl: BIG, spans: BIG_SPANS });
  await page.unroute(`http://localhost:5183${BIG}`);
  const serialOk =
    serial.requests === 2 && serial.okA && serial.okB && serial.okC && sent.length === 2 && !sent.some((x) => x.overlapped) && /^bytes=1500000-1500499$/.test(sent[1]?.range ?? "");
  check("同一资源串行：在途期间到达的两个请求合并成一发、前一发结束后才发", serialOk, `${JSON.stringify(serial)} 发出顺序 ${JSON.stringify(sent)}`);

  // ---- 5b. 相隔远的区间不并：在途期间到达、彼此离得很远的请求各发各的（抽块概览读的块之间
  //      隔着整块，并成一发会把中间不要的字节也拉回来）；仍然前一发结束后才发下一发 ----
  //      换一条前面没碰过的 pack（track-005 有 4,083,210 字节）；合并阈值 COALESCE_GAP = 64KB，
  //      区间至少要隔 64KB 才不会并成一发
  const APART = "/samples/drive/tracks/track-005-pack-00000.bin";
  const apartSpans = [[0, 99], [300_000, 300_099], [600_000, 600_099]];
  const sentApart = [];
  let busyApart = 0;
  await page.route(`http://localhost:5183${APART}`, async (route) => {
    const range = route.request().headers()["range"];
    if (!range) return route.continue();
    const t = Date.now();
    sentApart.push({ range, overlapped: t < busyApart });
    busyApart = t + 200;
    await new Promise((r) => setTimeout(r, 200));
    await route.continue();
  });
  const apart = await page.evaluate(
    async ({ packUrl, spans }) => {
      const { RangeLoader } = await import("/src/rangeLoader.ts");
      const ld = new RangeLoader("");
      const data = await Promise.all(spans.map(([a, b]) => ld.request("t", packUrl, a, b)));
      const ref = new Uint8Array(await (await fetch(packUrl)).arrayBuffer());
      return { requests: ld.getStats().requests, ok: data.every((d, i) => d.length === 100 && d.every((v, j) => v === ref[spans[i][0] + j])) };
    },
    { packUrl: APART, spans: apartSpans },
  );
  await page.unroute(`http://localhost:5183${APART}`);
  const apartOk =
    apart.requests === 3 &&
    apart.ok &&
    sentApart.length === 3 &&
    !sentApart.some((x) => x.overlapped) &&
    sentApart.every((x, i) => x.range === `bytes=${apartSpans[i][0]}-${apartSpans[i][1]}`);
  check("相隔远的区间不并成一发：三个各发各的、依次发出、数据正确", apartOk, `${JSON.stringify(apart)} 发出顺序 ${JSON.stringify(sentApart)}`);

  // ---- 5c. 取消在途的请求：abort 之后管道立刻让出来，排在后面的下一发不用等它传完（N2 让路的前提）。
  //      这以前做不到：发出去的组从 groups 里摘掉了，cancelGroup 找不着，seek 换目标只能等旧请求传完。
  //      用 route 把每个请求推迟 400ms；A 在途时取消它，看排队的 B 多久发出。
  //      用前面没碰过的区间（离 5b 的三段都远，且彼此隔 500KB > 64KB 合并阈值，缓存拼不出来）。
  const YIELD = [
    [1_000_000, 1_000_099],
    [1_500_000, 1_500_099],
  ];
  const yieldSent = [];
  await page.route(`http://localhost:5183${APART}`, async (route) => {
    const range = route.request().headers()["range"];
    if (!range) return route.continue(); // 参考数据的整包下载不算
    yieldSent.push({ range, t: Date.now() });
    await new Promise((r) => setTimeout(r, 400));
    await route.continue().catch(() => {});
  });
  const yielded = await page.evaluate(
    async ({ packUrl, spans }) => {
      const { RangeLoader } = await import("/src/rangeLoader.ts");
      const ld = new RangeLoader("");
      const t0 = Date.now();
      const a = ld.request("old", packUrl, spans[0][0], spans[0][1]);
      await new Promise((r) => setTimeout(r, 100)); // 合并窗 16ms 早就过了：A 已经在途
      const busy = ld.inflight(packUrl);
      const b = ld.request("new", packUrl, spans[1][0], spans[1][1]); // 离 A 很远：另一组，排在 A 后面
      const cancelled = ld.cancelWhere((g) => g.tag === "old");
      const da = await a;
      const aDone = Date.now() - t0;
      await new Promise((r) => setTimeout(r, 30)); // B 已经发出：现在在途的是它
      const nowBusy = ld.inflight(packUrl)?.tag ?? null;
      let idleAt = -1;
      void ld.waitIdle(packUrl).then(() => {
        idleAt = Date.now() - t0;
      });
      const db = await b;
      const bDone = Date.now() - t0;
      await new Promise((r) => setTimeout(r, 0));
      const ref = new Uint8Array(await (await fetch(packUrl)).arrayBuffer());
      const same = (d, off) => d.length === 100 && d.every((v, i) => v === ref[off + i]);
      return { busy, cancelled, aEmpty: da.length === 0, aDone, bDone, idleAt, nowBusy, bOk: same(db, spans[1][0]), idleNow: ld.inflight(packUrl) };
    },
    { packUrl: APART, spans: YIELD },
  );
  await page.unroute(`http://localhost:5183${APART}`);
  const yieldOk =
    yielded.busy?.tag === "old" &&
    yielded.busy.from === YIELD[0][0] &&
    yielded.busy.to === YIELD[0][1] &&
    yielded.cancelled === 1 &&
    yielded.aEmpty &&
    yielded.aDone < 300 &&
    yielded.bOk &&
    yieldSent.length === 2 &&
    yieldSent[1].t - yieldSent[0].t < 300 &&
    yielded.nowBusy === "new" &&
    Math.abs(yielded.idleAt - yielded.bDone) < 50 &&
    yielded.idleNow === null;
  check("取消在途的请求：立刻以空数据结束、管道让给排队的下一发、waitIdle 等到在途的请求结束", yieldOk, `${JSON.stringify(yielded)} 发出间隔 ${yieldSent.length === 2 ? yieldSent[1].t - yieldSent[0].t : "-"}ms`);

  // ---- 6. 真实 pack 的 206 数据正确性（Range 头在 dev server 上生效） ----
  const range206 = await page.evaluate(async (packUrl) => {
    const resp = await fetch(packUrl, { headers: { Range: "bytes=10-19" } });
    const body = new Uint8Array(await resp.arrayBuffer());
    const ref = new Uint8Array(await (await fetch(packUrl)).arrayBuffer());
    return { status: resp.status, ok: resp.status === 206 && body.length === 10 && body.every((v, i) => v === ref[10 + i]) };
  }, PACK);
  check("dev server 支持 Range 且数据正确", range206.status === 206 && range206.ok, JSON.stringify(range206));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL Range 加载器：${failed} 项未通过` : `OK Range 加载器全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
