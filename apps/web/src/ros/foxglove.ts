import { encodePublication, serviceRequest, serviceResult } from "./cdrControl";
import type { TopicGraph } from "./topicGraph";
// Foxglove SDK / WebSocket v1: MessageData = opcode, subscription id, log time, payload.
import { t } from "../i18n";
import type { LiveOptions, LiveTopic } from "./live";

/** wire opcode（foxglove-websocket 协议） */
const OP_MESSAGE_DATA = 1;

interface FoxgloveChannel {
  id: number;
  topic: string;
  encoding: string;
  schemaName: string;
  /** 消息定义文本（ros2msg/idl）——K3 解码用 */
  schema?: string;
  schemaEncoding?: string;
}

interface ServiceDef {
  id: number;
  name: string;
  type: string;
  requestSchema?: string;
  responseSchema?: string;
}

export class FoxgloveConnection {
  private ws: WebSocket | null = null;
  private opts: LiveOptions;
  private topics = new Map<string, LiveTopic>();
  private channels = new Map<number, FoxgloveChannel>();
  private subs = new Map<string, number>(); // topic -> channelId
  private services = new Map<string, ServiceDef>();
  private callSeq = 1;
  private pendingCalls = new Map<string, (v: unknown) => void>();
  /** 已 advertise 的发布通道（K4） */
  private advertised = new Map<string, { id: number; type: string }>();
  private capabilities = new Set<string>();
  private encodings = new Set<string>();
  private nextPublisher = 1;
  private resetControl() {
    this.advertised.clear();
    this.capabilities.clear();
    this.encodings.clear();
    for (const finish of this.pendingCalls.values()) finish({ error: t("app.notConnected") });
    this.pendingCalls.clear();
  }
  private closedByUser = false;
  private retry = 0;
  private timer = 0;
  private isOpen = false;
  /** 时基：serverInfo 后的 time 消息（ns） */
  private timeNs = 0;

  private releaseGraph?: () => void;
  private graph?: TopicGraph;
  constructor(opts: LiveOptions, graph?: TopicGraph) {
    this.graph = graph;
    this.opts = opts;
  }

  connect(): void {
    this.closedByUser = false;
    this.opts.onStatus?.({ state: "connecting" });
    try {
      const ws = new WebSocket(this.opts.url, ["foxglove.sdk.v1", "foxglove.websocket.v1"]);
      ws.binaryType = "arraybuffer";
      this.ws = ws;
      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.retry = 0;
        this.isOpen = true;
        this.opts.onStatus?.({ state: "open" });
        this.channels.clear();
        this.services.clear();
        this.topics.clear();
        this.timeNs = 0;
        for (const topic of this.subs.keys()) this.subs.set(topic, -1);
      };
      ws.onclose = (e) => {
        if (this.ws !== ws) return;
        this.resetControl();
        this.releaseGraph?.();
        this.isOpen = false;
        this.opts.onStatus?.({ state: "closed", detail: e.reason });
        if (!this.closedByUser) this.scheduleReconnect();
      };
      ws.onerror = () => {
        this.opts.onStatus?.({ state: "error", detail: t("ros.websocketError") });
      };
      ws.onmessage = (ev) => {
        if (this.ws === ws) this.onMessage(ev);
      };
    } catch (e) {
      this.opts.onStatus?.({ state: "error", detail: String(e).slice(0, 120) });
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.closedByUser) return;
    const delay = Math.min(30000, 500 * 2 ** this.retry++);
    this.timer = window.setTimeout(() => this.connect(), delay);
  }

  disconnect(): void {
    this.resetControl();
    this.closedByUser = true;
    if (this.timer) window.clearTimeout(this.timer);
    this.releaseGraph?.();
    this.ws?.close();
    if (this.ws) this.opts.onStatus?.({ state: "closed" });
    this.ws = null;
    this.isOpen = false;
  }

  publishMessage(topic: string, type: string, msg: unknown): boolean {
    if (!this.isOpen || this.ws?.readyState !== WebSocket.OPEN || !this.capabilities.has("clientPublish") || !topic)
      return false;
    const encoding = this.encodings.has("cdr") ? "cdr" : "json";
    if (!this.encodings.has(encoding)) return false;
    const bytes = encoding === "cdr" ? encodePublication(type, msg) : new TextEncoder().encode(JSON.stringify(msg));
    if (!bytes) return false;
    let pub = this.advertised.get(topic);
    if (!pub) {
      pub = { id: this.nextPublisher++, type };
      this.sendJson({ op: "advertise", channels: [{ id: pub.id, topic, encoding, schemaName: type }] });
      this.advertised.set(topic, pub);
    }
    if (pub.type !== type) return false;
    const frame = new Uint8Array(5 + bytes.length);
    frame[0] = 1;
    new DataView(frame.buffer).setUint32(1, pub.id, true);
    frame.set(bytes, 5);
    this.ws.send(frame);
    return true;
  }

  setParam(name: string, value: unknown) {
    if (!this.isOpen || !this.capabilities.has("parameters") || !name) return false;
    this.sendJson({ op: "setParameters", parameters: [{ name, value }], id: "set-" + this.callSeq++ });
    return true;
  }
  getParam(name: string) {
    if (!this.isOpen || !this.capabilities.has("parameters") || !name) return false;
    this.sendJson({ op: "getParameters", parameterNames: [name], id: "get-" + this.callSeq++ });
    return true;
  }

  /** 按需订阅：channel id 由 advertise 表按 topic 查（open 前订阅会在 open 后重放） */
  subscribe(topic: string, _type: string): void {
    if (this.subs.has(topic)) return;
    this.subs.set(topic, -1); // id 待 advertise 到齐
    this.tryResolveAndSubscribe(topic);
  }

  unsubscribe(topic: string): void {
    const chId = this.subs.get(topic);
    if (chId === undefined) return;
    this.subs.delete(topic);
    if (this.isOpen && chId >= 0) {
      this.sendJson({ op: "unsubscribe", subscriptionIds: [chId] });
    }
  }

  syncSubscriptions(wanted: { topic: string; type: string }[]): void {
    const want = new Set(wanted.map((w) => w.topic));
    for (const t of [...this.subs.keys()]) if (!want.has(t)) this.unsubscribe(t);
    for (const w of wanted) this.subscribe(w.topic, w.type);
  }

  callService(service: string, args: Record<string, unknown> = {}): Promise<unknown> | null {
    const svc = this.services.get(service);
    if (!this.isOpen || !svc || !this.capabilities.has("services") || !Number.isInteger(svc.id)) return null;
    const cdr = serviceRequest(svc.type, args);
    const enc = cdr ? "cdr" : "json";
    if (!this.encodings.has(enc)) return null;
    const payload = cdr ?? new TextEncoder().encode(JSON.stringify(args));
    const id = this.callSeq++;
    const frame = new Uint8Array(13 + enc.length + payload.length);
    const view = new DataView(frame.buffer);
    frame[0] = 2;
    view.setUint32(1, svc.id, true);
    view.setUint32(5, id, true);
    view.setUint32(9, enc.length, true);
    frame.set(new TextEncoder().encode(enc), 13);
    frame.set(payload, 13 + enc.length);
    return new Promise((resolve) => {
      const finish = (result: unknown) => {
        clearTimeout(timer);
        this.pendingCalls.delete(String(id));
        this.opts.onServiceResult?.(service, result);
        resolve(result);
      };
      const timer = window.setTimeout(() => finish({ error: t("ros.callTimeout") }), 8000);
      this.pendingCalls.set(String(id), finish);
      this.ws!.send(frame);
    });
  }

  listServices(): ServiceDef[] {
    return [...this.services.values()];
  }

  /** K3：话题的通道信息（编码/schema——LiveDataSource.ingest 需要） */
  channelInfoOf(topic: string): { type: string; encoding: string; schemaName: string; schema?: string } | null {
    const ch = this.channels.get(this.subs.get(topic) ?? -1) ?? [...this.channels.values()].find((c) => c.topic === topic);
    return ch ? { type: ch.schemaName, encoding: ch.encoding, schemaName: ch.schemaName, schema: ch.schema } : null;
  }

  private tryResolveAndSubscribe(topic: string): void {
    const ch = [...this.channels.values()].find((c) => c.topic === topic);
    if (!ch) return; // advertise 未到；到齐后 flushSubscriptions 会补订
    const prev = this.subs.get(topic);
    if (prev !== undefined && prev >= 0) return;
    this.subs.set(topic, ch.id);
    if (this.isOpen) this.sendSubscribeIds([ch.id]);
  }

  private sendSubscribeIds(channelIds: number[]): void {
    this.sendJson({ op: "subscribe", subscriptions: channelIds.map((id) => ({ id, channelId: id })) });
  }

  private sendJson(obj: unknown): void {
    if (!this.isOpen) return;
    this.ws!.send(JSON.stringify(obj));
  }

  private onMessage(ev: MessageEvent): void {
    if (typeof ev.data === "string") {
      this.onJson(ev.data);
    } else {
      this.onBinary(new Uint8Array(ev.data as ArrayBuffer));
    }
  }

  private onJson(text: string): void {
    let p: Record<string, unknown>;
    try {
      p = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }
    const op = p.op as string | undefined;
    switch (op) {
      case "parameterValues":
        this.opts.onServiceResult?.(String(p.id ?? "parameters"), p.parameters);
        break;
      case "serviceCallFailure":
        this.pendingCalls.get(String(p.callId))?.({ error: p.message });
        break;
      case "unadvertiseServices":
        for (const [name, svc] of this.services)
          if (Array.isArray(p.serviceIds) && p.serviceIds.includes(svc.id)) this.services.delete(name);
        break;
      case "serverInfo":
        this.capabilities = new Set(Array.isArray(p.capabilities) ? p.capabilities : []);
        this.encodings = new Set(Array.isArray(p.supportedEncodings) ? p.supportedEncodings : []);
        if (Array.isArray(p.capabilities) && p.capabilities.includes("connectionGraph")) {
          this.releaseGraph = this.graph?.attach((enabled) =>
            this.sendJson({ op: enabled ? "subscribeConnectionGraph" : "unsubscribeConnectionGraph" }),
          );
        }
        break;
      case "connectionGraphUpdate":
        if (this.releaseGraph) this.graph?.update(p);
        break;
      case "advertise": {
        const chans = (p.channels ?? []) as FoxgloveChannel[];
        for (const c of chans) {
          this.channels.set(c.id, c);
          if (!this.topics.has(c.topic)) {
            this.topics.set(c.topic, { topic: c.topic, type: c.schemaName, count: 0 });
          }
          // 已有订阅等待该通道 → 立即补订
          if (this.subs.has(c.topic)) this.tryResolveAndSubscribe(c.topic);
        }
        this.opts.onTopics?.([...this.topics.values()]);
        break;
      }
      case "unadvertise":
        for (const id of (p.channelIds ?? []) as number[]) {
          const ch = this.channels.get(id);
          if (!ch) continue;
          this.channels.delete(id);
          this.topics.delete(ch.topic);
          if (this.subs.get(ch.topic) === id) this.subs.set(ch.topic, -1);
        }
        this.opts.onTopics?.([...this.topics.values()]);
        break;
      case "advertiseServices": {
        const svcs = (p.services ?? []) as ServiceDef[];
        for (const sv of svcs) this.services.set(sv.name, sv);
        break;
      }
      case "status": {
        const level = p.level;
        if (level === "error" || level === 2) {
          this.opts.onStatus?.({ state: "error", detail: String(p.message ?? "").slice(0, 120) });
        }
        break;
      }
      case "time": {
        this.timeNs = Number(p.timestamp ?? 0);
        break;
      }
      default:
        break;
    }
  }

  private onBinary(frame: Uint8Array): void {
    if (frame.length < 5) return;
    const op = frame[0];
    const dv = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    if (op === 2 && frame.length >= 9) {
      this.timeNs = Number(dv.getBigUint64(1, true));
      return;
    }
    if (op === 3 && frame.length >= 13) {
      const finish = this.pendingCalls.get(String(dv.getUint32(5, true)));
      if (!finish) return;
      const end = 13 + dv.getUint32(9, true);
      const enc = new TextDecoder().decode(frame.subarray(13, end));
      try {
        const body = frame.subarray(end);
        if (enc !== "json" && enc !== "cdr") throw Error("Invalid service encoding");
        finish(enc === "cdr" ? serviceResult(body) : JSON.parse(new TextDecoder().decode(body)));
      } catch (e) {
        finish({ error: String(e) });
      }
      return;
    }
    if (op !== OP_MESSAGE_DATA || frame.length < 13) return;
    const chId = dv.getUint32(1, true);
    const ch = this.channels.get(chId);
    if (!ch || this.subs.get(ch.topic) !== chId) return;
    const topic = ch.topic;
    const payload = frame.subarray(13);
    // 按 encoding 出值：json 直接解析；cdr/ros1 保留字节（解码走数据源层 K3）
    let msg: unknown;
    if (ch?.encoding === "json") {
      try {
        msg = JSON.parse(new TextDecoder().decode(payload));
      } catch {
        msg = payload;
      }
    } else {
      msg = payload;
    }
    const tNs = Number(dv.getBigUint64(5, true)) || this.timeNs || Date.now() * 1e6;
    const entry = this.topics.get(topic);
    if (entry) {
      entry.last = msg instanceof Uint8Array ? { size: msg.length } : msg;
      entry.count++;
    }
    this.opts.onMessage?.(topic, msg, tNs);
  }
}
