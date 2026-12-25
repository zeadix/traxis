/**
 * XVP 实时流客户端（规范 §7.1）。
 *
 * 与 rosbridge 不同：XVP 流直接传标准块，客户端用 `XvpLivePackage`
 * （wasm）累积索引 + 块，之后所有读取 API 与离线包完全一致。
 */

import { t } from "../i18n";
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
  private indexSeq = 0;
  private subs = new Set<number>();
  private subscribedOnce = false;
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
    this.closedByUser = false;
    this.opts.onStatus?.({ state: "connecting" });
    try {
      this.ws = new WebSocket(this.opts.url);
      this.ws.binaryType = "arraybuffer";
      this.ws.onopen = () => {
        this.retry = 0;
        this.pkg = this.opts.createPackage();
        // 握手：带 sinceIndexSeq 支持续传
        this.send(OP_HELLO, { version: 1, pkgId: "live", sinceIndexSeq: this.indexSeq });
        // 恢复订阅
        if (this.subs.size > 0) {
          this.send(OP_SUBSCRIBE, { channelIds: [...this.subs], t0: 0, t1: 0 });
        }
      };
      this.ws.onclose = (e) => {
        this.opts.onStatus?.({ state: "closed", detail: e.reason });
        if (!this.closedByUser) this.scheduleReconnect();
      };
      this.ws.onerror = () => this.opts.onStatus?.({ state: "error", detail: t("ros.websocketError") });
      this.ws.onmessage = (ev) => this.onMessage(ev);
    } catch (e) {
      this.opts.onStatus?.({ state: "error", detail: String(e).slice(0, 120) });
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect() {
    if (this.closedByUser) return;
    const delay = Math.min(30000, 500 * 2 ** this.retry++);
    this.timer = window.setTimeout(() => this.connect(), delay);
  }

  disconnect() {
    this.closedByUser = true;
    if (this.timer) window.clearTimeout(this.timer);
    this.ws?.close();
    this.ws = null;
  }

  private send(op: number, obj: unknown) {
    if (!this.isOpen) return;
    this.ws!.send(encodeJson(op, obj));
  }

  subscribe(channelIds: number[]) {
    for (const id of channelIds) this.subs.add(id);
    this.send(OP_SUBSCRIBE, { channelIds, t0: 0, t1: 0 });
  }

  unsubscribe(channelIds: number[]) {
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
    const payload = buf.subarray(5, 5 + len);
    this.stats.bytes += buf.length;

    switch (op) {
      case OP_HELLO_ACK: {
        const ack = JSON.parse(new TextDecoder().decode(payload)) as {
          pkgId?: string;
          start_ns?: number;
          end_ns?: number;
          live?: boolean;
        };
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
          this.stats.blocks = r.blocks ?? this.stats.blocks;
          this.indexSeq += 1;
          // 首份索引到齐：把已知通道全部订阅（首连时通道还不知道，没法发 SUBSCRIBE）
          if (!this.subscribedOnce && this.pkg?.channels_json) {
            this.subscribedOnce = true;
            const ids = (JSON.parse(this.pkg.channels_json()) as { id: number }[]).map((c) => c.id);
            if (ids.length > 0) {
              for (const id of ids) this.subs.add(id);
              this.send(OP_SUBSCRIBE, { channelIds: ids, t0: 0, t1: 0 });
            }
          }
          this.opts.onData?.({ applied: this.stats.applied, blocks: this.stats.blocks });
        } catch (e) {
          this.opts.onError?.(t("ros.indexDeltaFailed", { detail: String(e).slice(0, 100) }));
        }
        break;
      }
      case OP_BLOCK: {
        // payload: {pack_path_id u64, offset u64, bytes}
        const dv = new DataView(payload.buffer, payload.byteOffset, payload.length);
        const packPathId = Number(dv.getBigUint64(0, true));
        const offset = Number(dv.getBigUint64(8, true));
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
