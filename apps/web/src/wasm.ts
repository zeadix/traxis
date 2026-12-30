/**
 * xv-wasm 模块加载器：wasm-pack web 目标产物动态加载。
 * 必须先 await default()（异步 init）完成 wasm 实例化，再使用导出类。
 */
export type XvModule = {
  XvpPackage: (new (indexBytes: Uint8Array) => XvpPackage) & {
    /** 流式实时空包（P2） */
    new_live?: () => XvpPackage;
  };
  /** E5：解析 .xvp bundle 尾部中央目录 */
  bundle_dir: (tailBytes: Uint8Array) => string;
};

type GlueModule = {
  default: (input: {module_or_path:WebAssembly.Module}) => Promise<unknown>;
  XvpPackage: (new (indexBytes: Uint8Array) => XvpPackage) & {
    new_live?: () => XvpPackage;
  };
};

export interface XvpPackage {
  continue_mcap?(previous: XvpPackage, boundaryNs: number): void;
  add_pack(path: string, bytes: Uint8Array): void;
  has_pack(path: string): boolean;
  /** E1 原型：稀疏 pack（页式区间存储） */
  declare_pack(path: string, totalLen: number, pageSize: number): void;
  add_pack_pages(path: string, startPage: number, bytes: Uint8Array): number;
  missing_pages(path: string, offset: number, len: number): string;
  /** E6：稀疏 pack 的已装载字节区间 [[start,end],...] */
  pack_coverage(path: string): string;
  /** E5：解析 .xvp bundle 尾部中央目录（JSON [{name,offset,len}]） */
  bundle_dir(tailBytes: Uint8Array): string;
  pack_resident_bytes(path: string): number;
  sparse_pack_info(path: string): string;
  gop_range_for_frame(frameIndex: number): string;
  /** N5：一帧自己的字节在 pack 里的区间 {"path","offset","length"}（只取这一帧所在的页用） */
  frame_range_for_frame(frameIndex: number): string;
  /** N5：只读一帧自己的字节，不等整个 GOP 的页到位 */
  video_frame_alone(frameIndex: number): Uint8Array;
  peek_video_keyframe?(frameIndex: number): Uint8Array | undefined;
  peek_video_delta?(frameIndex: number, remaining: number): Uint8Array | undefined;
  /** 滑动窗口：登记某轨当前解码到的帧（稀疏页回收的锚点） */
  note_playhead(frameIndex: number): void;
  /** 稀疏页预算（字节）；诊断 {"used","budget","evictedBytes","evictedPages"} */
  set_sparse_budget(bytes: number): void;
  sparse_budget_stats(): string;
  /** 一条视频轨已装载（GOP 字节齐全）的时间段 [[起 ns, 止 ns], ...]（缓冲前沿） */
  covered_spans_json(trackId: number): string;
  /** 按块懒加载：读不到的 pack 数据登记为缺页（稠密模式下未装载是常态，不登记） */
  set_block_lazy(on: boolean): void;
  /** 按块懒加载是否开启 */
  readonly block_lazy: boolean;
  /** 取走已登记的缺页 [["pack 路径", 偏移, 长度], ...]（取走即清） */
  take_faults_json(): string;
  /** 这个通道在时刻 t 所在的数据块现在读不到（只看索引；预热前的闸门） */
  channel_block_missing(channelId: number, timeNs: number): boolean;
  /** 这些通道在时刻 t 所在的数据块里还缺的页（同 take_faults_json 的形状；只看索引） */
  prefetch_channel_blocks_json(channelIds: Uint16Array, timeNs: number): string;
  track_count(): number;
  channel_count(): number;
  message_count(): number; // f64
  start_time_ns(): number; // f64
  end_time_ns(): number;
  channels_json(): string;
  tracks_json(): string;
  pack_paths_json(): string;
  seek_video(timeNs: number): string;
  video_frame(trackId: number, frameIndex: number): Uint8Array;
  video_extradata(trackId: number): Uint8Array;
  frame_count(trackId: number): number;
  /** 视频轨在帧表里的起始下标（frame_pts 等用全包统一的帧下标） */
  frame_first(trackId: number): number;
  frame_pts(frameIndex: number): number; // f64
  frame_is_keyframe(frameIndex: number): boolean;
  gop_first_frame(frameIndex: number): number;
  block_messages_json(blockIndex: number): string;
  raw_message(channelId: number, timeNs: number): string;
  /** 时刻 t 的最新消息 logTime（轻量，只查索引） */
  latest_log_time?(channelId: number, timeNs: number): number;
  /** 消息原始字节（不做 base64 包裹） */
  raw_message_bytes?(channelId: number, timeNs: number): Uint8Array;
  /** maxBlocks > 0 且窗口内的块比它多时只读均匀抽取的这些块（结果带 sampled / blocksRead / blocksTotal） */
  numeric_series(channelId: number, t0: number, t1: number, path: string, filter: string, maxBlocks?: number): string;
  /** 某通道所在轨在 [t0,t1] 内的数据量（只看索引）：{blocks,bytes,messages}——字节数与消息数按整块算（含同轨的其它通道） */
  channel_window_stats_json?(channelId: number, t0: number, t1: number): string;
  load_manifest?(bytes: Uint8Array): void;
  pointcloud_framed?(channelId: number, timeNs: number): Uint8Array;
  pointcloud_message?(channelId: number, timeNs: number): string;
  tf_snapshot?(channelId: number, timeNs: number, fixedFrame: string, maxBlocks: number): string;
  add_tf_history?(channelId: number, logTimeNs: bigint, bytes: Uint8Array): void;
  /** 多个 TF 通道合并成一张树（如 ROS 的 /tf 与 /tf_static）；返回值与 tf_snapshot 同形 */
  tf_snapshot_multi?(channelIds: Uint16Array, timeNs: number, fixedFrame: string, maxBlocks: number): string;
  image_message?(channelId: number, timeNs: number): string;
  /** 字节直通的图像：[u32 头长度][JSON 头][图像字节]（见 imageFetch.ts） */
  image_message_bytes?(channelId: number, timeNs: number): Uint8Array;
  log_messages?(channelId: number, timeNs: number, max: number): string;
  pack_paths_for_channels?(channelIds: Uint16Array): string;
  query_messages?(channelId: number, t0: number, t1: number, filter: string, limit: number): string;
  ros_decode_message?(channelId: number, timeNs: number): string;
  /** Private recording schema envelope, used to decode raw query rows. */
  target_schema?(channelId: number): Uint8Array | undefined;
  /** K3：实时流独立解码（schema 定义 + 负载字节 → JSON 值） */
  decode_live_image?(id:number, topic:string, time:number, encoding:string, schema:string, data:Uint8Array): Uint8Array;
  decode_live_pointcloud2?(data:Uint8Array): Uint8Array;
  decode_live_message?(encoding: string, schema_encoding: string, schema_text: string, type_name: string, data: Uint8Array): string;
  /** PointCloud2 二进制直通：首 4 字节为点数，随后 f32 xyz+rgbа（28B/点） */
  ros_pointcloud2_framed?(channelId: number, timeNs: number): Uint8Array;
  ros_pointcloud2_vertices?(channelId: number, timeNs: number): Uint8Array;
  // ---- XVP 流式实时（P2）----
  apply_index_delta?(bytes: Uint8Array): string;
  add_block?(packPath: string, offset: number, bytes: Uint8Array): void;
  gc_blocks_before?(timeNs: number): number;
  live_stats_json?(): string;
}

let modulePromise: Promise<XvModule> | null = null;
let compiled: WebAssembly.Module | undefined;

// Only the compiled code crosses the worker boundary. WebAssembly instances,
// their linear memories and their package indexes remain thread-local.
export function compiledReader() { return compiled; }

async function compileReader() {
  // Keep the URL relative to the importing module so Vite resolves it for
  // development, hashed production assets, /app/ and desktop builds alike.
  const response = await fetch(new URL("./wasm-pkg/xv_wasm_bg.wasm", import.meta.url));
  if (!response.ok) throw Error(`WASM HTTP ${response.status}`);
  if (typeof WebAssembly.compileStreaming === "function" &&
      response.headers.get("content-type")?.toLowerCase() === "application/wasm")
    return WebAssembly.compileStreaming(response);
  return WebAssembly.compile(await response.arrayBuffer());
}

export function loadXvModule(shared?: WebAssembly.Module): Promise<XvModule> {
  if (!modulePromise) {
    modulePromise = Promise.all([import("./wasm-pkg/xv_wasm.js"), shared ?? compileReader()])
      .then(async ([glue, module]) => {
        const g = glue as unknown as GlueModule;
        await g.default({module_or_path:module});
        compiled = module;
        return { XvpPackage: g.XvpPackage, bundle_dir: glue.bundle_dir };
      }).catch(error => {
        // A transient network failure must not poison every later open.
        modulePromise = null;
        throw error;
      });
  }
  return modulePromise;
}

/** Match the WASM diagnostic independently of the UI locale. */
export function missingTf(reason: string) {
  return reason === "回扫窗口内无 TF 消息"; // i18n-ignore: internal WASM error, rendered with tf.noData
}
