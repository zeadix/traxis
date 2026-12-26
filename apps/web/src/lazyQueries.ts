/**
 * 按块懒加载的查询门面。
 *
 * 普通消息轨不再整包装载之后，面板的同步查询第一次读到某个块时，数据可能还没取回。wasm 把读不到的
 * 区间登记为缺页（take_faults_json），这里负责两件事：
 *  - 预热：发布新时刻之前，把面板查过的点查询（「模板」：方法 + 通道等参数，时刻替换成新时刻）
 *    先重跑一遍，缺页取回——面板随后真正查询时数据已经就位，不闪错误；
 *  - 兜底：模板还没登记（首次打开 / 刚绑定通道）或预热没等到时，面板查询会失败。失败后在这里
 *    后台取回并重试，成功后通知外部重查（数据源换一个身份，面板的查询 effect 重新执行）。
 *    这期间面板拿到的是「数据取回中…」而不是底层错误。取回没有进展（读失败 / 文件不在）时只
 *    重查一次，随后原样抛出底层错误并冷却 2 秒——不会形成重查循环。
 *
 * 门面对象的原型链指向 wasm 包实例：全部方法与属性自动转发，只有查询方法被替换（见 datasource.ts）。
 */
import type { XvpPackage } from "./wasm";
import { ensureRanges, type Fault } from "./sparsePack";
import { SeriesMemo } from "./seriesMemo";

/** 时刻参数所在位置的点查询（登记模板 + 失败后后台取回） */
const POINT_QUERIES: Record<string, number> = {
  raw_message: 1,
  raw_message_bytes: 1,
  ros_decode_message: 1,
  pointcloud_message: 1,
  pointcloud_framed: 1,
  image_message: 1,
  image_message_bytes: 1,
  ros_pointcloud2_vertices: 1,
  ros_pointcloud2_framed: 1,
  tf_snapshot: 1,
  tf_snapshot_multi: 1,
  log_messages: 1,
  /** 不抛错：读不到时返回 -1，但缺页照常登记 */
  latest_log_time: 1,
};
/** 短窗口的曲线查询（仪表盘那种「此刻的值」）按点查询对待；窗口更大的是视口查询，不随播放头重跑 */
const SHORT_WINDOW_NS = 10_000_000;
/** 没有时刻参数的窗口查询（查询面板）：不随播放头预热；读到没装载的块时同样后台取回后通知重查 */
const WINDOW_QUERIES = new Set(["query_messages"]);
/** 被包装的全部方法 */
export const LAZY_QUERY_METHODS = [...Object.keys(POINT_QUERIES), "numeric_series", ...WINDOW_QUERIES];
/** 模板久未被面板真正查询就删掉（面板已关闭 / 改绑别的通道） */
const STALE_MS = 3000;
/** 取回没有进展后的冷却：期间失败原样抛出底层错误，不再后台重试；期满后静默再试（见 retry） */
const STRIKE_MS = 2000;
const STRIKE_RETRIES = 3;
/** 同一查询接连这么多次「取回了还是失败」就按没有进展处理（预算装不下它要的数据时不至于无限重试） */
const FAIL_LIMIT = 8;
/** 后台取回最多重跑几次（之后交给重查接着推进） */
const RECOVER_ROUNDS = 4;
/** 预热最多取回几轮（等不等得及由调用方掌握） */
const PREWARM_ROUNDS = 2;

interface Spec {
  /** 时刻参数在 args 里的位置 */
  timeIdx: number;
  /** 短窗口曲线：第二个时刻 = 时刻 + 窗口长度 */
  windowNs?: number;
}

interface Template extends Spec {
  /** 模板键（也是冷却 / 重试的键） */
  key: string;
  method: string;
  args: unknown[];
  /** 最近一次被面板真正查询的时刻（performance.now） */
  lastReal: number;
}

function specOf(method: string, args: unknown[]): Spec | null {
  const timeIdx = POINT_QUERIES[method];
  if (timeIdx !== undefined) return { timeIdx };
  if (method === "numeric_series") {
    const windowNs = Number(args[2]) - Number(args[1]);
    if (Number.isFinite(windowNs) && windowNs >= 0 && windowNs <= SHORT_WINDOW_NS) return { timeIdx: 1, windowNs };
  }
  return null;
}

/** 模板键：参数去掉时刻（短窗口去掉两个时刻），类型化数组按内容。 */
function templateKey(method: string, args: unknown[], spec: Spec): string {
  const parts = args.map((a, i) => {
    if (i === spec.timeIdx || (spec.windowNs !== undefined && i === spec.timeIdx + 1)) return null;
    return ArrayBuffer.isView(a) ? Array.from(a as unknown as ArrayLike<number>) : a;
  });
  return `${method}:${JSON.stringify(parts)}`;
}

export class LazyQueries {
  private templates = new Map<string, Template>();
  /** 冷却截止时刻（performance.now），按模板 / 查询键 */
  private strikes = new Map<string, number>();
  /** 冷却期满后剩余的静默重试次数 */
  private retries = new Map<string, number>();
  /** 各查询接连失败的次数（成功即清零） */
  private fails = new Map<string, number>();
  private nudgeTimer: ReturnType<typeof setTimeout> | null = null;
  private nudgeFn: (() => void) | null = null;
  /** 预热次数：后台取回结束时若期间发布过新时刻，面板本来就会重查，不必再通知 */
  private prewarms = 0;
  /** 视口曲线算完的结果（同步可取）：重查时直接给，不重新取页解码 */
  private seriesMemo = new SeriesMemo();
  /** 「等数据齐了再查」的批次号：新的一次开始后，旧的那次到下一轮就停（见 runQuery） */
  private runSeq = 0;
  // 诊断计数（e2e / 探针用）
  private recovers = 0;
  private nudges = 0;
  /** 后台取回按方法计数 */
  private recoversBy = new Map<string, number>();

  constructor(
    private pkg: XvpPackage,
    private baseUrl: string,
  ) {}

  /** 重查通知的接收方（数据源装配处设置；身份会变，所以每次装配都重设）。 */
  setNudge(fn: () => void): void {
    this.nudgeFn = fn;
  }

  /** 诊断：模板数 / 预热 / 后台取回 / 重查通知的次数。 */
  diag(): { templates: number; prewarms: number; recovers: number; recoversBy: Record<string, number>; nudges: number } {
    return {
      templates: this.templates.size,
      prewarms: this.prewarms,
      recovers: this.recovers,
      recoversBy: Object.fromEntries([...this.recoversBy].sort((a, b) => b[1] - a[1]).slice(0, 8)),
      nudges: this.nudges,
    };
  }

  /** 面板的查询入口（同步）：原样调用 wasm；读不到数据时登记缺页并安排后台取回。 */
  call<T>(method: string, args: unknown[]): T {
    const spec = specOf(method, args);
    let token: string | null = null;
    if (spec) {
      token = templateKey(method, args, spec);
      const t = this.templates.get(token);
      if (t) {
        t.args = args.slice();
        t.windowNs = spec.windowNs;
        t.lastReal = performance.now();
      } else {
        this.templates.set(token, { key: token, method, args: args.slice(), timeIdx: spec.timeIdx, windowNs: spec.windowNs, lastReal: performance.now() });
      }
    } else if (method === "numeric_series") {
      // 视口曲线不随播放头重跑，但失败后同样要后台取回
      token = `numeric_series:${String(args[0])}:${String(args[3])}:${String(args[4])}:${String(args[5] ?? 0)}`;
      const memo = this.seriesMemo.lookup(JSON.stringify(args));
      if (memo !== undefined) return memo as T;
    } else if (WINDOW_QUERIES.has(method)) {
      token = `${method}:${JSON.stringify(args)}`; // 冷却 / 重试的键
    }
    try {
      const out = this.queryOnce(method, args);
      if (token !== null) this.fails.delete(token);
      // 成功的调用也可能读到没装载的块（latest_log_time 这类不抛错）：顺手取回
      const faults = this.take();
      if (faults.length > 0) {
        // latest_log_time returns -1 for both an empty channel and a sparse
        // cache miss. Paused consumers will not query again on their own.
        // Recheck even if a concurrent reader installed the requested pages.
        const prewarms = this.prewarms;
        void ensureRanges(this.pkg, this.baseUrl, faults).then(async () => {
          if (method !== "latest_log_time" || out !== -1 || !token || this.prewarms !== prewarms ||
              this.templates.get(token)?.args[1] !== args[1]) return;
          if (await this.run(method, args, RECOVER_ROUNDS) && this.prewarms === prewarms)
            this.scheduleNudge();
        }).catch(() => {});
      }
      return out as T;
    } catch (e) {
      const faults = this.take();
      if (faults.length === 0 || token === null) throw e; // 与缺页无关
      if (this.struck(token)) throw e; // 冷却中：原样抛出底层错误
      // 同一查询接连多次取回了还是失败：多半是预算装不下它要的数据（取回 → 被回收 → 再取回）。
      // 不能无限重试——按没有进展处理，这次就让面板看到底层错误
      const fails = (this.fails.get(token) ?? 0) + 1;
      this.fails.set(token, fails);
      if (fails > FAIL_LIMIT) {
        this.fails.set(token, 0);
        this.strike(method, args, token);
        throw e;
      }
      void this.recover(method, args, faults, token, this.prewarms);
      throw new Error("数据取回中…");
    }
  }

  /**
   * 等数据齐了再查：给「点一下才执行」的窗口查询用（查询面板）。读到没装载的块就取回来再查，
   * 直到查成——wasm 记着断点，从停下的块接着扫（窗口比内存预算还大也能一轮一轮推完）。
   * 没进展（读失败 / 文件不在），或者取回来过的页又缺了（再取也是原地打转）时把底层错误原样抛出。
   */
  async runQuery(method: string, args: unknown[]): Promise<unknown> {
    const seq = ++this.runSeq;
    const seen = new Set<string>();
    for (;;) {
      try {
        return this.callRaw(method, args);
      } catch (err) {
        const faults = this.take();
        if (faults.length === 0) throw err; // 与缺页无关
        const keys = faults.map((f) => JSON.stringify(f));
        if (keys.some((k) => seen.has(k))) throw err;
        for (const k of keys) seen.add(k);
        // 没进展（读失败 / 文件不在）
        if ((await ensureRanges(this.pkg, this.baseUrl, faults)) === 0) throw err;
        // 断点只有一个：新的一次查询开始后，旧的那次到这儿就停，不再和它轮流顶掉对方
        if (seq !== this.runSeq) throw new Error("查询已取消");
      }
    }
  }

  /**
   * 发布新时刻之前调用：把已登记的模板在新时刻重跑，缺页取回。不抛错；每条模板最多取回
   * PREWARM_ROUNDS 轮，没取完的留给面板查询时的兜底。
   */
  async prewarm(timeNs: number): Promise<void> {
    this.prewarms++;
    const now = performance.now();
    for (const [key, t] of this.templates) if (now - t.lastReal > STALE_MS) this.templates.delete(key);
    if (this.templates.size === 0) return;
    await Promise.all(
      [...this.templates.values()].map((t) => {
        if (this.struck(t.key)) return Promise.resolve(); // 冷却中：到期后由 retry 静默重试，不在每次发布时白取
        if (this.ready(t, timeNs)) return Promise.resolve(); // 数据块都在：不必把面板的查询重跑一遍
        const args = t.args.slice();
        args[t.timeIdx] = timeNs;
        if (t.windowNs !== undefined) args[t.timeIdx + 1] = timeNs + t.windowNs;
        return this.run(t.method, args, PREWARM_ROUNDS);
      }),
    );
  }

  /** 后台取回并重试；结束后通知重查。没有进展时进入冷却——重查那一次面板会看到底层错误。 */
  private async recover(method: string, args: unknown[], faults: Fault[], token: string, prewarms: number): Promise<void> {
    this.recovers++;
    this.recoversBy.set(method, (this.recoversBy.get(method) ?? 0) + 1);
    let progress = await ensureRanges(this.pkg, this.baseUrl, faults);
    let ok = false;
    for (let round = 0; round < RECOVER_ROUNDS && progress > 0 && !ok; round++) {
      try {
        this.queryOnce(method, args);
        ok = true;
        this.fails.delete(token);
      } catch {
        /* 还缺：接着取回 */
      }
      const more = this.take();
      if (more.length === 0) break; // 不再是缺页：底层错误，面板重查时原样看到
      progress = await ensureRanges(this.pkg, this.baseUrl, more);
    }
    // 没进展（读失败 / 请求被中止）：重查那一次让面板看到底层错误，随后冷却
    if (!ok && progress === 0) this.strike(method, args, token);
    if (this.prewarms === prewarms) this.scheduleNudge();
  }

  /**
   * 进入冷却并安排到期后的静默重试。暂停时没有新时刻会触发预热，不然面板会一直停在错误上。
   */
  private strike(method: string, args: unknown[], token: string): void {
    this.strikes.set(token, performance.now() + STRIKE_MS);
    this.retries.set(token, STRIKE_RETRIES);
    setTimeout(() => void this.retry(method, args, token), STRIKE_MS + 50);
  }

  /** 这个模板在新时刻的数据块都在（只看索引）。都在就不必把查询重跑一遍——播放时绝大多数发布都是这样。 */
  private ready(t: Template, timeNs: number): boolean {
    if (typeof this.pkg.channel_block_missing !== "function") return false;
    const ids: unknown[] = ArrayBuffer.isView(t.args[0]) ? Array.from(t.args[0] as unknown as ArrayLike<number>) : [t.args[0]];
    const times = t.windowNs !== undefined ? [timeNs, timeNs + t.windowNs] : [timeNs]; // 短窗口可能跨块：两头都看
    for (const id of ids) for (const at of times) if (this.pkg.channel_block_missing(Number(id), at)) return false;
    return true;
  }

  /** 冷却期满后的静默重试：成了才通知重查；没成继续冷却再试，最多 STRIKE_RETRIES 次。 */
  private async retry(method: string, args: unknown[], token: string): Promise<void> {
    this.strikes.delete(token);
    if (await this.run(method, args, RECOVER_ROUNDS)) {
      this.scheduleNudge();
      return;
    }
    const left = (this.retries.get(token) ?? 0) - 1;
    this.retries.set(token, left);
    if (left <= 0) return; // 放弃：面板下次真正查询失败时会重新开始一轮
    this.strikes.set(token, performance.now() + STRIKE_MS);
    setTimeout(() => void this.retry(method, args, token), STRIKE_MS + 50);
  }

  /** 重跑一个查询，缺页就取回再来，最多 rounds 轮。返回最后是否查成。不抛错。 */
  private async run(method: string, args: unknown[], rounds: number): Promise<boolean> {
    for (let i = 0; ; i++) {
      let ok = false;
      try {
        this.queryOnce(method, args);
        ok = true;
      } catch {
        /* 缺页（或别的错误）：下面按有没有缺页登记判断 */
      }
      const faults = this.take();
      if (faults.length === 0) return ok; // 查成了，或者是不缺页的底层错误
      if ((await ensureRanges(this.pkg, this.baseUrl, faults)) === 0 || i >= rounds) return false; // 没进展 / 到轮数：交给兜底
    }
  }

  private struck(token: string): boolean {
    const until = this.strikes.get(token);
    return until !== undefined && performance.now() < until;
  }

  /** 跑一次查询；视口曲线查成就把结果记下来（重查时直接给）。 */
  private queryOnce(method: string, args: unknown[]): unknown {
    const out = this.callRaw(method, args);
    if (method === "numeric_series" && specOf(method, args) === null) this.seriesMemo.remember(JSON.stringify(args), String(out));
    return out;
  }

  /** 同一批失败只通知一次。 */
  private scheduleNudge(): void {
    if (this.nudgeTimer !== null) return;
    this.nudgeTimer = setTimeout(() => {
      this.nudgeTimer = null;
      this.nudges++;
      this.nudgeFn?.();
    }, 30);
  }

  /** 取走 wasm 登记的缺页（取走即清）。调用后紧跟一次同步查询，中间不能有 await——否则会取走别的查询登记的。 */
  private take(): Fault[] {
    return typeof this.pkg.take_faults_json === "function" ? (JSON.parse(this.pkg.take_faults_json()) as Fault[]) : [];
  }

  private callRaw(method: string, args: unknown[]): unknown {
    return (this.pkg as unknown as Record<string, (...a: unknown[]) => unknown>)[method].apply(this.pkg, args);
  }
}
