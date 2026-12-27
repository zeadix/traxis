import { LiveDataSource } from "./liveDataSource";
import { LiveTopicInput } from "./ui/TopicSelect";
import {LiveDrive} from "./LiveDrive";
import type { TopicGraph } from "./ros/topicGraph";
/**
 * 实时连接面板（P3）：rosbridge / Foxglove Bridge 连接 + 按需订阅。
 * 只订阅勾选的 topic；未勾选的不占带宽。
 */
import { t, type StringKey } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { LiveConnection, type LiveProtocol } from "./ros/live";
import { FoxgloveConnection } from "./ros/foxglove";
import { XvpLiveClient, type XvpLiveStatus } from "./ros/xvp-live";
import { Button } from "./ui/Button";

interface TopicRow {
  topic: string;
  type: string;
  count: number;
  hz: number;
  sub: boolean;
}

export interface LiveConnectRequest {
  url: string;
  protocol: LiveProtocol | "xvp" | "disconnect";
  /** 递增序号：相同参数重复连接也触发 */
  seq: number;
}

export type LivePanelStatus = { state: string; detail?: string; url?: string; protocol?: string };

export function LivePanel({ graph,
  connectReq,
  onStatus,
  liveSink,
  onXvpPackage,
}: {
  graph?: TopicGraph;
  /** 顶栏数据源发起的连接/断开请求 */
  connectReq?: LiveConnectRequest | null;
  /** 连接状态上报（顶栏徽章） */
  onStatus?: (s: LivePanelStatus) => void;
  /** K3：实时消息进工作台数据源（连接/断开/消息） */
  liveSink?: {
    onConnected(source: LiveDataSource): void;
    onDisconnected(): void;
    ingest(topic: string, type: string, encoding: string, schemaName: string, schema: string | undefined, msg: unknown, sourceNs?: number): void;
  };
  /** XVP/1 流（X4.2）：索引/块更新时把累计的包交给上层（工作台换数据源） */
  onXvpPackage?: (pkg: unknown, url: string) => void;
} = {}) {
  const [url, setUrl] = useState("ws://localhost:9090");
  const [protocol, setProtocol] = useState<LiveProtocol | "xvp">("rosbridge");
  const [xvpStats, setXvpStats] = useState<{ blocks: number; channels: number; bytes: number } | null>(null);
  const [attempted,attempt]=useState(false);
  const [status, setStatus] = useState<LivePanelStatus>({ state: "closed" });
  const [rows, setRows] = useState<TopicRow[]>([]);
  const [manualTopic, setManualTopic] = useState("");
  const [manualType, setManualType] = useState("sensor_msgs/msg/LaserScan");
  // P4：发布 / 服务 / 参数
  const [draftTopic, setPubTopic] = useState("/cmd_vel");
  const pubTopic = draftTopic.trim();
  const [pubType, setPubType] = useState("geometry_msgs/msg/Twist");
  const [pubJson, setPubJson] = useState('{"linear":{"x":0.2},"angular":{"z":0}}');
  const [svcName, setSvcName] = useState("/rosapi/topics");
  const [svcArgs, setSvcArgs] = useState("{}");
  const [svcResult, setSvcResult] = useState("");
  const [params,setParams]=useState<Record<string,string>>({});
  const [baseline,pinParams]=useState<Record<string,string>>({});
  const onServiceResult=(svc:string,values:unknown)=>{
    setSvcResult(svc+" → "+(JSON.stringify(values)??"").slice(0,200));
    if(Array.isArray(values)&&/^get-|^parameters/.test(svc)){
      const entries=values.filter(p=>typeof p?.name==="string").map(p=>[p.name,JSON.stringify(p.value)??""]);
      setParams(prev=>({...prev,...Object.fromEntries(entries)}));
    }
  };
  const [paramName, setParamName] = useState("/use_sim_time");
  const [paramValue, setParamValue] = useState("true");
  const [control, setControl] = useState<string | { key:StringKey; args?:Record<string,string> }>("");
  const ctrlMsg = typeof control === "string" ? control : t(control.key,control.args);
  const connRef = useRef<LiveConnection | FoxgloveConnection | null>(null);
  const xvpRef = useRef<XvpLiveClient | null>(null);
  // Each submission owns its callbacks, even if the next attempt reuses the same URL.
  const active = useRef<{url: string; protocol: LiveProtocol | "xvp"} | null>(null);
  const release = () => {
    active.current = null;
    if (connRef.current) {
      connRef.current.disconnect();
      connRef.current = null;
      liveSink?.onDisconnected();
    }
    xvpRef.current?.disconnect();
    xvpRef.current = null;
  };
  // Payloads go straight to the data source. The topic list only needs a
  // bounded-rate refresh, independent of the number of subscribed sensors.
  const pending=useRef(new Map<string,number>());
  const rowsRef=useRef(rows);
  rowsRef.current=rows;
  const countMessage=(topic:string)=>pending.current.set(topic,(pending.current.get(topic)??0)+1);
  useEffect(()=>{
    pending.current.clear();
    if(status.state!=="open")return;
    let last=performance.now();
    const id=window.setInterval(()=>{
      const now=performance.now(),seconds=(now-last)/1000;
      last=now;
      const batch=pending.current;
      pending.current=new Map();
      if(!batch.size && !rowsRef.current.some(r=>r.hz))return;
      setRows(cur=>cur.map(row=>{
        const n=batch.get(row.topic)??0;
        if(!n && !row.hz)return row;
        return {...row,count:row.count+n,hz:+(n/seconds).toFixed(1)};
      }));
    },500);
    return ()=>clearInterval(id);
  },[status.state]);

  useEffect(() => () => {
    if (!active.current) return;
    release();
    onStatus?.({state:"closed"});
  }, []);

  // 顶栏数据源发起的连接（seq 变化即执行；disconnect 由 seq 同步下发）
  const lastReqSeq = useRef(0);
  useEffect(() => {
    if (!connectReq || connectReq.seq === lastReqSeq.current) return;
    lastReqSeq.current = connectReq.seq;
    if (connectReq.protocol === "disconnect") {
      disconnectRef.current?.();
      return;
    }
    connect(connectReq.url, connectReq.protocol);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectReq]);

  const report = (next: LivePanelStatus) => {
    setStatus(next);
    onStatus?.(next);
  };

  const upsert = (topic: string, type: string, sub: boolean) => {
    setRows((cur) => {
      const i = cur.findIndex((r) => r.topic === topic);
      if (i >= 0) {
        const next = [...cur];
        next[i] = { ...next[i], type: type || next[i].type, sub };
        return next;
      }
      return [...cur, { topic, type, count: 0, hz: 0, sub }];
    });
  };

  const connectXvp = async (address: string, current: () => boolean, notify: (st: LivePanelStatus) => void) => {
    const { loadXvModule } = await import("./wasm");
    const mod = await loadXvModule();
    if (!current()) return;
    const client = new XvpLiveClient({
      url: address,
      createPackage: () => {
        if (!mod.XvpPackage.new_live) throw new Error(t("live.unsupported"));
        return mod.XvpPackage.new_live();
      },
      onStatus: (st: XvpLiveStatus) => {
        notify({ state: st.state, detail: st.detail ?? (st.pkgId ? `pkg=${st.pkgId}` : undefined) });
      },
      onData: (d) => {
        if (!current()) return;
        const pkg = client.package;
        const st = pkg?.live_stats_json ? JSON.parse(pkg.live_stats_json()) : null;
        setXvpStats({ blocks: d.blocks, channels: st?.channels ?? 0, bytes: client.stats.bytes });
        if (pkg && (d.blocks > 0 || d.applied > 0)) onXvpPackage?.(pkg, address);
      },
      onError: (m) => { if (current()) setControl(m); },
    });
    xvpRef.current = client;
    client.connect();
  };

  const connect = (u?: string, pr?: LiveProtocol | "xvp") => {
    attempt(true);
    release();
    setXvpStats(null);
    const theUrl = (u ?? url).trim();
    const theProto = pr ?? protocol;
    const endpoint = {url: theUrl, protocol: theProto};
    active.current = endpoint;
    const current = () => active.current === endpoint;
    const notify = (st: LivePanelStatus) => {
      if (!current()) return;
      report(st.state === "closed" ? st : {...st, ...endpoint});
      if (theProto === "xvp") return;
      if (st.state === "open") liveSink?.onConnected(new LiveDataSource(theUrl));
      if (st.state === "closed") liveSink?.onDisconnected();
    };
    const serviceResult = (name: string, values: unknown) => {
      if (current()) onServiceResult(name, values);
    };
    setUrl(theUrl);
    if (pr !== undefined) setProtocol(pr);
    if (theProto === "xvp") {
      notify({state:"connecting"});
      void connectXvp(theUrl, current, notify).catch(() => notify({state:"error", detail:t("live.unavailable")}));
      return;
    }
    if (theProto === "foxglove") {
      // K2：Foxglove WebSocket 协议客户端（二进制帧 / advertise / 服务）
      const conn = new FoxgloveConnection({
        url: theUrl,
        protocol: "foxglove",
        onStatus: notify,
        onServiceResult: serviceResult,
        onTopics: (topics) => {
          if (!current()) return;
          // advertise 到齐 → 行表补齐（保留已有计数/订阅态）
          setRows((cur) => {
            const byTopic = new Map(cur.map((r) => [r.topic, r]));
            const merged = topics.map((t) => byTopic.get(t.topic) ?? {
              topic: t.topic,
              type: t.type,
              count: 0,
              hz: 0,
              sub: false,
            });
            return merged;
          });
        },
        onMessage: (topic, msg, sourceNs) => {
          if (!current()) return;
          countMessage(topic);
          // K3：进工作台数据源
          const info = conn.channelInfoOf(topic);
          if (info) liveSink?.ingest(topic, info.type, info.encoding, info.schemaName, info.schema, msg, sourceNs);
        },
      }, graph);
      connRef.current = conn;
      conn.connect();
      // advertise 通常在连接后到达——重放已有订阅
      for (const r of rows) if (r.sub) conn.subscribe(r.topic, r.type);
      return;
    }
    const conn = new LiveConnection({
      url: theUrl,
      protocol: theProto,
      onStatus: notify,
      onServiceResult: serviceResult,
      onMessage: (topic, msg, sourceNs) => {
        if (!current()) return;
        const type = rowsRef.current.find(r => r.topic === topic)?.type ?? "";
        liveSink?.ingest(topic, type, "json", type, undefined, msg, sourceNs);
        countMessage(topic);
      },
    });
    connRef.current = conn;
    conn.connect();
    // 重新应用已有订阅
    for (const r of rows) if (r.sub) conn.subscribe(r.topic, r.type);
  };

  const disconnect = () => {
    setParams({});pinParams({});
    release();
    setXvpStats(null);
    report({ state: "closed" });
  };
  const disconnectRef = useRef(disconnect);
  disconnectRef.current = disconnect;

  const toggle = (topic: string, type: string, on: boolean) => {
    if (on) connRef.current?.subscribe(topic, type);
    else connRef.current?.unsubscribe(topic);
    upsert(topic, type, on);
  };

  const stateColor =
    status.state === "open" ? "var(--xv-ok)" : status.state === "connecting" ? "var(--xv-warn)" : status.state === "error" ? "var(--xv-danger)" : "var(--xv-text-faint)";
  const state = t(status.state === "open" ? "app.connected" : status.state === "connecting" ? "ux.connecting" :
    status.state === "error" ? "live.failed" : attempted ? "ux.disconnected" : "live.idle");

  return (
    <div className="xv-live-console" style={{ padding: "var(--xv-space-12)", height: "100%", display: "flex", flexDirection: "column", background: "var(--xv-bg)", gap: "var(--xv-space-8)" }}>
      <div style={{ display: "flex", gap: "var(--xv-space-6)", alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ width: 8, height: 8, borderRadius: "var(--xv-radius-sm)", background: stateColor }} />
        <input value={url} onChange={(e) => setUrl(e.target.value)} className="xv-input" style={{ flex: 1, minWidth: 180 }} placeholder="ws://host:9090" />
        <select value={protocol} onChange={(e) => setProtocol(e.target.value as LiveProtocol | "xvp")} className="xv-select">
          <option value="rosbridge">rosbridge</option>
          <option value="xvp">{t("live.xvpStream")}</option>
          <option value="foxglove">Foxglove Bridge</option>
        </select>
        {status.state === "connecting" && <span role="status">{t("ux.connecting")}</span>}
        {attempted && (status.state==="closed"||status.state==="error") && <strong role="status">{t("ux.disconnected")}</strong>}
        {status.state === "open" || status.state==="connecting" ? (
          <Button size="sm" onClick={disconnect}>{t("app.disconnect")}</Button>
        ) : (
          <Button size="sm" onClick={() => connect()}>{t(attempted?"ux.reconnect":"app.connect")}</Button>
        )}
      </div>
      <div data-live-state={status.state} style={{ fontSize: "var(--xv-font-size-2xs)", color: "var(--xv-text-faint)" }}>
        {t("live.statusLine", { state, detail: status.detail ? ` · ${status.detail}` : "", subscribed: rows.filter((r) => r.sub).length })}
        {xvpStats && (
          <span style={{ color: "var(--xv-accent-strong)" }}>
            {" "}{t("live.xvpStats", { channels: xvpStats.channels, blocks: xvpStats.blocks, kb: (xvpStats.bytes / 1024).toFixed(1) })}
          </span>
        )}
      </div>

      <div style={{ display: "flex", gap: "var(--xv-space-6)" }}>
        <LiveTopicInput value={manualTopic} topics={rows} change={setManualTopic} aria-label={t("live.subscribe")+" · "+t("graph.topic")} placeholder="/topic" className="xv-input" style={{ flex: 1 }} />
        <input value={manualType} onChange={(e) => setManualType(e.target.value)} placeholder="sensor_msgs/msg/LaserScan" className="xv-input" style={{ flex: 1 }} />
        <Button size="sm"
          
          disabled={!manualTopic.trim()}
          onClick={() => {
            upsert(manualTopic.trim(), manualType, true);
            connRef.current?.subscribe(manualTopic.trim(), manualType);
            setManualTopic("");
          }}
        >
          {t("live.subscribe")}
        </Button>
      </div>

      {status.state==="open" && connRef.current && pubType==="geometry_msgs/msg/Twist" && pubTopic &&
        <LiveDrive key={pubTopic} link={connRef.current} topic={pubTopic}/>}
      <div className="xv-section-title">{t("live.publish")} · {t("view.live")}</div>
      <div style={{ borderTop: "1px solid var(--xv-border)", paddingTop: "var(--xv-space-8)", display: "flex", flexDirection: "column", gap: "var(--xv-space-6)" }}>
        <div style={{ display: "flex", gap: "var(--xv-space-6)" }}>
          <span style={{ fontSize: "var(--xv-font-size-2xs)", color: "var(--xv-text-faint)", width: 40 }}>{t("live.publish")}</span>
          <LiveTopicInput value={draftTopic} topics={rows} change={setPubTopic} aria-label={t("live.publish")+" · "+t("graph.topic")} className="xv-input" style={{ width: 150 }} />
          <input value={pubType} onChange={(e) => setPubType(e.target.value)} className="xv-input" style={{ width: 190 }} />
          <input value={pubJson} onChange={(e) => setPubJson(e.target.value)} className="xv-input" style={{ flex: 1 }} />
          <Button size="sm"
            
            onClick={() => {
              try {
                const conn=connRef.current;
                const ok=conn instanceof FoxgloveConnection
                  ? conn.publishMessage(pubTopic,pubType,JSON.parse(pubJson))
                  : conn?.publish(pubTopic,pubType,JSON.parse(pubJson));
                setControl(ok ? {key:"live.published",args:{topic:pubTopic}} : {key:"live.unavailable"});
              } catch (e) {
                setControl({key:"live.invalidJson",args:{err:String(e).slice(0,60)}});
              }
            }}
          >
            {t("live.send")}
          </Button>
        </div>
        <div style={{ display: "flex", gap: "var(--xv-space-6)" }}>
          <span style={{ fontSize: "var(--xv-font-size-2xs)", color: "var(--xv-text-faint)", width: 40 }}>{t("live.service")}</span>
          <input value={svcName} onChange={(e) => setSvcName(e.target.value)} className="xv-input" style={{ width: 200 }} />
          <input value={svcArgs} onChange={(e) => setSvcArgs(e.target.value)} className="xv-input" style={{ flex: 1 }} />
          <Button size="sm"
            
            onClick={() => {
              try {
                const id = connRef.current?.callService(svcName, JSON.parse(svcArgs));
                setControl(id ? {key:"live.calling",args:{name:svcName}} : {key:"live.unavailable"});
              } catch (e) {
                setControl({key:"live.invalidJson",args:{err:String(e).slice(0,60)}});
              }
            }}
          >
            {t("live.invoke")}
          </Button>
        </div>
        <div style={{ display: "flex", gap: "var(--xv-space-6)" }}>
          <span style={{ fontSize: "var(--xv-font-size-2xs)", color: "var(--xv-text-faint)", width: 40 }}>{t("live.param")}</span>
          <input value={paramName} onChange={(e) => setParamName(e.target.value)} className="xv-input" style={{ flex: 1 }} />
          <input value={paramValue} onChange={(e) => setParamValue(e.target.value)} className="xv-input" style={{ width: 120 }} />
          <Button size="sm"
            
            onClick={() => {
              let v: unknown = paramValue;
              try { v = JSON.parse(paramValue); } catch { /* 字符串 */ }
              const ok = connRef.current?.setParam(paramName, v);
              setControl(ok ? {key:"live.paramSet",args:{name:paramName}} : {key:"live.unavailable"});
            }}
          >
            {t("live.set")}
          </Button>
          <Button size="sm" onClick={() => {if(!connRef.current?.getParam(paramName))setControl({key:"live.unavailable"});}}>{t("live.read")}</Button>
        </div>
        {Object.keys(params).length>0&&<div className="xv-lab-bar">
          <Button size="sm" onClick={()=>pinParams(params)}>{t("lab.pin")}</Button>
          {Object.entries(params).map(([k,v])=><button className="xv-btn" key={k} onClick={()=>{setParamName(k);setParamValue(v)}}>
            {k} · {Object.hasOwn(baseline,k)&&baseline[k]!==v?baseline[k]+" → ":""}{v}
          </button>)}
        </div>}
        {(ctrlMsg || svcResult) && (
          <div style={{ fontSize: "var(--xv-font-size-2xs)", color: "var(--xv-text-dim)", fontFamily: "var(--xv-font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {ctrlMsg} {svcResult}
          </div>
        )}
      </div>
      <div style={{ flex: 1, overflowY: "auto", fontSize: "var(--xv-font-size-xs)", fontFamily: "var(--xv-font-mono)" }}>
        {rows.length === 0 && <div style={{ color: "var(--xv-text-faint)" }}>{t("live.emptyHint")}</div>}
        {rows.map((r) => (
          <div key={r.topic} style={{ display: "flex", gap: "var(--xv-space-6)", alignItems: "center", padding: "var(--xv-space-4) 0", borderBottom: "1px solid var(--xv-border-subtle)" }}>
            <input type="checkbox" aria-label={r.topic} checked={r.sub} onChange={(e) => toggle(r.topic, r.type, e.target.checked)} />
            <span style={{ color: "var(--xv-text-mid)", flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.topic}</span>
            <span style={{ color: "var(--xv-text-faint)", width: 150, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.type}</span>
            <span style={{ color: "var(--xv-text-dim)", width: 56, textAlign: "right" }}>{r.count}</span>
            <span style={{ color: "var(--xv-ok)", width: 56, textAlign: "right" }}>{r.hz ? `${r.hz}Hz` : "—"}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
