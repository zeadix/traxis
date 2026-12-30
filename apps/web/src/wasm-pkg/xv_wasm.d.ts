/* tslint:disable */
/* eslint-disable */

/**
 * 打开的 XVP 包（内存字节源）。
 */
export class XvpPackage {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * 写入一个实时块（BLOCK 消息载荷）：按 pack 内绝对偏移落到内存 pack。
     * 偏移空洞用 0 填充（块按序到达时无空洞）。
     */
    add_block(pack_path: string, offset: number, bytes: Uint8Array): void;
    /**
     * 按需补充 pack 字节（远程渐进加载）。超出预算时自动 LRU 淘汰。
     */
    add_pack(path: string, bytes: Uint8Array): void;
    /**
     * 装载稀疏 pack 的连续页：startPage 起、bytes 为这些页拼接的数据（末页可短）。
     * 返回装载的字节数。写入后若稀疏页总量超出预算，按滑动窗口回收（本次写入的页受保护）。
     */
    add_pack_pages(path: string, start_page: number, bytes: Uint8Array): number;
    /**
     * Supply an authentic, timestamped transform from before the current MCAP window.
     */
    add_tf_history(channel_id: number, log_time_ns: bigint, data: Uint8Array): void;
    /**
     * 应用增量索引（XVIDXS001，规范 §7.2）：重放并合并到当前索引。
     * 返回本次应用/跳过的记录数（流式截断容忍）。
     */
    apply_index_delta(bytes: Uint8Array): string;
    /**
     * 结构化轨某块的消息 JSON（调试/原始面板用；大消息建议走二进制接口）。
     */
    block_messages_json(block_index: number): string;
    /**
     * 这个通道在时刻 time_ns 所在的数据块现在读不到（未声明 / 稀疏缺页）。只看索引，极轻——
     * 预热前先问它：数据都在，就不必把面板的查询再重跑一遍。
     * 通道不存在 / 未入轨 / 视频轨返回 false（查询自己会给出明确的错误）。
     */
    channel_block_missing(channel_id: number, time_ns: number): boolean;
    channel_count(): number;
    /**
     * 某通道所在轨在 [t0,t1] 内的数据量：{"blocks","bytes","messages"}——字节数与消息数按整块算（含同轨的其它通道）。
     * 通道不存在 / 未入轨返回全 0。
     */
    channel_window_stats_json(channel_id: number, t0: number, t1: number): string;
    /**
     * 通道清单（JSON 数组：[{id,topic,encoding,trackId,kind,schemaName}]）。
     */
    channels_json(): string;
    /**
     * Called only on an automatic forward transition within the same file.
     * A fresh open, seek or loop does not inherit the previous playhead.
     */
    continue_mcap(previous: XvpPackage, boundary_ns: number): void;
    /**
     * 一条视频轨已装载（GOP 字节齐全）的时间段，供缓冲前沿显示：[[起 ns, 止 ns], ...]，相邻段合并。
     * 按 GOP 走。曾由 TS 侧对每一帧各查一次 GOP（当时那次查询还是平方级）：一小时的录制每轨两万多帧，
     * 一次刷新要算几十秒，而请求每秒一个——worker 被占满，视频帧请求永远排不上队。
     */
    covered_spans_json(track_id: number): string;
    /**
     * 声明一个稀疏 pack（E1 原型）：总长与页大小已知，页数据随后按需装载。
     * 已存在（稠密或稀疏）时不动。
     */
    declare_pack(path: string, total_len: number, page_size: number): void;
    decode_live_image(channel_id: number, topic: string, t: number, encoding: string, schema: string, data: Uint8Array): Uint8Array;
    /**
     * ROS 消息解码：按通道 schema 的 .msg 定义把 CDR 字节解成 JSON。
     * 返回 JSON：{type, frameId?, value, schemaLines}
     * schema 编码必须是 ros2msg/ros1msg（其它编码返回错误）。
     * K3：独立 ROS 消息解码（实时流用）——schema 定义 + wire 编码 + 负载字节 → JSON 值。
     * encoding: 消息编码（cdr/ros1）；schema_encoding: 定义编码（ros2msg/ros1msg）；
     * schema_text: 消息定义全文；type_name: 类型名；data: 负载字节。
     */
    decode_live_message(encoding: string, schema_encoding: string, schema_text: string, type_name: string, data: Uint8Array): string;
    decode_live_pointcloud2(data: Uint8Array): Uint8Array;
    end_time_ns(): number;
    /**
     * 帧数。
     */
    frame_count(track_id: number): number;
    /**
     * 视频轨在帧表里的起始下标（`frame_pts` / `frame_is_keyframe` 用的是全包统一的帧下标）。
     */
    frame_first(track_id: number): number;
    /**
     * 帧是否关键帧。
     */
    frame_is_keyframe(frame_index: number): boolean;
    /**
     * 帧 pts（纳秒）。
     */
    frame_pts(frame_index: number): number;
    /**
     * 一帧自己的字节在 pack 里的区间：`{"path","offset","length"}`（GOP 起点 + 帧在 GOP 内的偏移）。
     * N5：TS 侧据此只取这一帧所在的页，不等整个 GOP。
     */
    frame_range_for_frame(frame_index: number): string;
    /**
     * 裁剪缓冲：丢弃指定时间之前的块（内存上限控制）。
     * 返回丢弃的块数。
     */
    gc_blocks_before(time_ns: number): number;
    /**
     * 帧所属 GOP 的首帧下标（即关键帧；解码起点）。
     */
    gop_first_frame(frame_index: number): number;
    /**
     * 帧所在 GOP 的 pack 区间（E1：TS 侧据此按页拉取）。
     */
    gop_range_for_frame(frame_index: number): string;
    /**
     * 包是否已有该 pack 数据。
     */
    has_pack(path: string): boolean;
    /**
     * 图像通道在时刻 t 的最新消息 → JSON {frameId, format, size, base64, width, height, pixelEncoding}，
     * 前端把 base64 解成 Blob 直接喂 <img>。大图走 [`XvpPackage::image_message_bytes`]：那条不过 base64。
     */
    image_message(channel_id: number, time_ns: number): string;
    /**
     * 图像通道在时刻 t 的最新消息，字节直通：
     * `[u32 小端：JSON 头的长度][JSON 头][图像字节]`。JSON 头同 image_message，只是没有 base64。
     * wasm-bindgen 把 `Vec<u8>` 交成 Uint8Array（一次拷贝），前端把图像那一段做成 Blob——
     * 原先一帧原始图像要 base64（体积 ×1.33）再裹进 JSON，1080p 一帧 8 MB 的字符串。
     */
    image_message_bytes(channel_id: number, time_ns: number): Uint8Array;
    /**
     * 时刻 t 的最新消息 logTime（只查索引，极轻量；用于"消息没变就别重新解析"）。
     *
     * 快路径：块二级索引按通道二分，零解压、零消息解析（此前每次调用都会
     * 解压该通道整块的全部 cell，是 3D 面板多通道播放掉帧的主因）。
     */
    latest_log_time(channel_id: number, time_ns: number): number;
    /**
     * 当前索引摘要（实时面板显示）。
     */
    live_stats_json(): string;
    /**
     * 解析 manifest.json（v2+ 格式）。容错：缺字段/旧 manifest 直接成功且注入为空。
     */
    load_manifest(manifest_bytes: Uint8Array): void;
    /**
     * 日志面板：回扫当前块（含前 1 块）收集通道消息文本。
     * 返回 JSON：{messages:[{t,text,size,level}], scanned:N}；level（debug/info/warn/error/fatal）
     * 只在认出消息形状时给（见 logs.rs），前端没有它就按正文猜。
     */
    log_messages(channel_id: number, time_ns: number, max: number): string;
    /**
     * 数值 API 统一 f64：wasm-bindgen 对 u64 返回 BigInt，
     * JS 侧与 Number 混算易出错；UI 用 f64（纳秒 > 2^53 的精度损失 ~0.1ns 可接受）。
     */
    message_count(): number;
    /**
     * [offset, offset+len) 里缺失的页号（JSON 数组）。稠密 pack 返回空数组。
     */
    missing_pages(path: string, offset: number, len: number): string;
    /**
     * 打开包：传入 index.bin 全量字节 + 各 pack 字节（键为包内相对路径）。
     * JS 侧负责：manifest 检查 -> index.bin 下载 -> pack 按需下载后重新调用
     * `add_pack` 或在此处全量提供。
     */
    constructor(index_bytes: Uint8Array);
    /**
     * 创建空包（流式实时读取用）；后续用 apply_index_delta + add_block 填充。
     */
    static new_live(): XvpPackage;
    /**
     * 登记播放头：某轨当前解码到的帧。滑动窗口回收以它为锚——取页路径在拉取**之前**登记，
     * 这样 seek 到新位置时旧窗口立即失效，新位置附近（当前 GOP + 预取 + 回看）受保护。
     */
    note_playhead(frame_index: number): void;
    /**
     * 结构化通道在时刻 t 的最新消息（Raw 面板）：JSON 含 base64 数据。
     * 数值序列提取（Plot 面板）：
     * path = "__size" 为消息尺寸曲线（任何通道可用）；
     * 其他 path 按 JSON 字段路径提取（a.b.0.c，数组用数字下标），仅 json 编码消息。
     *
     * 稀疏包缺页时把查询范围内缺的块一次登记完再报错（见 take_faults_json），
     * 调用方按页取回后重跑，不必每缺一块一个来回。
     *
     * max_blocks > 0 且窗口内的块比它多时只读均匀抽取的这么多块（首尾都在），结果多出
     * sampled / blocksRead / blocksTotal——概览曲线不必读完整条轨，传输量有界。
     */
    numeric_series(channel_id: number, t0: number, t1: number, path: string, filter: string, max_blocks: number): string;
    /**
     * 当前 pack 缓存占用（字节）与预算。
     */
    pack_budget_stats(): string;
    /**
     * 稀疏 pack 的已装载字节区间（E6 缓冲前沿可视化）：合并相邻页成
     * [[start,end],...]（字节区间，含头不含尾）。稠密/未声明的 pack 返回空数组。
     */
    pack_coverage(path: string): string;
    /**
     * 按需加载：给定通道 id 列表，返回这些通道所在轨道需要的 pack 文件路径（JSON 数组）。
     * 前端据当前布局绑定的面板通道调用，只下载用得到的 pack。
     */
    pack_paths_for_channels(channel_ids: Uint16Array): string;
    /**
     * 需要的 pack 文件名（用于 JS 侧预取决策）。
     */
    pack_paths_json(): string;
    /**
     * pack 已装载字节数（稀疏）；稠密 pack 返回整包大小。
     */
    pack_resident_bytes(path: string): number;
    /**
     * Only copy a cached delta if it fits the remaining compressed packet budget.
     */
    peek_video_delta(frame_index: number, remaining: number): Uint8Array | undefined;
    /**
     * Speculative access must not register a fault, move the eviction
     * window, or promote speculative pages over a real playback read.
     */
    peek_video_keyframe(frame_index: number): Uint8Array | undefined;
    /**
     * 点云通道在时刻 t 的最新消息：foxglove.PointCloud（protobuf）/
     * sensor_msgs/PointCloud2（CDR）→ 小端 u32 头长度 + JSON 元数据 + 原始点字节。
     */
    pointcloud_framed(channel_id: number, time_ns: number): Uint8Array;
    /**
     * 预热：把这些通道在时刻 time_ns 所在的数据块登记为缺页（只登记；返回值与 take_faults_json 同形，
     * 取走即清）。调用方按页取回后，面板对这些通道的点查询就不必先失败一次。只看索引，不读数据。
     */
    prefetch_channel_blocks_json(channel_ids: Uint16Array, time_ns: number): string;
    /**
     * 查询面板：在 [t0,t1] 内按 xv-query 表达式过滤某通道消息。
     * 返回 JSON：{total, matched, messages:[{t,size,base64}]}（≤ limit 条，按时间升序）。
     */
    query_messages(channel_id: number, t0: number, t1: number, filter: string, limit: number): string;
    /**
     * 结构化通道在时刻 t 的最新消息（Raw 面板）。
     */
    raw_message(channel_id: number, time_ns: number): string;
    /**
     * 消息原始字节（不做 base64 包裹）。
     * 场景面板高频解析用：省掉 base64 编解码与 JSON 外壳解析（大消息可达数 MB）。
     */
    raw_message_bytes(channel_id: number, time_ns: number): Uint8Array;
    ros_decode_message(channel_id: number, time_ns: number): string;
    /**
     * Same vertex layout, followed by the ROS frame id in UTF-8.
     */
    ros_pointcloud2_framed(channel_id: number, time_ns: number): Uint8Array;
    /**
     * PointCloud2 二进制直通（P5 性能）：跳过 JSON/base64，直接返回
     * 交错顶点缓冲 [x,y,z, r,g,b,a] × N（f32，28 字节/点）。
     * 输出格式与 web 端 decodePointCloud 的 vertexData 完全一致，可直接喂渲染器。
     * 返回：Uint8Array（首 4 字节为点数 u32 LE，随后为顶点数据）。
     */
    ros_pointcloud2_vertices(channel_id: number, time_ns: number): Uint8Array;
    /**
     * seek：返回视频帧命中（JSON: {trackId: frameIndex}）。
     * 结构化消息快照经 `block_messages` 按需读取。
     */
    seek_video(time_ns: number): string;
    /**
     * 按块懒加载开关：开启后，读不到的 pack 数据（未声明 / 稀疏缺页）会登记为缺页，
     * 调用方用 take_faults_json 取走、按页取回、重跑查询。稀疏模式打开包时设置。
     */
    set_block_lazy(on: boolean): void;
    /**
     * 设置 pack 缓存预算（字节）。超预算自动淘汰最久未用的 pack。
     */
    set_pack_budget(bytes: number): void;
    /**
     * 设置稀疏页预算（字节）；下限 SPARSE_BUDGET_MIN。设小了立即回收。
     */
    set_sparse_budget(bytes: number): void;
    /**
     * 稀疏页预算诊断：{"used","budget","evictedBytes","evictedPages"}。
     */
    sparse_budget_stats(): string;
    /**
     * 稀疏 pack 的总长与页大小（未声明返回 0）。
     */
    sparse_pack_info(path: string): string;
    start_time_ns(): number;
    /**
     * 取走自上次以来登记的全部缺页区间：[["pack 路径", 偏移, 长度], ...]（取走即清空）。
     * 调用方按页取回，然后重跑查询。
     */
    take_faults_json(): string;
    /**
     * A bounded schema definition for decoding the exact bytes of a query row.
     * The encoding and name precede the schema data, each terminated by NUL.
     */
    target_schema(channel_id: number): Uint8Array | undefined;
    /**
     * TF 快照（单个通道）。见 tf_snapshot_multi。
     */
    tf_snapshot(channel_id: number, time_ns: number, fixed_frame: string, max_blocks: number): string;
    /**
     * TF 快照：把多个 TF 通道（如 ROS 的 /tf 与 /tf_static）的变换合并成一张树，
     * 求值全部帧相对 fixed_frame（空串 = 自动根）的列主序 mat4。
     *
     * 每个通道各取「播放头之前最近的有消息的块」（见 latest_tf_block），再往前回扫至多
     * max_blocks-1 个块；按整块算，块内的消息不再按播放头筛。所以 /tf_static 这类只在录制
     * 开头发了一条的通道，在任何播放头位置都能取到；播放头之后才出现的变换取不到。
     * 同一个 child 在多个通道里都出现时，保留 logTime 最新的一条。
     * JSON 通道直接解析；ROS1 / ROS2 的 tf2_msgs/TFMessage 按定义解码。
     *
     * 返回 JSON：{fixed, scanBlocks, messages, warnings, frames:{name:{parent,ageNs,mat4}}}
     */
    tf_snapshot_multi(channel_ids: Uint16Array, time_ns: number, fixed_frame: string, max_blocks: number): string;
    track_count(): number;
    /**
     * Index only, one row per track in tracks_json order. Each row contains
     * track ID, messages, block bytes, raw and stored payload bytes, first
     * and last block times (ns). Empty tracks have no time range.
     */
    track_totals(): BigUint64Array;
    /**
     * 轨道清单（JSON）。
     */
    tracks_json(): string;
    /**
     * 读取视频轨 extradata（参数集，长度前缀 NAL）。
     */
    video_extradata(track_id: number): Uint8Array;
    /**
     * 读取一帧视频（长度前缀 NAL 字节），供 WebCodecs VideoDecoder。
     */
    video_frame(track_id: number, frame_index: number): Uint8Array;
    /**
     * 只读一帧自己的字节（长度前缀 NAL），不等整个 GOP 的页到位。
     * 与 `video_frame` 的区别：`video_frame` 要先读出整个 GOP 负载（稀疏模式下 GOP 的页得全部装载），
     * 这里只读这一帧所在的页。高倍速只出关键帧、暂停态 seek 先出关键帧用。缺页同样登记，调用方取回后重调。
     */
    video_frame_alone(frame_index: number): Uint8Array;
    /**
     * 按块懒加载是否开启（loader 据此决定 pack 是整包装载还是只声明）。
     */
    readonly block_lazy: boolean;
}

/**
 * E5：解析 .xvp bundle（ZIP，store）尾部的中央目录。
 * 输入为文件尾部的字节（须包含完整中央目录并以文件尾结尾）；
 * 输出 JSON [{name, offset, len}]，offset/len 为文件内绝对偏移（数据起始/长度）。
 * 中央目录没完整落在输入里时报 `central directory not in tail`——调用方加大尾部窗口再取。
 */
export function bundle_dir(tail_bytes: Uint8Array): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_xvppackage_free: (a: number, b: number) => void;
    readonly bundle_dir: (a: number, b: number) => [number, number, number, number];
    readonly xvppackage_add_block: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly xvppackage_add_pack: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly xvppackage_add_pack_pages: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly xvppackage_add_tf_history: (a: number, b: number, c: bigint, d: number, e: number) => void;
    readonly xvppackage_apply_index_delta: (a: number, b: number, c: number) => [number, number, number, number];
    readonly xvppackage_block_lazy: (a: number) => number;
    readonly xvppackage_block_messages_json: (a: number, b: number) => [number, number, number, number];
    readonly xvppackage_channel_block_missing: (a: number, b: number, c: number) => number;
    readonly xvppackage_channel_count: (a: number) => number;
    readonly xvppackage_channel_window_stats_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly xvppackage_channels_json: (a: number) => [number, number];
    readonly xvppackage_covered_spans_json: (a: number, b: number) => [number, number];
    readonly xvppackage_declare_pack: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly xvppackage_decode_live_image: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number, number, number];
    readonly xvppackage_decode_live_message: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number, number, number];
    readonly xvppackage_decode_live_pointcloud2: (a: number, b: number, c: number) => [number, number, number, number];
    readonly xvppackage_end_time_ns: (a: number) => number;
    readonly xvppackage_frame_count: (a: number, b: number) => number;
    readonly xvppackage_frame_first: (a: number, b: number) => number;
    readonly xvppackage_frame_is_keyframe: (a: number, b: number) => number;
    readonly xvppackage_frame_pts: (a: number, b: number) => number;
    readonly xvppackage_frame_range_for_frame: (a: number, b: number) => [number, number];
    readonly xvppackage_gc_blocks_before: (a: number, b: number) => number;
    readonly xvppackage_gop_first_frame: (a: number, b: number) => number;
    readonly xvppackage_gop_range_for_frame: (a: number, b: number) => [number, number];
    readonly xvppackage_has_pack: (a: number, b: number, c: number) => number;
    readonly xvppackage_image_message: (a: number, b: number, c: number) => [number, number, number, number];
    readonly xvppackage_image_message_bytes: (a: number, b: number, c: number) => [number, number, number, number];
    readonly xvppackage_latest_log_time: (a: number, b: number, c: number) => number;
    readonly xvppackage_live_stats_json: (a: number) => [number, number];
    readonly xvppackage_load_manifest: (a: number, b: number, c: number) => void;
    readonly xvppackage_log_messages: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly xvppackage_message_count: (a: number) => number;
    readonly xvppackage_missing_pages: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly xvppackage_new: (a: number, b: number) => [number, number, number];
    readonly xvppackage_new_live: () => number;
    readonly xvppackage_note_playhead: (a: number, b: number) => void;
    readonly xvppackage_numeric_series: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number, number, number];
    readonly xvppackage_pack_budget_stats: (a: number) => [number, number];
    readonly xvppackage_pack_coverage: (a: number, b: number, c: number) => [number, number];
    readonly xvppackage_pack_paths_for_channels: (a: number, b: number, c: number) => [number, number];
    readonly xvppackage_pack_paths_json: (a: number) => [number, number];
    readonly xvppackage_pack_resident_bytes: (a: number, b: number, c: number) => number;
    readonly xvppackage_peek_video_delta: (a: number, b: number, c: number) => [number, number];
    readonly xvppackage_peek_video_keyframe: (a: number, b: number) => [number, number];
    readonly xvppackage_pointcloud_framed: (a: number, b: number, c: number) => [number, number, number, number];
    readonly xvppackage_prefetch_channel_blocks_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly xvppackage_query_messages: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly xvppackage_raw_message: (a: number, b: number, c: number) => [number, number, number, number];
    readonly xvppackage_raw_message_bytes: (a: number, b: number, c: number) => [number, number, number, number];
    readonly xvppackage_ros_decode_message: (a: number, b: number, c: number) => [number, number, number, number];
    readonly xvppackage_ros_pointcloud2_framed: (a: number, b: number, c: number) => [number, number, number, number];
    readonly xvppackage_ros_pointcloud2_vertices: (a: number, b: number, c: number) => [number, number, number, number];
    readonly xvppackage_seek_video: (a: number, b: number) => [number, number];
    readonly xvppackage_set_block_lazy: (a: number, b: number) => void;
    readonly xvppackage_set_pack_budget: (a: number, b: number) => void;
    readonly xvppackage_set_sparse_budget: (a: number, b: number) => void;
    readonly xvppackage_sparse_budget_stats: (a: number) => [number, number];
    readonly xvppackage_sparse_pack_info: (a: number, b: number, c: number) => [number, number];
    readonly xvppackage_start_time_ns: (a: number) => number;
    readonly xvppackage_take_faults_json: (a: number) => [number, number];
    readonly xvppackage_target_schema: (a: number, b: number) => [number, number];
    readonly xvppackage_tf_snapshot: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly xvppackage_tf_snapshot_multi: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly xvppackage_track_count: (a: number) => number;
    readonly xvppackage_track_totals: (a: number) => [number, number];
    readonly xvppackage_tracks_json: (a: number) => [number, number];
    readonly xvppackage_video_extradata: (a: number, b: number) => [number, number];
    readonly xvppackage_video_frame: (a: number, b: number, c: number) => [number, number, number, number];
    readonly xvppackage_video_frame_alone: (a: number, b: number) => [number, number, number, number];
    readonly xvppackage_continue_mcap: (a: number, b: number, c: number) => void;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
