/**
 * 扩展提供的数据源（X1.4）：数据源扩展往宿主推消息，这里把它们攒成一个可回放的源。
 *
 * 与 LiveDataSource 的区别：时间用的是消息自带的 logTimeNs（不是到达时刻），全部保留（不是环形缓冲），
 * 所以能拖回去看；面板侧实现 DataSource 的同一个子集。视频使用独立索引，TF 按选中通道查询。
 * json 通道的消息值直接是解析后的对象；cdr / ros1 在进来时用 wasm 解一次（要带 schema）。
 */
import {RecordingMedia} from "./recordingMedia.ts";
import type { XvpPackage } from "../wasm";
import type { ExtPublished } from "./host";

export interface ExtChannelInfo {
  id: number;
  topic: string;
  encoding: string;
  schemaName: string;
  schema?: string;
}

interface ExtMessage {
  tNs: number;
  bytes?: Uint8Array;
  size: number;
  value: unknown;
}

/** 每个通道的消息数上限：扩展失控时不把内存吃光 */
const MAX_PER_CHANNEL = 500_000;

const utf8 = new TextEncoder();
function jsonBytes(value: unknown) {
  return utf8.encode(JSON.stringify(value));
}
function encoded(m: ExtMessage) {
  const bytes = m.bytes ?? jsonBytes(m.value);
  let str = "";
  for (let i = 0; i < bytes.length; i += 8192) str += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(str);
}

/** 不支持的查询返回空对象（面板渲染路径抛错会卸载整棵树，所以一律不抛） */
function unsupported(): string {
  return "{}";
}

/** 按路径取值（"a.b.0.c"；数组下标数字） */
export function pathValue(value: unknown, path: string): unknown {
  if (!path) return undefined;
  let cur: unknown = value;
  for (const seg of path.split(".")) {
    if (cur === null || cur === undefined) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

const isSceneSchema = (n: string) => /SceneUpdate|Marker|PointCloud2|Pose|Odometry|Path|Polygon/i.test(n);
const isLogSchema = (n: string) => /Log$|foxglove\.Log|TextAnnotation/i.test(n);

type RejectReason = "ext.orderError" | "ext.invalid" | "ext.full" | "ext.closed";

export class ExtDataSource {
  readonly kind = "ext" as const;
  readonly baseUrl: string;
  /** 内容变了（新消息 / 完成）就加一：面板的查询 effect 以数据源身份为依赖，重取一次就换个门面 */
  version = 0;
  private mod: XvpPackage | null = null;
  private channels = new Map<number, ExtChannelInfo>();
  private topics = new Map<string, ExtChannelInfo>();
  private messages = new Map<number, ExtMessage[]>();
  private finished = false;
  private media = new RecordingMedia();

  private noteTransform(topic:string, t:number, value:unknown) {
    const ch=this.topics.get(topic)!;
    if (/(^|\/)tf(_static)?$/.test(topic) || /FrameTransform|TFMessage|TransformStamped/.test(ch.schemaName))
      this.media.transform(ch.id,topic,t,value);
  }

  videoTracks() {return this.media.info();}

  private rejected = new Map<string, Map<RejectReason, number>>();
  rejectedCount = 0;
  rejectionStats() {
    return Array.from(this.rejected, ([topic, counts]) =>
      Array.from(counts, ([reason, count]) => ({topic, reason, count}))).flat();
  }

  private reject(topic: string, reason: RejectReason): undefined {
    this.rejectedCount++;
    // Do not allow invalid publishers to create an unbounded error log.
    if (this.rejected.size >= 256 && !this.rejected.has(topic)) topic = "…";
    let counts = this.rejected.get(topic);
    if (!counts) this.rejected.set(topic, counts = new Map());
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
    this.version++;
    return undefined;
  }

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  /** 只用 wasm 的无状态解码（XvpPackage::new_live 的空实例即可） */
  setWasm(pkg: XvpPackage): void {
    this.mod = pkg;
  }

  get isFinished(): boolean {
    return this.finished;
  }

  private writable(m: Omit<ExtPublished, "base64">) {
    if (this.finished) return this.reject(m.topic, "ext.closed");
    if (!m.topic || !m.encoding || !Number.isFinite(m.logTimeNs)) return this.reject(m.topic, "ext.invalid");
    let ch = this.topics.get(m.topic);
    if (!ch) {
      ch = { id: this.channels.size + 1, topic: m.topic, encoding: m.encoding, schemaName: m.schemaName ?? "", schema: m.schema };
      this.channels.set(ch.id, ch);
      this.topics.set(ch.topic, ch);
      this.messages.set(ch.id, []);
    } else if (ch.encoding !== m.encoding || (m.schemaName && ch.schemaName && m.schemaName !== ch.schemaName)
      || (ch.schema && m.schema && ch.schema !== m.schema)) return this.reject(m.topic, "ext.invalid");
    else if (m.schema && !ch.schema) ch.schema = m.schema;
    const list = this.messages.get(ch.id)!;
    const last = list[list.length - 1];
    if (last && m.logTimeNs < last.tNs) return this.reject(m.topic, "ext.orderError");
    if (list.length >= MAX_PER_CHANNEL) return this.reject(m.topic, "ext.full");
    return list;
  }

  // Local decoders hand off immutable JSON values. Avoid keeping a second
  // binary copy and a base64 string per sample just for the raw inspector.
  ingestJson(topic: string, schemaName: string, logTimeNs: number, value: unknown, size?: number): boolean {
    const list = this.writable({ topic, schemaName, logTimeNs, encoding: "json" });
    if (!list) return false;
    this.noteTransform(topic,logTimeNs,value);
    list.push({ tNs: logTimeNs, size: size ?? jsonBytes(value).length, value });
    this.version++;
    return true;
  }

  /** Local decoders transfer immutable wire bytes and the corresponding decoded value.
   * Keep both views of one message. Only raw_message needs a base64 representation. */
  ingestDecoded(m: Omit<ExtPublished, "base64">, bytes: Uint8Array, value: unknown): boolean {
    if (!m.encoding || m.encoding === "json" || !bytes.byteLength || value == null) return false;
    const channel = this.topics.get(m.topic);
    if (channel && (channel.encoding !== m.encoding || channel.schemaName !== (m.schemaName ?? ""))) return false;
    const list = this.writable(m);
    if (!list) return false;
    this.noteTransform(m.topic,m.logTimeNs,value);
    list.push({ tNs: m.logTimeNs, size: bytes.byteLength, bytes, value });
    this.version++;
    return true;
  }

  /** 扩展推来一条消息。时间早于同一话题上一条的会被丢掉（协议里的约定）。返回是否收下了。 */
  ingest(m: ExtPublished): boolean {
    const video = m.encoding==="xvp-avc" || m.encoding==="xvp-hevc";
    if (!!m.video!==video || (video && m.base64.length>16*1024*1024)) {
      this.reject(m.topic,"ext.invalid");
      return false;
    }
    if (video && this.media.usage + Math.floor(m.base64.length*3/4) - (m.base64.endsWith("==")?2:m.base64.endsWith("=")?1:0) > this.media.limit) {
      this.reject(m.topic, "ext.full");
      return false;
    }
    let bin: string;
    try { bin = atob(m.base64); }
    catch { this.reject(m.topic, "ext.invalid"); return false; }
    const list = this.writable(m);
    if (!list) return false;
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    if(m.video){
      const id=this.channelIdOf(m.topic)!;
      if(!this.media.add(id,m.encoding,m.video,bytes)){
        if(!list.length){
          this.topics.delete(m.topic);
          this.channels.delete(id);
          this.messages.delete(id);
        }
        this.reject(m.topic, "ext.invalid");
        return false;
      }
    }
    let value: unknown = null;
    if (m.encoding === "json") {
      try {
        value = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        value = null;
      }
    } else if ((m.encoding === "cdr" || m.encoding === "ros1") && m.schema && this.mod?.decode_live_message) {
      try {
        value = (JSON.parse(this.mod.decode_live_message(m.encoding, "ros2msg", m.schema, m.schemaName ?? "", bytes)) as { value?: unknown }).value ?? null;
      } catch {
        value = null;
      }
    }
    this.noteTransform(m.topic,m.logTimeNs,value);
    list.push({ tNs: m.logTimeNs, bytes, size: bytes.length, value });
    this.version++;
    return true;
  }

  /** 扩展推完了 */
  finish(): void {
    this.media.finish();
    this.finished = true;
    this.version++;
  }

  channelIdOf(topic: string): number | null {
    return this.topics.get(topic)?.id ?? null;
  }

  /** 时刻 t（含）之前最新一条消息的下标；没有返回 -1 */
  private latestIndex(channelId: number, tNs: number): number {
    const list = this.messages.get(channelId);
    if (!list || list.length === 0) return -1;
    let lo = 0;
    let hi = list.length - 1;
    if (list[0].tNs > tNs) return -1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (list[mid].tNs <= tNs) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  // Subtracting one nanosecond is a no-op for many epoch timestamps.
  // Find the first equal entry even when there are repeated timestamps.
  private lowerBound(list: ExtMessage[], time: number) {
    let lo = 0, hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (list[mid].tNs < time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private range(): { startNs: number; endNs: number } {
    let startNs = Number.POSITIVE_INFINITY;
    let endNs = Number.NEGATIVE_INFINITY;
    for (const list of this.messages.values()) {
      if (!list.length) continue;
      startNs = Math.min(startNs, list[0].tNs);
      endNs = Math.max(endNs, list[list.length - 1].tNs);
    }
    for (const track of this.media.info()) {
      const first=this.media.first(track.id);
      startNs=Math.min(startNs,this.media.pts(first));
      endNs=Math.max(endNs,this.media.pts(first+track.frames-1));
    }
    return Number.isFinite(startNs) ? { startNs, endNs } : { startNs: 0, endNs: 0 };
  }

  // ---- DataSource 接口（面板用到的子集）----

  channels_json(): string {
    const items = [...this.channels.values()].map((c) => {
      const list = this.messages.get(c.id) ?? [];
      const paths = numericPathsOf(list[list.length - 1]?.value);
      const video=this.media.has(c.id);
      const rec = video ? "video" : isSceneSchema(c.schemaName) ? "scene3d" : isLogSchema(c.schemaName) ? "log" : paths.length > 0 ? "plot" : "raw";
      return JSON.stringify({
        id: c.id,
        topic: c.topic,
        encoding: c.encoding,
        trackId: video ? c.id : 0,
        kind: video ? "video" : "state",
        schemaName: c.schemaName,
        count: list.length,
        paths,
        summaries: [],
        recommendedPanel: rec,
        sceneBounds: null,
      });
    });
    return `[${items.join(",")}]`;
  }

  start_time_ns(): number {
    return this.range().startNs;
  }
  end_time_ns(): number {
    return this.range().endNs;
  }
  track_count(): number {
    return this.media.count;
  }
  channel_count(): number {
    return this.channels.size;
  }
  message_count(): number {
    let n = 0;
    for (const list of this.messages.values()) n += list.length;
    return n;
  }
  tracks_json(): string {
    return JSON.stringify(this.media.info());
  }
  pack_paths_json(): string {
    return "[]";
  }
  has_pack(): boolean {
    return true;
  }
  add_pack(): void {}
  declare_pack(): void {}
  add_pack_pages(): number {
    return 0;
  }
  pack_coverage(): string {
    return "[]";
  }
  pack_resident_bytes(): number {
    let n = 0;
    for (const list of this.messages.values()) for (const m of list) n += m.size;
    return n;
  }
  sparse_pack_info(): string {
    return '{"totalLen":0}';
  }
  missing_pages(): string {
    return "[]";
  }
  gop_range_for_frame(): string {
    return "{}";
  }
  frame_range_for_frame(): string {
    return "{}";
  }
  seek_video(time:number): string {return this.media.seek(time);}
  frame_count(track:number): number {return this.media.length(track);}
  frame_first(track:number): number {return this.media.first(track);}
  frame_pts(i:number): number {return this.media.pts(i);}
  frame_is_keyframe(i:number): boolean {return i>=0 && this.media.key(i)===i;}
  gop_first_frame(i:number): number {return this.media.key(i);}
  video_frame(track:number,i:number): Uint8Array {return this.media.frame(track,i);}
  video_extradata(track:number): Uint8Array {return this.media.config(track);}
  block_messages_json(): string {
    return "[]";
  }
  bundle_dir(): string {
    return "[]";
  }
  covered_spans_json(): string {
    return "[]";
  }
  set_block_lazy(): void {}
  take_faults_json(): string {
    return "[]";
  }
  channel_block_missing(): boolean {
    return false;
  }
  prefetch_channel_blocks_json(): string {
    return "[]";
  }
  pack_paths_for_channels(): string {
    return "[]";
  }
  channel_window_stats_json(channelId: number, t0: number, t1: number): string {
    let n = 0;
    let bytes = 0;
    const list = this.messages.get(channelId) ?? [];
    for (let i = this.lowerBound(list, t0); i < list.length && list[i].tNs <= t1; i++) {
      n++;
      bytes += list[i].size;
    }
    return JSON.stringify({ blocks: n ? 1 : 0, bytes, messages: n });
  }
  pointcloud_message(): string {
    return unsupported();
  }
  tf_snapshot(id:number,time:number,fixed:string,_blocks:number): string {
    return this.media.snapshot(Uint16Array.of(id),time,fixed);
  }
  tf_snapshot_multi(ids:Uint16Array,time:number,fixed:string,_blocks:number): string {
    return this.media.snapshot(ids,time,fixed);
  }
  ros_pointcloud2_vertices(): Uint8Array {
    return new Uint8Array(0);
  }
  load_manifest(): void {}

  raw_message(channelId: number, timeNs: number): string {
    const i = this.latestIndex(channelId, timeNs);
    const m = (this.messages.get(channelId) ?? [])[i];
    const ch = this.channels.get(channelId);
    if (!m || !ch) return "";
    return JSON.stringify({ channel: channelId, topic: ch.topic, t: m.tNs, size: m.size, base64: encoded(m) });
  }

  raw_message_bytes(channelId: number, timeNs: number): Uint8Array {
    const i = this.latestIndex(channelId, timeNs);
    const m = this.messages.get(channelId)?.[i];
    return m ? m.bytes ?? jsonBytes(m.value) : new Uint8Array(0);
  }

  image_message(channelId: number, timeNs: number): string {
    const i = this.latestIndex(channelId, timeNs);
    const m = (this.messages.get(channelId) ?? [])[i];
    const ch = this.channels.get(channelId);
    if (!m || !ch) return "";
    const v = m.value as { format?: string } | null;
    return JSON.stringify({ channel: channelId, topic: ch.topic, t: m.tNs, format: typeof v?.format === "string" ? v.format : "jpeg", size: m.size, base64: encoded(m) });
  }

  latest_log_time(channelId: number, timeNs: number): number {
    const i = this.latestIndex(channelId, timeNs);
    return i >= 0 ? (this.messages.get(channelId) ?? [])[i].tNs : -1;
  }

  /** Borrowed, immutable decoded snapshot. Callers must not modify any nested value. */
  decodedAt(channelId: number, timeNs: number): unknown {
    const i = this.latestIndex(channelId, timeNs);
    return this.messages.get(channelId)?.[i]?.value;
  }

  /** [t0, t1] 内按路径取数；filter 不支持（扩展的数据源没有表达式求值器），传了按没传处理 */
  numeric_series(channelId: number, t0: number, t1: number, path: string, _filter: string): string {
    const list = this.messages.get(channelId) ?? [];
    const from = this.lowerBound(list, t0);
    const times: number[] = [];
    const values: number[] = [];
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    let sum = 0;
    for (let i = from; i < list.length; i++) {
      const m = list[i];
      if (m.tNs > t1) break;
      const v = path === "__size" ? m.size : pathValue(m.value, path);
      if (typeof v !== "number" || !Number.isFinite(v)) continue;
      times.push(m.tNs);
      values.push(v);
      min = Math.min(min, v);
      max = Math.max(max, v);
      sum += v;
    }
    return JSON.stringify({ times, values, min: times.length ? min : 0, max: times.length ? max : 0, count: times.length, mean: times.length ? sum / times.length : 0 });
  }

  /** 解码后的值（Raw 面板 / 扩展 API 的 message()） */
  ros_decode_message(channelId: number, timeNs: number): string {
    const i = this.latestIndex(channelId, timeNs);
    const m = (this.messages.get(channelId) ?? [])[i];
    const ch = this.channels.get(channelId);
    return JSON.stringify({ type: ch?.schemaName ?? "", t: m?.tNs ?? 0, size: m?.size ?? 0, value: m?.value ?? null });
  }

  log_messages(channelId: number, timeNs: number, max: number): string {
    const list = this.messages.get(channelId) ?? [];
    const end = this.latestIndex(channelId, timeNs);
    const start = Math.max(0, end + 1 - max);
    const messages = list.slice(start, end + 1).map((m) => {
      const v = m.value as Record<string, unknown> | null;
      const msg = typeof v?.msg === "string" ? v.msg : typeof v?.message === "string" ? v.message : JSON.stringify(m.value);
      const level = typeof v?.level === "number" ? ["debug", "info", "warning", "error", "fatal"][Math.min(4, v.level)] : typeof v?.level === "string" ? v.level : "info";
      return { t: m.tNs, size: m.size, text: msg, level };
    });
    return JSON.stringify({ messages });
  }

  query_messages(channelId: number, t0: number, t1: number, _filter: string, limit: number): string {
    const list = this.messages.get(channelId) ?? [];
    const from = this.lowerBound(list, t0);
    const out: unknown[] = [];
    for (let i = from; i < list.length && out.length < limit; i++) {
      const m = list[i];
      if (m.tNs > t1) break;
      out.push({ t: m.tNs, value: m.value });
    }
    return JSON.stringify({ messages: out });
  }
}

/** 采样最新一条消息里的数值叶子路径（channels_json 的 paths 字段） */
function numericPathsOf(value: unknown): string[] {
  if (value === null || typeof value !== "object") return [];
  const out = new Set<string>();
  const walk = (v: unknown, prefix: string, depth: number) => {
    if (depth > 5 || v === null || typeof v !== "object") return;
    for (const [k, sub] of Object.entries(v as Record<string, unknown>)) {
      const p = prefix ? `${prefix}.${k}` : k;
      if (typeof sub === "number" && Number.isFinite(sub)) out.add(p);
      else if (sub && typeof sub === "object" && !Array.isArray(sub)) walk(sub, p, depth + 1);
      else if (Array.isArray(sub) && sub.length && typeof sub[0] === "number") out.add(p);
    }
  };
  walk(value, "", 0);
  return [...out].slice(0, 64);
}
