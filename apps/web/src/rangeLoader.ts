/**
 * E2：Range 加载器——按块/GOP 请求字节区间，相邻请求合并，可取消。
 *
 * - 合并：一个时间窗（~16ms，一次微任务/帧）内到达的请求，若字节区间相邻或间隙小于
 *   COALESCE_GAP，合成一次 HTTP Range 请求（数据再按原区间切还）。
 * - 串行：同一个 pack 上同时只发一个请求。在途请求结束前到达的请求先等着，结束后同 tag 且
 *   区间相邻的合并成一发（相隔远的各发各的）——按块取数时一个 pack 上每秒会有多个小区间请求，
 *   这样少跑几趟往返，也不依赖浏览器对并发 Range 请求的处理。
 * - 取消：每个合并组一个 AbortController；`cancelGroup(tag)` 取消同 tag 未完成的请求
 *   （没发出的、暂缓的、在途的都算——N2 之前在途的取不到，seek 换目标时只能等它传完）；
 *   `cancelWhere(pred)` 按条件取消（播放头让路用）。AbortError 不外抛，按"没拿到"处理。
 *   被取消的请求让出管道：同一 pack 上暂缓的组立刻可以发出。
 * - 让路时的两个查询：`inflight(path)` 是这个 pack 上在途的那一组的区间，`waitIdle(path)` 等它结束——
 *   要的页如果正在路上，等它传完再核对缺页，不重复要。
 * - 整包回退：响应是 200（服务器不支持 Range）时记住该地址，本次与之后的请求都返回整包
 *   （调用方按稠密装载）。此前之后的请求一律拒绝，只有第一个区间的页能装载——视频出得了首帧，
 *   往后每帧都「页未装载」。
 * - 寻址：区间是 pack 内的偏移，打到哪个资源上由寻址回调决定（见 RangeTarget）——目录包一个
 *   pack 一个文件，单文件 .xvp 是 bundle 里的一个条目。合并 / 串行 / 取消都按 pack 算；
 *   「不支持 Range」是服务器的性质，按地址记。
 * - 统计：请求数、合并省下的请求数、传输字节（量测与 e2e 用）。
 *
 * 不感知 wasm/pack：调用方（sparsePack.ts）拿到字节后自己喂给页存储。
 * 取数走 xFetch（F2：本地目录包经由 resolver 应答，Range 天然支持）。
 */

import { FALLBACK_LIMIT, type ByteVersion } from "./rangeResponse.ts";
import { xFetch } from "./xfetch.ts";
import { cachedBytes } from "./cacheLayer.ts";
import { httpError } from "./netError.ts";

export interface RangeStats {
  requests: number;
  coalescedSaved: number;
  /** Validated network body bytes, excluding hits in the package cache. */
  bytes: number;
  requestedBytes: number;
  cacheBytes: number;
  usefulBytes: number;
}

/** 一个 pack 在哪个资源的哪一段 */
export interface RangeTarget {
  /** HTTP 请求打到的地址 */
  url: string;
  /** pack 在该资源里的起点（目录包为 0；单文件包是条目在文件里的偏移） */
  offset: number;
  /** pack 的长度；目录包事先不知道（null） */
  len: number | null;
  version?: ByteVersion;
  whole?: Uint8Array;
}

/** pack 路径 → 它所在的资源与区间 */
export type RangeLocator = (path: string) => RangeTarget;

type Waiter = {
  from: number;
  to: number; // 含端
  resolve: (data: Uint8Array) => void;
  reject: (e: unknown) => void;
};

type Group = {
  tag: string;
  /** pack 路径：合并 / 串行 / 取消的单位 */
  path: string;
  /** 发请求时打的地址与偏移 */
  target: RangeTarget;
  controller: AbortController;
  waiters: Waiter[];
  accepting?: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  /** 目前并进来的字节区间（含端） */
  from: number;
  to: number;
};

/** 一个在途 / 排队请求的身份与字节区间（含端） */
export interface RangeSpan {
  tag: string;
  /** pack 路径 */
  path: string;
  from: number;
  to: number;
}

const COALESCE_MS = 16;
const COALESCE_GAP = 64 * 1024;

/** 「有数据到达」的上报口（播放头闸门用它区分链路慢与链路断）。按块取数的响应体每读到一块调一次。 */
let progressHook: ((bytes: number) => void) | null = null;
export function setRangeProgressHook(fn: ((bytes: number) => void) | null): void {
  progressHook = fn;
}

export class RangeLoader {
  private groups = new Map<string, Group>();
  private stats: RangeStats = { requests: 0, coalescedSaved: 0, bytes: 0, requestedBytes: 0, cacheBytes: 0, usefulBytes: 0 };
  private versions = new Map<string, ByteVersion>();
  /** 已确认不支持 Range 的地址（整包回退） */
  private noRange = new Set<string>();
  /** 不支持 Range 的地址：各 pack 的整包读取（共享；单文件包从同一个文件里切出来） */
  private wholes = new Map<string, Promise<Uint8Array>>();
  /** 整个文件的在途读取（单文件包的各个条目共用一个文件） */
  private wholeFiles = new Map<string, Promise<Uint8Array>>();
  /** 在途的组（每个 pack 同时最多一个）：取消要找得到它 */
  private active = new Map<string, Group>();
  /** 等某个 pack 上在途请求结束的（waitIdle） */
  private idleWaiters = new Map<string, Set<() => void>>();
  /** 因同一 pack 上有请求在途而暂缓发送的组（仍留在 groups 里：后来的请求照样并入，cancelGroup 也找得到） */
  private parked = new Set<Group>();

  // A shared page can be waiting on another track with no HTTP group of
  // its own. Cancel that wait independently, even if the owner continues.
  private shared = new Map<RangeSpan, () => void>();

  async readShared(span: RangeSpan, read: (active: () => boolean) => Promise<Uint8Array | null>) {
    let active = true;
    const cancelled = new Promise<null>(resolve => {
      this.shared.set(span, () => { active = false; resolve(null); });
    });
    try {
      const bytes = await Promise.race([read(() => active), cancelled]);
      return active ? bytes : null;
    } finally {
      this.shared.delete(span);
    }
  }

  private readonly baseUrl: string;
  private readonly locate: RangeLocator | null;
  constructor(baseUrl: string, locate: RangeLocator | null = null) {
    this.baseUrl = baseUrl;
    this.locate = locate;
  }

  getStats(): RangeStats {
    return { ...this.stats };
  }

  private targetOf(path: string): RangeTarget {
    return this.locate?.(path) ?? { url: `${this.baseUrl.replace(/\/$/, "")}/${path.replace(/^\//, "")}`, offset: 0, len: null };
  }

  /** 这个 pack 所在的地址是否仍走 Range（首个 200 响应会把它标记为不走）。 */
  supportsRange(path: string): boolean {
    const target = this.targetOf(path);
    return !target.whole && !this.noRange.has(target.url);
  }

  request(tag: string, path: string, from: number, to: number): Promise<Uint8Array> {
    const target = this.targetOf(path);
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || !Number.isSafeInteger(target.offset) ||
        target.offset < 0 || !Number.isSafeInteger(to + target.offset) || from < 0 || to < from ||
        (target.len !== null && (!Number.isSafeInteger(target.len) || to >= target.len)) ||
        (target.whole && to + target.offset >= target.whole.length)) return Promise.reject(new RangeError("Invalid pack interval"));
    if (target.whole) {
      this.stats.cacheBytes += to - from + 1;
      this.stats.usefulBytes += to - from + 1;
      return Promise.resolve(target.whole.slice(target.offset + from, target.offset + to + 1));
    }
    if (this.noRange.has(target.url)) return this.wholePack(path, target);
    return new Promise((resolve, reject) => {
      // A seek has its own cancellation domain. Only attach to a live read
      // from this same domain, before its waiters have been resolved.
      const active = this.active.get(path);
      if (active?.accepting && active.tag === tag && active.from <= from && active.to >= to &&
          active.target.url === target.url && active.target.offset === target.offset) {
        active.waiters.push({from, to, resolve, reject});
        this.stats.coalescedSaved++;
        return;
      }
      let group = [...this.groups.values()].find(
        (g) => g.tag === tag && g.path === path && g.waiters.some((w) => this.near(w, { from, to })),
      );
      if (!group) {
        const controller = new AbortController();
        group = { tag, path, target, controller, waiters: [], timer: null, from, to };
        this.groups.set(`${tag}:${path}:${from}-${to}:${Math.random()}`, group);
        group.timer = setTimeout(() => this.flush(group!), COALESCE_MS);
      } else {
        this.stats.coalescedSaved += 1;
        group.from = Math.min(group.from, from);
        group.to = Math.max(group.to, to);
      }
      group.waiters.push({ from, to, resolve, reject });
    });
  }

  /** 不支持 Range 的地址：整包读一次（共享），每个请求都拿到整包。 */
  private wholePack(path: string, target: RangeTarget): Promise<Uint8Array> {
    let pr = this.wholes.get(path);
    if (!pr) {
      const derived = this.wholeFile(target.url).then((file) => this.packSlice(target, file));
      // 失败的不留住（下次再试）；目录包读完后也不留——再要时从缓存里读
      const forget = () => this.wholes.delete(path);
      pr = target.len === null ? derived.finally(forget) : derived.catch((e) => {
        forget();
        throw e;
      });
      this.wholes.set(path, pr);
    }
    return pr;
  }

  private wholeFile(url: string): Promise<Uint8Array> {
    let pr = this.wholeFiles.get(url);
    if (!pr) {
      pr = (async () => {
        const options = { maxBytes:FALLBACK_LIMIT, version:this.versions.get(url) };
        const resp = (await cachedBytes(url, options)) ?? (await xFetch(url, options));
        if (!resp.ok) throw httpError(resp.status, url);
        const body = new Uint8Array(await resp.arrayBuffer());
        this.stats.bytes += resp.networkBytes ?? body.length;
        this.stats.cacheBytes += body.length - (resp.networkBytes ?? body.length);
        return body;
      })().catch((e) => {
        this.wholeFiles.delete(url);
        throw e;
      });
      this.wholeFiles.set(url, pr);
    }
    return pr;
  }

  /** 整个资源里切出一个 pack（目录包就是整个资源；单文件包是其中一个条目）。 */
  private packSlice(target: RangeTarget, file: Uint8Array): Uint8Array {
    return target.len === null ? file : file.subarray(target.offset, target.offset + target.len);
  }

  /** 取消同 tag 的所有未完成请求（换 seek 目标时调用）。被取消的请求以空数据 resolve。 */
  cancelGroup(tag: string): void {
    this.cancelWhere((g) => g.tag === tag);
  }

  cancelAll(): void {
    this.cancelWhere(() => true);
  }

  /**
   * 按条件取消：没发出的、暂缓的、在途的都算。返回取消的组数。
   * 在途的组被 abort 后它的 waiters 以空数据结束、让出管道（见 flush 的 catch / finally）。
   */
  cancelWhere(pred: (span: RangeSpan) => boolean): number {
    for (const [span, cancel] of this.shared) if (pred(span)) cancel();
    const spanOf = (g: Group): RangeSpan => ({ tag: g.tag, path: g.path, from: g.from, to: g.to });
    let n = 0;
    for (const [key, g] of [...this.groups.entries()]) {
      if (!pred(spanOf(g))) continue;
      this.groups.delete(key);
      this.parked.delete(g);
      this.kill(g);
      n += 1;
    }
    for (const g of [...this.active.values()]) {
      if (pred(spanOf(g))) {
        this.active.delete(g.path);
        this.kill(g);
        // Some native resolvers cannot interrupt a read. Detach the old
        // owner now. A late finally must never retire its successor.
        this.settled(g.path);
        n += 1;
      }
    }
    return n;
  }

  private kill(g: Group): void {
    if (g.timer) clearTimeout(g.timer);
    g.timer = null;
    g.controller.abort();
    for (const w of g.waiters) w.resolve(new Uint8Array(0));
    g.waiters = [];
  }

  /** 这个 pack 上在途的那一组（没有则 null）。 */
  inflight(path: string): RangeSpan | null {
    const g = this.active.get(path);
    return g ? { tag: g.tag, path, from: g.from, to: g.to } : null;
  }

  /** 等这个 pack 上的在途请求结束（没有在途的立刻返回）。 */
  waitIdle(path: string): Promise<void> {
    if (!this.active.has(path)) return Promise.resolve();
    return new Promise((resolve) => {
      let set = this.idleWaiters.get(path);
      if (!set) this.idleWaiters.set(path, (set = new Set()));
      set.add(resolve);
    });
  }

  private wakeIdle(path: string): void {
    const set = this.idleWaiters.get(path);
    if (!set) return;
    this.idleWaiters.delete(path);
    for (const r of set) r();
  }

  private near(a: Waiter, b: { from: number; to: number }): boolean {
    // 区间相邻（间隙 <= COALESCE_GAP）才值得合并
    const gap = b.from > a.to ? b.from - a.to : a.from > b.to ? a.from - b.to : 0;
    return gap <= COALESCE_GAP;
  }

  private flush(group: Group): void {
    if (group.timer) clearTimeout(group.timer);
    group.timer = null;
    // 同一 pack 上有请求在途：暂缓（留在 groups 里，见 parked）
    if (this.active.has(group.path)) {
      this.parked.add(group);
      return;
    }
    // 从挂起集合摘出
    for (const [key, g] of [...this.groups.entries()]) {
      if (g === group) this.groups.delete(key);
    }
    this.parked.delete(group);
    group.accepting = true;
    this.active.set(group.path, group);
    const waiters = group.waiters;
    const {from, to} = group;
    // pack 内的区间换算成资源里的区间（缓存键也是后者：单文件包的各个条目互不重叠）
    const { url, offset } = group.target;
    const absFrom = offset + from;
    const absTo = offset + to;
    this.stats.requests += 1;
    this.stats.requestedBytes += to - from + 1;
    const version = group.target.version ?? this.versions.get(url) ?? {};
    this.versions.set(url, version);
    const req = {
      headers: { Range: `bytes=${absFrom}-${absTo}` },
      signal: group.controller.signal,
      onProgress: progressHook ?? undefined,
      version,
    };
    cachedBytes(url, req).then((hit) => hit ?? xFetch(url, req))
      .then(async (resp) => {
        if (!resp.ok) throw httpError(resp.status, url);
        const body = new Uint8Array(await resp.arrayBuffer());
        group.accepting = false;
        group.controller.signal.throwIfAborted();
        const network = resp.networkBytes ?? body.length;
        this.stats.bytes += network;
        this.stats.cacheBytes += body.length - network;
        // Useful bytes count the union of fulfilled intervals, excluding gaps and overlap.
        let end = from;
        for (const w of [...waiters].sort((a,b) => a.from - b.from)) {
          this.stats.usefulBytes += Math.max(0, w.to + 1 - Math.max(w.from, end));
          end = Math.max(end, w.to + 1);
        }
        if (resp.status === 200) {
          // 服务器不支持 Range：记住，这次把整包交给每个请求（调用方按稠密装载），之后的请求同样整包
          this.noRange.add(url);
          this.wholeFiles.set(url, Promise.resolve(body));
          for (const w of waiters) w.resolve(this.packSlice(group.target, body));
          return;
        }
        for (const w of waiters) {
          const a = w.from - from;
          const b = Math.min(w.to - from + 1, body.length);
          w.resolve(body.slice(a, b));
        }
      })
      .catch((e) => {
        group.accepting = false;
        if (String(e?.name) === "AbortError" || String(e?.message).includes("abort")) {
          // 已取消：按空数据 resolve（上层按缺页处理，幂等）
          for (const w of waiters) w.resolve(new Uint8Array(0));
          return;
        }
        for (const w of waiters) w.reject(e);
      })
      .finally(() => {
        if (this.active.get(group.path) !== group) return;
        this.active.delete(group.path);
        this.settled(group.path);
      });
  }

  /**
   * 一个 pack 上的在途请求结束：没有别的在途了，就把暂缓的组发出去——同 tag 且区间相邻的并成一发；
   * 相隔远的（抽块概览：读的块之间隔着整块）各自一发，并成一发会把中间不要的字节也拉回来。
   * 仍然一个 pack 上一次只发一个：排在前面的发出后，其余的留在暂缓集合里等它结束。
   */
  private settled(path: string): void {
    const heads: Group[] = [];
    for (const g of [...this.parked]) {
      if (g.path !== path) continue;
      const head = heads.find((h) => h.tag === g.tag && h.waiters.some((w) => g.waiters.some((v) => this.near(w, v))));
      if (!head) {
        heads.push(g);
        continue;
      }
      head.from = Math.min(head.from, g.from);
      head.to = Math.max(head.to, g.to);
      head.waiters.push(...g.waiters);
      for (const [key, x] of [...this.groups.entries()]) if (x === g) this.groups.delete(key);
      this.parked.delete(g);
    }
    for (const g of heads) this.flush(g);
    this.wakeIdle(path);
  }
}
