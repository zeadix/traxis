/**
 * 播放性能测量（诊断脚本 diag-play-perf 与门禁 perf-gate 共用，避免两处测量代码漂移）。
 *
 * 做法：给 wasm 包方法 / 场景存储 / Canvas 调用 / JSON.parse 打只读计时补丁，
 * 用 rAF 记录帧间隔，用 Long Animation Frames API 记录长帧及其触发来源。
 * 补丁只包一层计时，不改变被测行为；安装后会自检原生调用没被破坏。
 */

/** 用布局文件（localStorage 里 "xv-layout:<pkgUrl>" 的同一份 JSON）拼出查看器地址。 */
export function buildUrl({ base, pkg, layoutFile }) {
  let url = `${base}/?pkg=${encodeURIComponent(pkg)}`;
  if (layoutFile) {
    const b64 = Buffer.from(readFile(layoutFile), "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    url += `&layout=${encodeURIComponent(b64)}`;
  }
  return url;
}

import fs from "node:fs";
const readFile = (p) => fs.readFileSync(p, "utf8");

/** 打开包，等到数据源就绪并留出首帧与按需 pack 加载的时间。 */
export async function openScene(page, { base, pkg, layoutFile, settleMs = 15000 }) {
  await page.goto(buildUrl({ base, pkg, layoutFile }), { waitUntil: "domcontentloaded" });
  await page
    .waitForFunction((p) => document.body.innerText.includes(`包 ${p.split("/").filter(Boolean).pop()}`), pkg, { timeout: 180000 })
    .catch(() => {});
  await page.waitForTimeout(settleMs);
  return page.evaluate(() => ({
    backend: document.querySelector("[data-scene-backend]")?.getAttribute("data-scene-backend") ?? null,
    scene: document.querySelector("[data-scene-stats]")?.getAttribute("data-scene-stats")?.match(/^实体 \d+ · \d+ 通道/)?.[0] ?? "(无 3D 面板)",
    sceneRaw: (document.querySelector("[data-scene-stats]")?.getAttribute("data-scene-stats") ?? "").slice(0, 80),
    tiles: [...new Set(Array.from(document.querySelectorAll(".mosaic-window-title")).map((t) => t.textContent?.trim().slice(0, 30)))]
      .filter((t) => t && t !== "工作区")
      .join(" | "),
  }));
}

/** 安装采样器。返回 { ok, err, loaf }；loaf 表示浏览器是否支持 Long Animation Frames API。 */
export async function installSampler(page) {
  return page.evaluate(async () => {
    const S = (window.__xvPerf = { on: true, raf: [], loaf: [], canvas: {}, wm: {}, st: {}, trace: [], traceCount: {}, jp: { n: 0, ms: 0 } });
    const loafSupported = PerformanceObserver.supportedEntryTypes.includes("long-animation-frame");
    // 原生方法解构后裸调用会抛 Illegal invocation，必须绑定
    const now = performance.now.bind(performance);
    const loop = (t) => {
      if (!S.on) return;
      S.raf.push(t);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    if (loafSupported) {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          S.loaf.push({ dur: e.duration, scripts: (e.scripts ?? []).map((s) => ({ dur: s.duration, inv: s.invoker })) });
        }
      }).observe({ type: "long-animation-frame", buffered: false });
    }

    const short = (l) => l.trim().replace(/https?:\/\/[^/]+/, "").replace(/[?&](v|t)=[\w]+/, "").slice(0, 92);
    // 调用上下文：应用层最内层帧（Vite 转译后的行号）
    const caller = () => new Error().stack.split("\n").slice(3, 30).map(short).find((l) => l.includes("/src/")) ?? "";
    let wrapped = 0;
    const wrapProto = (proto, bucket, label) => {
      for (const name of Object.getOwnPropertyNames(proto)) {
        const d = Object.getOwnPropertyDescriptor(proto, name);
        if (!d || typeof d.value !== "function") continue;
        const orig = d.value;
        const w = function (...a) {
          const t0 = now();
          try {
            return orig.apply(this, a);
          } finally {
            const ms = now() - t0;
            const c = (S[bucket][name] ??= { n: 0, ms: 0, caller: "" });
            c.n++;
            c.ms += ms;
            // 只给最慢的几次调用记上下文（抓栈本身有开销）
            if (ms >= 3 && (S.traceCount[`${label}.${name}`] ?? 0) < 2) {
              S.traceCount[`${label}.${name}`] = (S.traceCount[`${label}.${name}`] ?? 0) + 1;
              c.caller = caller();
              S.trace.push({ name: `${label}.${name}`, ms: +ms.toFixed(1), caller: c.caller });
            }
          }
        };
        Object.defineProperty(proto, name, { ...d, value: w });
        wrapped++;
      }
    };
    const P = CanvasRenderingContext2D.prototype;
    for (const name of ["fillText", "stroke", "fill", "fillRect", "strokeText", "drawImage", "clearRect", "arc"]) {
      const d = Object.getOwnPropertyDescriptor(P, name);
      if (!d || typeof d.value !== "function") continue;
      const orig = d.value;
      const w = function (...a) {
        const t0 = now();
        try {
          return orig.apply(this, a);
        } finally {
          const c = (S.canvas[name] ??= { n: 0, ms: 0 });
          c.n++;
          c.ms += now() - t0;
        }
      };
      Object.defineProperty(P, name, { ...d, value: w });
    }
    const op = JSON.parse;
    const wp = function (...a) {
      const t0 = now();
      try {
        return op.apply(this, a);
      } finally {
        S.jp.n++;
        S.jp.ms += now() - t0;
      }
    };
    JSON.parse = wp;
    // Playwright 会改写函数体里的 import(，这里用间接构造的导入函数拿同一个模块实例
    const imp = (0, eval)("u => import(u)");
    const loaded = performance.getEntriesByType("resource").map((e) => e.name);
    const urlOf = (re, fallback) => loaded.find((u) => re.test(u)) ?? fallback;
    const wasmUrl = urlOf(/\/src\/wasm-pkg\/xv_wasm\.js/, "/src/wasm-pkg/xv_wasm.js");
    const storeUrl = urlOf(/\/src\/scene\/store\.ts/, "/src/scene/store.ts");
    wrapProto((await imp(wasmUrl)).XvpPackage.prototype, "wm", "pkg");
    wrapProto((await imp(storeUrl)).EntityStore.prototype, "st", "store");
    // 自检：补丁不能破坏原生调用
    try {
      if (JSON.parse('{"a":[1,2,3]}').a.length !== 3) throw new Error("JSON.parse 被破坏");
      const g = document.createElement("canvas").getContext("2d");
      g.clearRect(0, 0, 8, 8);
      g.fillText("x", 1, 1);
      g.stroke();
    } catch (e) {
      return { ok: false, err: String(e).slice(0, 120), loaf: loafSupported };
    }
    return { ok: true, loaf: loafSupported, wasmUrl, storeUrl, wrapped };
  });
}

/** 播放 playMs 后暂停。 */
export async function playFor(page, playMs) {
  await page.evaluate(() => document.querySelector('button[aria-label="播放"]')?.click());
  await page.waitForTimeout(playMs);
  await page.evaluate(() => document.querySelector('button[aria-label="暂停"]')?.click());
  await page.waitForTimeout(400);
}

/** 读取并汇总指标（时间单位 ms）。 */
export async function collectMetrics(page) {
  return page.evaluate(() => {
    const S = window.__xvPerf;
    S.on = false;
    const span = S.raf.length > 1 ? S.raf[S.raf.length - 1] - S.raf[0] : 0;
    const d = [];
    for (let i = 1; i < S.raf.length; i++) d.push(S.raf[i] - S.raf[i - 1]);
    const sorted = [...d].sort((a, b) => a - b);
    const q = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0);
    const loaf = S.loaf.filter((e) => e.dur >= 50);
    const durs = loaf.map((e) => e.dur).sort((a, b) => a - b);
    const inv = new Map();
    for (const e of loaf) for (const s of e.scripts) inv.set(s.inv, (inv.get(s.inv) ?? 0) + s.dur);
    const pct = (ms) => (ms / Math.max(1, span)) * 100;
    const table = (bucket) =>
      Object.entries(S[bucket])
        .map(([name, v]) => ({ name, n: v.n, ms: v.ms, avgUs: (v.ms * 1000) / Math.max(1, v.n), pct: pct(v.ms), caller: v.caller ?? "" }))
        .sort((a, b) => b.ms - a.ms);
    const wasm = table("wm");
    const store = table("st");
    const wasmMs = wasm.reduce((a, v) => a + v.ms, 0);
    const wasmCalls = wasm.reduce((a, v) => a + v.n, 0);
    const storeCalls = store.reduce((a, v) => a + v.n, 0);
    // React 调度器经 MessagePort.onmessage 执行数据周期的渲染与 effect
    const reactMs = [...inv.entries()].filter(([k]) => k === "MessagePort.onmessage").reduce((a, [, v]) => a + v, 0);
    return {
      span,
      frames: S.raf.length,
      avgFps: span ? (S.raf.length / span) * 1000 : 0,
      p50: q(0.5),
      p90: q(0.9),
      max: sorted.length ? sorted[sorted.length - 1] : 0,
      over50: d.filter((x) => x > 50).length,
      over150: d.filter((x) => x > 150).length,
      over200: d.filter((x) => x > 200).length,
      loafCount: loaf.length,
      loafMedian: durs.length ? durs[Math.floor(durs.length / 2)] : 0,
      loafMax: durs.length ? durs[durs.length - 1] : 0,
      loafByInvoker: [...inv.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${pct(v).toFixed(0)}%`),
      wasmMs,
      wasmCalls,
      storeCalls,
      wasmPct: pct(wasmMs),
      reactMs,
      reactPct: pct(reactMs),
      wasm,
      storeMs: store.reduce((a, v) => a + v.ms, 0),
      store,
      json: { n: S.jp.n, ms: S.jp.ms },
      canvasMs: Object.values(S.canvas).reduce((a, v) => a + v.ms, 0),
      canvasN: Object.values(S.canvas).reduce((a, v) => a + v.n, 0),
      trace: S.trace.sort((a, b) => b.ms - a.ms).slice(0, 8),
    };
  });
}
