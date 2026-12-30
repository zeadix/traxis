import { isBridgeImage, unpackBridgeImage } from "./ros/bridgeImage.ts";
import {transformSnapshot,transformsOf,type Edge} from "./ros/transformTree.ts";
/** Bounded live history shared by timeline, sensors, plots and TF. */
import type { DataSource, DataSourceKind } from "./datasource";
import type { XvpPackage } from "./wasm";

export interface LiveChannelInfo {
  id: number;
  topic: string;
  type: string;
  encoding: string;
  schemaName: string;
  schema?: string;
}

export interface LiveMessage {
  tNs: number;
  /** 解码后的值（json 通道直接是对象；CDR/ros1 经 wasm 解码） */
  value: unknown;
  transforms?: Edge[];
  bytes: Uint8Array;
  size: number;
}

const RING_MAX = 2000; // 每通道环形缓冲上限（点）

/** 实时源子集之外的方法返回中性空值（绝不抛错——面板渲染路径异常会卸载整棵树） */
function unsupported(method: string): string {
  console.warn(`[live-ds] unsupported method: ${method}`);
  return "{}";
}

export class LiveDataSource implements Partial<DataSource> {
  readonly kind: DataSourceKind = "live";
  readonly baseUrl: string;
  /** Stateless message, image and cloud decoders. */
  private mod: XvpPackage | null = null;
  private channels = new Map<number, LiveChannelInfo>();
  private byTopic = new Map<string, number>();
  private nextId = 1;
  private rings = new Map<number, LiveMessage[]>();
  // Analysis subscriptions observe arrivals, including late or equal-time
  // packets, independently of the frozen display clock.
  private arrivals=new Map<number,Set<(message:LiveMessage)=>void>>();
  observeSamples(id:number,receive:(message:LiveMessage)=>void) {
    const set=this.arrivals.get(id)??new Set();
    this.arrivals.set(id,set);
    set.add(receive);
    return ()=>{
      set.delete(receive);
      if (!set.size) this.arrivals.delete(id);
    };
  }
  private observers = new Map<number, Set<(message: LiveMessage | null) => void>>();
  observe(id: number, receive: (message: LiveMessage | null) => void) {
    const group = this.observers.get(id) ?? new Set();
    group.add(receive);
    this.observers.set(id, group);
    return () => {
      group.delete(receive);
      if (!group.size) this.observers.delete(id);
    };
  }
  history(id: number, time: number, limit: number) {
    const ring = this.rings.get(id) ?? [];
    let end = ring.length;
    while (end && ring[end - 1].tNs > time) end--;
    return ring.slice(Math.max(0, end - limit), end);
  }
  get paused() {
    return this.frozenNow !== null;
  }
  private retained = 0;
  private oversized = 0;
  droppedOversize(){return this.oversized;}
  private latest: number | null = null;
  private windowNs = 30_000_000_000;
  private frozenNow: number | null = null;
  private staticTf = new Map<number, Map<string, Edge>>();

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  /** 注入 wasm 实例（CDR 解码用；XvpPackage::new_live 的空实例即可） */
  setWasm(pkg: XvpPackage): void {
    this.mod = pkg;
  }

  /** 连接层喂消息（LivePanel 的 onMessage） */
  ingest(
    topic: string,
    type: string,
    encoding: string,
    schemaName: string,
    schema: string | undefined,
    msg: unknown,
    sourceNs?: number,
  ): void {
    let id = this.byTopic.get(topic);
    if (id === undefined) {
      id = this.nextId++;
      this.byTopic.set(topic, id);
      this.channels.set(id, { id, topic, type, encoding, schemaName, schema });
    }
    const ch = this.channels.get(id)!;
    const tNs = sourceNs !== undefined && Number.isFinite(sourceNs) ? sourceNs : Date.now() * 1e6;
    const encoded = (msg as { base64?: unknown })?.base64;
    const binary =
      msg instanceof Uint8Array
        ? msg
        : typeof encoded === "string" && encoding !== "json"
          ? Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
          : null;
    const bytes = binary ?? new TextEncoder().encode(JSON.stringify(msg));
    if (bytes.length > BYTE_LIMIT) { this.oversized++; return; }
    this.latest = Math.max(tNs, this.latest ?? tNs);
    let value: unknown = binary ? null : msg;
    if (
      binary &&
      (encoding === "cdr" || encoding === "ros1") &&
      this.mod?.decode_live_message &&
      ch.schema &&
      !/Image$|PointCloud2$|CompressedVideo$|RawAudio$/.test(schemaName)
    ) {
      try {
        const out = this.mod.decode_live_message(
          encoding,
          encoding === "cdr" ? "ros2msg" : "ros1msg",
          ch.schema,
          ch.type,
          bytes,
        );
        value = JSON.parse(out).value;
      } catch {
        /* raw bytes remain available */
      }
    }
    let ring = this.rings.get(id);
    if (!ring) {
      ring = [];
      this.rings.set(id, ring);
    }
    const item: LiveMessage = { tNs, value, bytes, size: bytes.length };
    if (isTfTopic(topic, schemaName)) {
      const edges = transformsOf(value, tNs);
      if (topic.endsWith("/tf_static")) {
        const frames = this.staticTf.get(id) ?? new Map<string, Edge>();
        for (const edge of edges) {
          if (frames.size >= RING_MAX && !frames.has(edge.child)) continue;
          if ((frames.get(edge.child)?.stamp ?? -Infinity) <= edge.stamp) frames.set(edge.child, edge);
        }
        this.staticTf.set(id, frames);
      } else item.transforms = edges;
    }
    if (ring.length && tNs < ring[ring.length - 1].tNs) {
      ring.splice(
        ring.findIndex((m) => m.tNs > tNs),
        0,
        item,
      );
    } else ring.push(item);
    this.retained += item.size;
    while (ring.length > RING_MAX || (ring.length && this.latest - ring[0].tNs > this.windowNs))
      this.retained -= ring.shift()!.size;
    // Evict old samples before the last frame of any channel.
    while (this.retained > BYTE_LIMIT) {
      let victim: LiveMessage[] | undefined;
      for (const r of this.rings.values()) {
        if (!r.length) continue;
        if (
          !victim ||
          (victim.length === 1 && r.length > 1) ||
          ((victim.length === 1) === (r.length === 1) && r[0].tNs < victim[0].tNs)
        )
          victim = r;
      }
      if (!victim) break;
      this.retained -= victim.shift()!.size;
    }
    for (const listener of this.arrivals.get(id)??[]) listener(item);
    if (!this.paused && ring.at(-1) === item) for (const listener of this.observers.get(id) ?? []) listener(item);
  }

  latestTime() {
    return this.latest ?? this.nowNs();
  }
  residentBytes() {
    return this.retained;
  }

  /** 播放头：实时=当前；暂停=冻结 */
  freeze(at = this.nowNs()): void {
    if (this.frozenNow === at) return;
    this.frozenNow = at;
    for (const group of this.observers.values()) for (const listener of group) listener(null);
  }
  unfreeze(): void {
    if (this.frozenNow === null) return;
    this.frozenNow = null;
    for (const group of this.observers.values()) for (const listener of group) listener(null);
  }
  private nowNs(): number {
    if (this.frozenNow !== null) return this.frozenNow;
    // Date.now 域（与 mock/桥的 logTime 一致；float64 精度 ~256ns，足够）
    return this.latest ?? Math.round(Date.now() * 1e6);
  }

  /** 通道 id（按 topic；面板绑定用） */
  channelIdOf(topic: string): number | null {
    return this.byTopic.get(topic) ?? null;
  }

  // ---- DataSource 接口（面板用到的子集）----

  channels_json(): string {
    const items = [...this.channels.values()].map((c) => {
      const ring = this.rings.get(c.id) ?? [];
      const bridgeImage = isBridgeImage(c);
      return JSON.stringify({
        id: c.id,
        topic: c.topic,
        encoding: c.encoding,
        trackId: 0,
        kind: bridgeImage ? "image" : "state",
        schemaName: c.schemaName,
        count: ring.length,
        paths: numericPathsOf(ring, bridgeImage),
        summaries: [],
        recommendedPanel: /Image$|CompressedVideo$/.test(c.schemaName)
          ? "image"
          : /RawAudio$/.test(c.schemaName)
            ? "audio"
            : /PointCloud2$/.test(c.schemaName)
              ? "3d"
              : c.encoding === "cdr" || c.encoding === "json"
                ? "plot"
                : "raw",
        sceneBounds: null,
      });
    });
    return `[${items.join(",")}]`;
  }

  start_time_ns(): number {
    return this.nowNs() - this.windowNs;
  }
  end_time_ns(): number {
    return this.nowNs();
  }
  track_count(): number {
    return 1;
  }
  channel_count(): number {
    return this.channels.size;
  }
  message_count(): number {
    let n = 0;
    for (const r of this.rings.values()) n += r.length;
    return n;
  }
  tracks_json(): string {
    return JSON.stringify([
      {
        track_id: 0,
        kind: "state",
        block_first: 0,
        block_count: 0,
        gop_first: 0,
        gop_count: 0,
        frame_first: 0,
        frame_count: 0,
        channel_ids: [...this.channels.keys()],
      },
    ]);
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
    return 0;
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
  seek_video(): string {
    return "{}";
  }
  frame_count(): number {
    return 0;
  }
  frame_first(): number {
    return 0;
  }
  frame_pts(): number {
    return 0;
  }
  frame_is_keyframe(): boolean {
    return false;
  }
  gop_first_frame(): number {
    return 0;
  }
  video_frame(): Uint8Array {
    unsupported("video_frame");
    return new Uint8Array(0);
  }
  video_extradata(): Uint8Array {
    unsupported("video_extradata");
    return new Uint8Array(0);
  }
  block_messages_json(): string {
    return "[]";
  }
  bundle_dir(): string {
    return "[]";
  }

  private at(channelId: number, time: number) {
    const ring = this.rings.get(channelId);
    if (!ring) return;
    for (let i = ring.length - 1; i >= 0; --i) {
      if (!time || ring[i].tNs <= time) return ring[i];
    }
  }

  raw_message(channelId: number, _timeNs: number): string {
    const m = this.at(channelId, _timeNs);
    const ch = this.channels.get(channelId);
    return JSON.stringify({
      channel: channelId,
      topic: ch?.topic ?? "",
      t: m?.tNs ?? 0,
      size: m?.size ?? 0,
      base64: m ? toBase64(m.bytes) : "",
    });
  }

  latest_log_time(channelId: number, _timeNs: number): number {
    return this.at(channelId, _timeNs)?.tNs ?? -1;
  }

  /** 数值序列（Plot）：环形缓冲里在窗口内的点，按路径取数 */
  numeric_series(channelId: number, t0: number, t1: number, path: string, _filter: string): string {
    const ring = this.rings.get(channelId) ?? [];
    const times: number[] = [];
    const values: number[] = [];
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    let sum = 0;
    for (const m of ring) {
      if (m.tNs < t0 || m.tNs > t1) continue;
      const v = path === "__size" ? m.size : pathNumber(m.value, path);
      if (typeof v !== "number" || !Number.isFinite(v)) continue;
      times.push(m.tNs);
      values.push(v);
      min = Math.min(min, v);
      max = Math.max(max, v);
      sum += v;
    }
    return JSON.stringify({
      times,
      values,
      min: times.length ? min : 0,
      max: times.length ? max : 0,
      count: times.length,
      mean: times.length ? sum / times.length : 0,
    });
  }

  /** ROS 消息解码（Raw 面板文本/值显示） */
  ros_decode_message(channelId: number, _timeNs: number): string {
    const m = this.at(channelId, _timeNs);
    const ch = this.channels.get(channelId);
    return JSON.stringify({ type: ch?.type ?? "", t: m?.tNs ?? 0, size: m?.size ?? 0, value: m?.value ?? null });
  }

  /** K3 续：最新消息原始字节（3D 场景 JSON 直取，免 base64 往返） */
  raw_message_bytes(channelId: number, _timeNs: number): Uint8Array {
    const m = this.at(channelId, _timeNs);
    return m?.bytes ?? new Uint8Array(0);
  }

  ros_pointcloud2_framed(channelId: number, timeNs: number): Uint8Array {
    const bytes = this.at(channelId, timeNs)?.bytes;
    if (!bytes || !this.mod?.decode_live_pointcloud2 || this.channels.get(channelId)?.encoding !== "cdr")
      throw new Error("Missing CDR PointCloud2");
    return this.mod.decode_live_pointcloud2(bytes);
  }

  image_message(channelId: number, timeNs: number): string {
    const bytes = this.image_message_bytes(channelId, timeNs);
    const end = 4 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true);
    const info = JSON.parse(new TextDecoder().decode(bytes.subarray(4, end)));
    return JSON.stringify({ ...info, base64: toBase64(bytes.subarray(end)) });
  }

  /** 图像的字节直通形式（与 wasm 的 image_message_bytes 同形） */
  image_message_bytes(channelId: number, timeNs: number): Uint8Array {
    const m = this.at(channelId, timeNs);
    if (!m?.bytes.length) throw new Error("Missing image");
    const ch = this.channels.get(channelId)!;
    const bridge = isBridgeImage(ch) ? unpackBridgeImage(m.value) : null;
    const bytes = bridge?.bytes ?? m.bytes;
    if (["cdr", "ros1", "protobuf"].includes(ch.encoding) && this.mod?.decode_live_image)
      return this.mod.decode_live_image(channelId, ch.topic, m.tNs, ch.encoding, ch.schemaName, bytes);
    const format =
      bytes[0] === 0xff && bytes[1] === 0xd8
        ? "jpeg"
        : bytes[0] === 137
          ? "png"
          : bytes[0] === 66 && bytes[1] === 77
            ? "bmp"
            : null;
    if (!format) throw new Error("Unsupported live image");
    const info = {
      channel: channelId,
      topic: this.channels.get(channelId)?.topic ?? "",
      t: m.tNs,
      frameId: bridge?.frameId ?? "",
      format,
      size: bytes.length,
    };
    const header = new TextEncoder().encode(JSON.stringify(info));
    const out = new Uint8Array(4 + header.length + bytes.length);
    new DataView(out.buffer).setUint32(0, header.length, true);
    out.set(header, 4);
    out.set(bytes, 4 + header.length);
    return out;
  }

  /** K3 续：日志通道（取 msg/level 字段；无字段则 JSON 串） */
  log_messages(channelId: number, _timeNs: number, max: number): string {
    const ring = this.rings.get(channelId) ?? [];
    const messages = ring
      .filter((m) => !_timeNs || m.tNs <= _timeNs)
      .slice(-max)
      .map((m) => {
        const v = m.value as Record<string, unknown> | null;
        const msg = typeof v?.msg === "string" ? v.msg : JSON.stringify(m.value);
        const level = typeof v?.level === "string" ? v.level : "info";
        return { t: m.tNs, size: m.size, text: msg, level };
      });
    return JSON.stringify({ messages });
  }

  pointcloud_message(): string {
    return unsupported("pointcloud_message");
  }
  /** 单通道 TF 快照：与 wasm 的 tf_snapshot 同形状（X4.1）。 */
  tf_snapshot(channel_id: number, time_ns: number, fixed_frame: string, max_blocks: number): string {
    return this.tf_snapshot_multi(new Uint16Array([channel_id]), time_ns, fixed_frame, max_blocks);
  }
  /** 多通道 TF 快照：把选中的 TF 通道的变换合并成树，求各帧相对 fixed_frame 的列主序 mat4。 */
  tf_snapshot_multi(channel_ids: Uint16Array, time_ns: number, fixed_frame: string, max_blocks: number): string {
    void max_blocks;
    const now = time_ns || this.nowNs();
    const merged = new Map<string, Edge>();
    for (const id of channel_ids) {
      for (const [name, edge] of this.staticTf.get(id) ?? []) merged.set(name, { ...edge, stamp: now });
      for (const msg of this.rings.get(id) ?? []) {
        for (const edge of msg.transforms ?? []) {
          if (edge.stamp <= now && (merged.get(edge.child)?.stamp ?? -Infinity) <= edge.stamp)
            merged.set(edge.child, edge);
        }
      }
    }
    return transformSnapshot(merged,now,fixed_frame);
  }
  load_manifest(): void {}
}

/** TF 形状的通道：topic 叫 /tf（或以它结尾/开头）或 schema 是 FrameTransform */
function isTfTopic(topic: string, schemaName: string): boolean {
  return /(^|\/)tf(_static)?$/.test(topic) || /FrameTransform/i.test(schemaName);
}

/** 按路径取数值（"a.b.0.c" 形式；数组下标数字） */
function pathNumber(value: unknown, path: string): number | null {
  if (!path) return null;
  let cur: unknown = value;
  for (const seg of path.split(".")) {
    if (cur === null || cur === undefined) return null;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return typeof cur === "number" && Number.isFinite(cur) ? cur : null;
}

/** 采样环形缓冲里的数值叶子路径（channels_json 的 paths 字段） */
function numericPathsOf(ring: LiveMessage[], skipImageData: boolean): string[] {
  const last = ring[ring.length - 1];
  if (!last) return [];
  const out = new Set<string>();
  const walk = (v: unknown, prefix: string, depth: number) => {
    if (depth > 4 || v === null || typeof v !== "object") return;
    for (const [k, sub] of Object.entries(v as Record<string, unknown>)) {
      // Never enumerate individual bytes as plot fields when a bridge sends an array.
      if (skipImageData && !depth && k === "data") continue;
      const p = prefix ? `${prefix}.${k}` : k;
      if (typeof sub === "number" && Number.isFinite(sub)) out.add(p);
      else if (sub && typeof sub === "object") walk(sub, p, depth + 1);
    }
  };
  walk(last.value, "", 0);
  return [...out].slice(0, 16);
}

const BYTE_LIMIT = 16 * 1024 * 1024;
export function toBase64(bytes: Uint8Array) {
  let str = "";
  for (let i = 0; i < bytes.length; i += 32768) str += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(str);
}
