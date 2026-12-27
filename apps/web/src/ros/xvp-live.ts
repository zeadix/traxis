/**
 * XVP 实时流客户端（规范 §7.1）。
 *
 * 与 rosbridge 不同：XVP 流直接传标准块，客户端用 `XvpLivePackage`
 * （wasm）累积索引 + 块，之后所有读取 API 与离线包完全一致。
 */

import { t } from "../i18n.ts";
import type { XvpPackage } from "../wasm";

// 消息 op（§7.1）
export const OP_HELLO = 1;
export const OP_SUBSCRIBE = 2;
export const OP_SEEK = 3;
export const OP_UNSUBSCRIBE = 4;
export const OP_PING = 5;
export const OP_HELLO_ACK = 16;
export const OP_INDEX_DELTA = 17;
export const OP_BLOCK = 18;
export const OP_STATUS = 19;

export interface XvpLiveStatus {
  state: "connecting" | "open" | "closed" | "error";
  detail?: string;
  live?: boolean;
  pkgId?: string;
  startNs?: number;
  endNs?: number;
}

export interface XvpLiveOptions {
  url: string;
  /** wasm 模块（用于创建 XvpLivePackage） */
  createPackage: () => XvpPackage;
  onStatus?: (s: XvpLiveStatus) => void;
  /** 索引/块更新后回调（面板据此重取数据） */
  onData?: (stats: { applied: number; blocks: number }) => void;
  onError?: (msg: string) => void;
}

function encodeFrame(op: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + payload.length);
  out[0] = op;
  new DataView(out.buffer).setUint32(1, payload.length, true);
  out.set(payload, 5);
  return out;
}

function encodeJson(op: number, obj: unknown): Uint8Array {
  return encodeFrame(op, new TextEncoder().encode(JSON.stringify(obj)));
}

export class XvpLiveClient {
  private ws: WebSocket | null = null;
  private opts: XvpLiveOptions;
  private pkg: XvpPackage | null = null;
  private closedByUser = false;
  private retry = 0;
  private timer: number | null = null;
  private subs = new Set<number>();
  private customSubscription = false;
  /** 已收索引/块（用于续传与统计） */
  public stats = { applied: 0, blocks: 0, bytes: 0 };

  constructor(opts: XvpLiveOptions) {
    this.opts = opts;
  }

  get package(): XvpPackage | null {
    return this.pkg;
  }

  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  connect() {
    this.disconnect();
    this.closedByUser = false;
    this.opts.onStatus?.({ state: "connecting" });
    try {
      const socket = new WebSocket(this.opts.url);
      this.ws = socket;
      socket.binaryType = "arraybuffer";
      socket.onopen = () => {
        if (this.ws !== socket) return;
        // The recorder binds the same URL for each new segment. Channel IDs,
        // block offsets and sequence numbers are local to that segment.
        this.stats = { applied: 0, blocks: 0, bytes: 0 };
        this.subs.clear();
        this.customSubscription = false;
        try {
          this.pkg = this.opts.createPackage();
          this.send(OP_HELLO, { version: 1, pkgId: "live", sinceIndexSeq: 0 });
        } catch (e) {
          this.opts.onError?.(String(e).slice(0, 120));
          socket.close();
        }
      };
      socket.onclose = (e) => {
        if (this.ws !== socket) return;
        this.ws = null;
        this.opts.onStatus?.({ state: "closed", detail: e.reason });
        this.scheduleReconnect();
      };
      socket.onerror = () => {
        if (this.ws === socket) this.opts.onStatus?.({ state: "error", detail: t("ros.websocketError") });
      };
      socket.onmessage = (ev) => {
        if (this.ws !== socket) return;
        try {
          this.onMessage(ev);
        } catch (e) {
          this.opts.onError?.(String(e).slice(0, 120));
          socket.close();
        }
      };
    } catch (e) {
      this.opts.onStatus?.({ state: "error", detail: String(e).slice(0, 120) });
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect() {
    if (this.closedByUser) return;
    const delay = Math.min(30000, 250 * 2 ** this.retry++);
    this.timer = window.setTimeout(() => {
      this.timer = null;
      if (!this.closedByUser) this.connect();
    }, delay);
  }

  disconnect() {
    this.closedByUser = true;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    const socket = this.ws;
    this.ws = null;
    socket?.close();
    // Data already handed to the workspace may still be in use until the
    // first block of the replacement segment arrives.
    this.pkg = null;
  }

  private send(op: number, obj: unknown) {
    if (!this.isOpen) return;
    this.ws!.send(encodeJson(op, obj));
  }

  subscribe(channelIds: number[]) {
    this.customSubscription = true;
    for (const id of channelIds) this.subs.add(id);
    this.send(OP_SUBSCRIBE, { channelIds, t0: 0, t1: 0 });
  }

  unsubscribe(channelIds: number[]) {
    this.customSubscription = true;
    for (const id of channelIds) this.subs.delete(id);
    this.send(OP_UNSUBSCRIBE, { channelIds });
  }

  seek(t: number) {
    this.send(OP_SEEK, { t });
  }

  private onMessage(ev: MessageEvent) {
    if (!(ev.data instanceof ArrayBuffer)) return;
    const buf = new Uint8Array(ev.data);
    if (buf.length < 5) return;
    const op = buf[0];
    const len = new DataView(buf.buffer, buf.byteOffset + 1, 4).getUint32(0, true);
    if (len !== buf.length - 5) throw Error(t("ros.websocketError"));
    const payload = buf.subarray(5);
    this.stats.bytes += buf.length;

    switch (op) {
      case OP_HELLO_ACK: {
        const ack = JSON.parse(new TextDecoder().decode(payload)) as {
          pkgId?: string;
          start_ns?: number;
          end_ns?: number;
          live?: boolean;
        };
        this.retry = 0;
        this.opts.onStatus?.({
          state: "open",
          pkgId: ack.pkgId,
          startNs: ack.start_ns,
          endNs: ack.end_ns,
          live: ack.live ?? true,
        });
        break;
      }
      case OP_INDEX_DELTA: {
        try {
          const r = JSON.parse(this.pkg!.apply_index_delta!(payload) ?? "{}") as {
            applied?: number;
            skipped?: number;
            blocks?: number;
          };
          this.stats.applied = r.applied ?? this.stats.applied;
          // The initial index can be empty. Also pick up channels discovered
          // later. An index describes future payloads, not received blocks.
          if (!this.customSubscription && this.pkg?.channels_json) {
            const ids = (JSON.parse(this.pkg.channels_json()) as { id: number }[]).map((c) => c.id);
            if (ids.some((id) => !this.subs.has(id))) {
              this.subs = new Set(ids);
              this.send(OP_SUBSCRIBE, { channelIds: ids, t0: 0, t1: 0 });
            }
          }
        } catch (e) {
          this.opts.onError?.(t("ros.indexDeltaFailed", { detail: String(e).slice(0, 100) }));
        }
        break;
      }
      case OP_BLOCK: {
        // payload: {pack_path_id u64, offset u64, bytes}
        if (payload.length <= 16) throw Error(t("ros.websocketError"));
        const dv = new DataView(payload.buffer, payload.byteOffset, payload.length);
        const packPathId = Number(dv.getBigUint64(0, true));
        const offset = Number(dv.getBigUint64(8, true));
        if (!Number.isSafeInteger(packPathId) || !Number.isSafeInteger(offset + payload.length - 16)) {
          throw Error(t("ros.websocketError"));
        }
        const blockBytes = payload.subarray(16);
        const path = `tracks/track-${String(packPathId).padStart(3, "0")}-pack-00000.bin`;
        this.pkg!.add_block!(path, offset, blockBytes);
        this.stats.blocks += 1;
        this.opts.onData?.({ applied: this.stats.applied, blocks: this.stats.blocks });
        break;
      }
      case OP_STATUS: {
        const s = JSON.parse(new TextDecoder().decode(payload)) as { state?: number; detail?: string };
        if (s.state === 2) this.opts.onStatus?.({ state: "error", detail: s.detail });
        break;
      }
      default:
        break;
    }
  }
}
