/**
 * D1：统一数据源接口。
 *
 * 三种源共用一个形状：XVP 回放（现在）、多源对比与实时流（后续）。
 * 数据流向：数据源 → 按时间帧的消息集 → 面板订阅；面板一律从 DataSource 取数，
 * 不再直接持有 pkg——D2（解码进 Worker）与 K3（实时进面板）据此换实现。

 * 接口即 XvpPackage 的方法面（增量 1 枚举过：面板实际用到的全部方法）。
 * XVP 适配器直接增强 pkg 实例（wasm-bindgen 实例是普通 JS 对象，可挂元数据）；
 * live/multi 源届时原生实现同一接口。
 *
 * 按块懒加载（opts.lazy）时返回的是门面对象：原型链指向 pkg 实例（方法与属性全部转发，
 * wasm 状态只有一份），点查询换成 LazyQueries 的入口（缺页预热 + 后台取回，见 lazyQueries.ts）。
 * 每次通知重查都换一个新的门面对象——面板的查询 effect 以数据源身份为依赖。
 */
import type { PackageInfo } from "./loader";
import type { XvpPackage } from "./wasm";
import { LAZY_QUERY_METHODS, LazyQueries } from "./lazyQueries";
import { markFacade, readPackBytes } from "./sparsePack";
import type { PointCloudResult, PointColorMode } from "./scene/pointcloud";
import type { WindowSeries } from "./seriesValues";
import type { ImageInfo } from "./imageFetch";

export type DataSourceKind = "xvp" | "multi" | "live" | "ext";
export interface PreparedImage { image:HTMLImageElement; info:ImageInfo }

export interface DataSource extends XvpPackage {
  kind: DataSourceKind;
  isDerivedChannel?(id:number):boolean;
  /** 包元信息（轨道/通道/时长/视频轨） */
  info: PackageInfo;
  /** 包内 pack 清单（按需加载用） */
  packPaths: string[];
  /** 数据源地址（回放 = 包 URL；实时 = 连接地址） */
  baseUrl: string;
  /** For uniformly sampled, synchronized channels, publish on sample boundaries. */
  samplePeriodNs?: number;
  /** A complete, synchronously presentable exposure. URLs belong to the source. */
  preparedImage?(channelId:number, timeNs:number): PreparedImage | undefined;
  /** Optional local geometry prepared outside the UI thread, in its own frame. */
  preparedCloud?(channelId: number, timeNs: number): {
    frameId: string; decoded: PointCloudResult; mode: PointColorMode; colorField?: string;
  } | undefined;
  /** True only on automatic forward handoffs within one indexed recording. */
  continuousWindow?: boolean;
  /** One open recording, including manual seeks across its indexed MCAP windows. */
  recordingIdentity?: object;
  /** Synthetic SceneUpdates that replace the full scene on every frame. */
  snapshotTopics?: readonly string[];
  windowSeries?: WindowSeries;
  /** E1b：去重装载一个 pack（走 loader 的在途去重表）；worker 协作面板（Plot）取缺失 pack 用 */
  ensurePack?: (path: string) => Promise<void>;
  /** 取一个 pack 的字节（有 worker 的稠密路径把字节转交给它用；live 源没有） */
  packBytes?: (path: string) => Promise<Uint8Array | null>;
  /** 按块懒加载：发布新时刻之前备齐面板已登记查询的数据（不抛错） */
  prewarm?(timeNs: number): Promise<void>;
  /** 按块懒加载：等到数据齐了再查（给点一下才执行的窗口查询用；别的源直接查） */
  queryReady?(method: string, args: unknown[]): Promise<unknown>;
}

/** Range scans stay local to the package. Only panel displays combine the
 * samples already read along the current continuous playback path. */
export function recordingSeries(ds: DataSource, channel: number, path: string, filter = "") {
  return ds.windowSeries?.read(channel, path, filter, () => {
    const {startNs, endNs} = ds.info;
    const stats = ds.channel_window_stats_json?.(channel, startNs, endNs);
    if (stats && !JSON.parse(stats).blocks) return {times: [], values: []};
    return JSON.parse(ds.numeric_series(channel, startNs, endNs, path, filter));
  });
}

export interface DataSourceOptions {
  /** 按块懒加载（调用方已对 pkg 开启 set_block_lazy） */
  lazy?: boolean;
  /** 后台取回数据后的重查通知（应让 xvpDataSource 重新装配一次数据源） */
  onNudge?: () => void;
}

/** 各包实例的懒加载引擎（同一个包的门面对象常换，引擎只有一份） */
const lazyEngines = new WeakMap<XvpPackage, LazyQueries>();

/** 按块懒加载的诊断（见 LazyQueries.diag）；这个包没开启时返回 null。 */
export function lazyDiag(pkg: XvpPackage): ReturnType<LazyQueries["diag"]> | null {
  return lazyEngines.get(pkg)?.diag() ?? null;
}

/** 由已加载的 wasm 包组装 XVP 数据源（增强 pkg 实例，方法 this 不变）。 */
export function xvpDataSource(
  pkg: XvpPackage,
  baseUrl: string,
  packPaths: string[],
  info: PackageInfo,
  /** E1b：去重装载入口（loadPackOnce 在途去重表）——worker 协作面板（Plot）取缺失 pack 必须走它 */
  ensurePack?: (path: string) => Promise<void>,
  opts: DataSourceOptions = {},
): DataSource {
  const ds = pkg as unknown as DataSource;
  ds.kind = "xvp";
  ds.info = info;
  ds.packPaths = packPaths;
  ds.baseUrl = baseUrl;
  // 按块懒加载下整包装载会把稀疏 pack 转成稠密；这条路径不该被走到，索性不给
  ds.ensurePack = opts.lazy ? undefined : ensurePack;
  ds.packBytes = (path) => readPackBytes(pkg, baseUrl, path);
  if (!opts.lazy) return ds;

  let engine = lazyEngines.get(pkg);
  if (!engine) lazyEngines.set(pkg, (engine = new LazyQueries(pkg, baseUrl)));
  engine.setNudge(opts.onNudge ?? (() => {}));
  const lazy = engine;
  const facade = Object.create(pkg) as DataSource;
  markFacade(facade, pkg); // 按包实例记的状态（取数寻址 / 去重）要能从门面认回真正的包
  facade.prewarm = (timeNs: number) => lazy.prewarm(timeNs);
  facade.queryReady = (method: string, args: unknown[]) => lazy.runQuery(method, args);
  for (const method of LAZY_QUERY_METHODS) {
    Object.defineProperty(facade, method, {
      value: (...args: unknown[]) => lazy.call(method, args),
      writable: true,
      configurable: true,
    });
  }
  return facade;
}
