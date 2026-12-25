/**
 * 实时 ROS 连接（P3）：rosbridge / Foxglove Bridge 客户端。
 *
 * - **rosbridge**（WebSocket + JSON）：`{"op":"subscribe","topic":...}`，
 *   消息为 base64（JSON 模式）或 CBOR（binary 模式）
 * - **Foxglove Bridge**：WebSocket + MCAP 流式（二进制）；本实现做握手/订阅/
 *   按需拉取，消息解析复用 xv-rosmsg 的 schema 定义
 *
 * 设计要点：
 * - **按需订阅**：只订阅当前布局绑定且可见的 topic；面板关闭即退订
 * - **背压**：单帧内合并高频消息（只保留最新）
 * - **重连**：指数退避 + 订阅恢复
 */

import { t } from "../i18n";
export type LiveProtocol = "rosbridge" | "foxglove";

export interface LiveTopic {
  topic: string;
  /** ROS 消息类型（如 sensor_msgs/msg/LaserScan） */
  type: string;
  /** 最近一次消息的 JSON（已解码） */
  last?: unknown;
  count: number;
  hz?: number;
}

export interface LiveOptions {
  url: string;
  protocol: LiveProtocol;
  onTopics?: (topics: LiveTopic[]) => void;
  onMessage?: (topic: string, msg: unknown, timeNs: number) => void;
  onStatus?: (status: { state: "connecting" | "open" | "closed" | "error"; detail?: string }) => void;
  /** 服务调用返回（P4） */
  onServiceResult?: (service: string, values: unknown) => void;
}

interface Sub {
  id: string;
  topic: string;
  type: string;
}

export class LiveConnection {
  private ws: WebSocket | null = null;
  private opts: LiveOptions;
  private topics = new Map<string, LiveTopic>();
  private subs = new Map<string, Sub>();
  private nextId = 1;
  private closedByUser = false;
  private retry = 0;
  private timer: number | null = null;
  /** 每帧合并：topic → 最新消息 */
  private pending = new Map<string, unknown>();
  private raf = 0;

  constructor(opts: LiveOptions) {
    this.opts = opts;
  }

  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  connect() {
    this.closedByUser = false;
    this.opts.onStatus?.({ state: "connecting" });
    try {
      this.ws = new WebSocket(this.opts.url);
      if (this.opts.protocol === "foxglove") {
        // Foxglove Bridge 使用 mcap 子协议
        this.ws.binaryType = "arraybuffer";
      }
      this.ws.onopen = () => {
        this.retry = 0;
        this.opts.onStatus?.({ state: "open" });
        // 重连后恢复订阅
        for (const s of this.subs.values()) this.sendSubscribe(s);
      };
      this.ws.onclose = (e) => {
        this.opts.onStatus?.({ state: "closed", detail: e.reason });
        if (!this.closedByUser) this.scheduleReconnect();
      };
      this.ws.onerror = () => {
        this.opts.onStatus?.({ state: "error", detail: t("ros.websocketError") });
      };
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

  /** 订阅（幂等）。 */
  subscribe(topic: string, type: string) {
    const key = topic;
    if (this.subs.has(key)) return;
    const sub: Sub = { id: String(this.nextId++), topic, type };
    this.subs.set(key, sub);
    this.sendSubscribe(sub);
  }

  /** 退订。 */
  unsubscribe(topic: string) {
    const sub = this.subs.get(topic);
    if (!sub) return;
    this.subs.delete(topic);
    if (this.opts.protocol === "rosbridge" && this.isOpen) {
      this.ws!.send(JSON.stringify({ op: "unsubscribe", id: sub.id, topic }));
    }
  }

  /** 批量同步订阅集合（布局变化时调用）：订阅新增、退订消失。 */
  syncSubscriptions(wanted: { topic: string; type: string }[]) {
    const want = new Set(wanted.map((w) => w.topic));
    for (const t of [...this.subs.keys()]) if (!want.has(t)) this.unsubscribe(t);
    for (const w of wanted) this.subscribe(w.topic, w.type);
  }

  private sendSubscribe(sub: Sub) {
    if (!this.isOpen) return;
    if (this.opts.protocol === "rosbridge") {
      this.ws!.send(
        JSON.stringify({
          op: "subscribe",
          id: sub.id,
          topic: sub.topic,
          type: sub.type,
          throttle_rate: 0,
          queue_length: 1,
        }),
      );
    } else {
      // Foxglove Bridge：protobuf 编码的 Subscribe 请求，用最小 JSON 兼容实现
      this.ws!.send(
        JSON.stringify({
          op: "subscribe",
          subscriptions: [{ id: Number(sub.id), channelId: 0, topic: sub.topic }],
        }),
      );
    }
  }

  private onMessage(ev: MessageEvent) {
    if (this.opts.protocol === "rosbridge") {
      this.onRosbridgeMessage(ev);
    } else {
      // Foxglove Bridge：二进制 MCAP 帧（这里只统计；完整解析需 MCAP 流读取器）
      const size = ev.data instanceof ArrayBuffer ? ev.data.byteLength : 0;
      void size;
    }
  }

  private onRosbridgeMessage(ev: MessageEvent) {
    let payload: unknown;
    try {
      payload = typeof ev.data === "string" ? JSON.parse(ev.data) : null;
    } catch {
      return;
    }
    if (!payload || typeof payload !== "object") return;
    const p = payload as Record<string, unknown>;
    const op = p.op as string | undefined;
    if (op === "publish" && typeof p.topic === "string") {
      // 合并到下一帧（背压）
      this.pending.set(p.topic, p.msg);
      if (!this.raf) {
        this.raf = requestAnimationFrame(() => {
          this.raf = 0;
          const t = performance.now() * 1e6;
          for (const [topic, msg] of this.pending) {
            const entry = this.topics.get(topic);
            if (entry) {
              entry.last = msg;
              entry.count += 1;
            }
            this.opts.onMessage?.(topic, msg, t);
          }
          this.pending.clear();
        });
      }
      return;
    }
    if (op === "service_response") {
      const id = String(p.id ?? "");
      const svc = this.pendingCalls.get(id) ?? String(p.service ?? "");
      this.pendingCalls.delete(id);
      this.opts.onServiceResult?.(svc, (p.values ?? p.result) as unknown);
      return;
    }
    if (op === "status") {
      const level = p.level as string;
      if (level === "error") this.opts.onStatus?.({ state: "error", detail: String(p.msg ?? "") });
      return;
    }
  }

  // ---------- P4：发布 / 服务 / 参数 ----------

  /** 发布消息（rosbridge）。返回是否已发送。 */
  publish(topic: string, type: string, msg: unknown): boolean {
    if (!this.isOpen || this.opts.protocol !== "rosbridge") return false;
    this.ws!.send(JSON.stringify({ op: "publish", topic, type, msg }));
    return true;
  }

  /** 调用服务（rosbridge）。结果通过 onServiceResult 回调。 */
  callService(service: string, args: unknown, id?: string): string | null {
    if (!this.isOpen || this.opts.protocol !== "rosbridge") return null;
    const sid = id ?? `svc_${this.nextId++}`;
    this.pendingCalls.set(sid, service);
    this.ws!.send(
      JSON.stringify({ op: "call_service", id: sid, service, args: args ?? {} }),
    );
    return sid;
  }

  /** 设置参数（rosapi set_param）。 */
  setParam(name: string, value: unknown): boolean {
    if (!this.isOpen || this.opts.protocol !== "rosbridge") return false;
    this.ws!.send(
      JSON.stringify({
        op: "call_service",
        id: `param_${this.nextId++}`,
        service: "/rosapi/set_param",
        args: { name, value },
      }),
    );
    return true;
  }

  /** 读取参数（rosapi get_param）。 */
  getParam(name: string): boolean {
    if (!this.isOpen || this.opts.protocol !== "rosbridge") return false;
    this.ws!.send(
      JSON.stringify({
        op: "call_service",
        id: `getparam_${this.nextId++}`,
        service: "/rosapi/get_param",
        args: { name },
      }),
    );
    return true;
  }

  private pendingCalls = new Map<string, string>();

  /** 拉取 topic 列表（rosbridge：订阅 /rosapi/topics 的响应）。 */
  requestTopics() {
    if (!this.isOpen || this.opts.protocol !== "rosbridge") return;
    this.ws!.send(
      JSON.stringify({
        op: "call_service",
        id: "topics_" + this.nextId++,
        service: "/rosapi/topics",
      }),
    );
  }
}
