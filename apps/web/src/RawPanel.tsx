import type {DerivedView} from "./extensions/derivedSource";
import { TopicSelect } from "./ui/TopicSelect";
import { usePanelPackEpoch, usePanelBinding } from "./panels/controls";
import type { ObjectLink } from "./scene/parse";
/**
 * Raw 面板：选中通道在当前时刻的最新消息（元数据 + hex/文本视图）。
 * 数据经 wasm raw_message（cell 解压 + 消息解码全在 Rust）。
 */
import {applyExtTransforms,extTransforms,providerVersion,subscribeExt,contributions,backgroundOf} from "./extensions/manager";
import {useSyncExternalStore} from "react";
import { t,getLang,localWords } from "./i18n";
import words from "./extensions/liveWords.json";
import { useEffect, useMemo, useState, useRef } from "react";
import { prof } from "./perf";
import type { DataSource } from "./datasource";
import { Button } from "./ui/Button";

interface RawMessage {
  channel: number;
  topic: string;
  seq: number;
  t: number;
  size: number;
  base64: string;
}

export interface RawPanelProps extends ObjectLink {
  ds: DataSource | null;
  channels: import("./panels/registry").ChannelLike[];
  onDerived?:(view:DerivedView)=>void;
  generated?:DerivedView[];
  stopDerived?:(view:DerivedView)=>void;
  /** 初始绑定通道（工作台播种）；null = 未绑定（面板内选择） */
  channelId: number | null;
  timeNs: number;
  /** 面板设置（B2）：view = hex | text，随布局持久化 */
  settings?: Record<string, unknown>;
  onSettingChange?: (key: string, value: unknown) => void;
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function hexDump(data: Uint8Array, maxRows = 32): string {
  const lines: string[] = [];
  for (let row = 0; row * 16 < Math.min(data.length, maxRows * 16); row++) {
    const off = row * 16;
    const slice = data.subarray(off, off + 16);
    const hex = Array.from(slice)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join(" ")
      .padEnd(47, " ");
    const ascii = Array.from(slice)
      .map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : "."))
      .join("");
    lines.push(`${off.toString(16).padStart(8, "0")}  ${hex}  |${ascii}|`);
  }
  if (data.length > maxRows * 16) {
    lines.push(t("raw.truncated", { total: data.length, shown: maxRows * 16 }));
  }
  return lines.join("\n");
}

export function RawPanel({ onDerived,generated,stopDerived, linkedObject, ds, channels, channelId: initialChannelId, timeNs, settings, onSettingChange }: RawPanelProps) {
  const dataEpoch = usePanelPackEpoch();
  const [channelId, setChannelId] = usePanelBinding(initialChannelId);
  const [msg, setMsg] = useState<RawMessage | null>(null);
  const [error, setError] = useState("");
  // 显示格式：设置里存了就跟着设置走（设置窗口与面板内按钮写同一份）；没传设置时退回本地状态
  const [localView, setLocalView] = useState<"hex" | "text">("hex");
  const view: "hex" | "text" = settings ? (settings.view === "text" ? "text" : "hex") : localView;
  const setView = (v: "hex" | "text") => {
    if (settings) onSettingChange?.("view", v);
    else setLocalView(v);
  };


  const [follow, setFollow] = useState(false);
  const linked = follow ? linkedObject : null;
  const activeChannel = linked?.channel ?? channelId;
  const revision=useSyncExternalStore(subscribeExt,providerVersion);
  const [derived,setDerived]=useState("");
  const [original,setOriginal]=useState(false);
  const virtual=contributions("derivedTopics").filter(c=>backgroundOf(c.ext)?.manifest.permissions.includes("data:read"));
  const selected=virtual.find(c=>c.uid===derived&&channels.some(ch=>ch.id===activeChannel&&ch.topic===c.topic));
  const task=useRef<AbortController | null>(null);
  const [creating,busy]=useState(false);
  const [failed,fail]=useState(false);
  const outputTopic=selected && "/derived/"+selected.uid;
  const added=!!outputTopic && channels.some(c=>c.topic===outputTopic);
  const live=ds?.kind==="live";
  const w=localWords(words[getLang()]);
  const stream=generated?.find(v=>v.live && (selected?v.channel.topic===outputTopic:v.channel.id===activeChannel));
  const readChannel=stream?.channel.id??activeChannel;
  const channelInfo=channels.find(c=>c.id===activeChannel);
  const sourceKey=ds?.info??ds;
  useEffect(()=>{
    busy(false);fail(false);
    return ()=>{ task.current?.abort(); task.current=null; };
  },[sourceKey,derived,activeChannel,revision]);
  async function share() {
    if(task.current){task.current.abort();task.current=null;busy(false);return;}
    if(!ds||!selected||!onDerived||activeChannel===null||!outputTopic||added)return;
    const owner=backgroundOf(selected.ext);
    if(!owner)return;
    const controller=task.current=new AbortController();
    busy(true);fail(false);
    try{
      const {materialize}=await import("./extensions/derivedSource");
      const view=await materialize(ds,channels,activeChannel,outputTopic,
        args=>owner.invoke("derive:"+selected.id,args),controller.signal);
      if(!controller.signal.aborted)onDerived(view);
    }catch{if(!controller.signal.aborted)fail(true);}
    finally{if(task.current===controller){task.current=null;busy(false);}}
  }
  const ticket=useRef(0);
  const lastLogRef = useRef(-1);
  useEffect(() => { if (!ds?.continuousWindow) lastLogRef.current = -1; }, [ds]);
  useEffect(()=>{lastLogRef.current=-1;ticket.current++;return()=>{ticket.current++;};},[activeChannel,revision,original,derived,ds]);
  useEffect(() => {
    if (!ds || readChannel === null) {
      setMsg(null);
      setError("");
      lastLogRef.current = -1;
      return;
    }
    // 消息没变就不重新取（base64 整包 + JSON 解析 + hex 渲染都很贵）
    try {
      const lt = ds.latest_log_time?.(readChannel, timeNs) ?? -1;
      if (lt >= 0 && lt === lastLogRef.current) return;
      const next=++ticket.current;
      const parsed = prof("Raw 取消息", () => JSON.parse(ds.raw_message(readChannel, timeNs)) as RawMessage); // i18n-ignore：prof 热点标签，只进控制台 / 扩展 API（开发者诊断），不是界面文字
      const apply=()=>{
        if(ticket.current!==next)return;
        const base64=original?parsed.base64:applyExtTransforms(parsed.topic,readChannel,parsed.t,parsed.base64,apply);
        setMsg({...parsed,base64,size:base64===parsed.base64?parsed.size:atob(base64).length});
      };
      if(stream) setMsg(parsed);
      else if(selected){
        void backgroundOf(selected.ext)?.invoke("derive:"+selected.id,{...parsed,timeNs:parsed.t,mode:"preview",encoding:channelInfo?.encoding,schemaName:channelInfo?.schemaName}).then(value=>{
          if(ticket.current!==next)return;
          const bytes=new TextEncoder().encode(JSON.stringify(value));
          let binary="";
          for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
          setMsg({...parsed,topic:selected.title,base64:btoa(binary),size:bytes.length});
        }).catch(e=>{if(ticket.current===next){setError(String(e));setMsg(null);}});
      }else apply();
      lastLogRef.current = lt;
      setError("");
    } catch (e) {
      ticket.current++;
      lastLogRef.current = -1;
      setMsg(null);
      setError(String(e).replace("Error:", "").trim());
    }
  }, [dataEpoch, ds, readChannel, timeNs,revision,original,derived,stream,channelInfo?.encoding,channelInfo?.schemaName]);

  const bytes = useMemo(() => (msg ? b64ToBytes(msg.base64) : null), [msg]);

  const entityText = useMemo(() => {
    if (!linked || !bytes || msg?.channel !== linked.channel) return null;
    try {
      const entities = JSON.parse(new TextDecoder().decode(bytes)).entities;
      const item = Array.isArray(entities) && entities.find(e => e?.id === linked.id);
      if (item) return JSON.stringify(item, null, 2);
    } catch { /* No JSON scene in this message. */ }
    return t("raw.noEntity");
  }, [bytes, msg, linked]);

  return (
    <div style={{ padding: "var(--xv-space-8)", height: "100%", minHeight: 0, boxSizing: "border-box", display: "flex", flexDirection: "column" }}>
      <div className="xv-panel-tools">
      {(linkedObject || follow) && <label>
        <input type="checkbox" checked={follow} onChange={e => setFollow(e.target.checked)} />
        {t("raw.followEntity")} {linkedObject?.id}
      </label>}
      <TopicSelect
        aria-label={t("raw.pickChannel")}
        disabled={!!linked}
        className="xv-select"
        value={selected?.uid??activeChannel??""}
        onChange={e=>{
          const choice=virtual.find(v=>v.uid===e.target.value);
          setDerived(choice?.uid??"");
          setChannelId(choice?channels.find(c=>c.topic===choice.topic)!.id:e.target.value===""?null:Number(e.target.value));
        }}
        title={channels.find(c => c.id === activeChannel)?.topic}
      >
        <option value="">{t("raw.pickChannel")}</option>
        {channels
          .filter((c) => c.kind !== "video" && c.kind !== "image")
          .map((c) => (
            <option key={c.id} value={c.id}>
              {c.topic}
            </option>
          ))}
        {virtual.filter(v=>channels.some(ch=>ch.topic===v.topic)).map(v=><option key={v.uid} value={v.uid}>{v.title} · {v.ext}</option>)}
      </TopicSelect>
      {selected&&onDerived&&!stream&&<Button size="sm" data-share-derived="" disabled={added}
        title={outputTopic} onClick={share}>{live&&!creating?w.start:t(added?"ext.shared":creating?"ext.cancel":"ext.materialize")}</Button>}
      {stream?.live && <>
        <Button size="sm" data-stop-derived="" onClick={()=>{
          stopDerived?.(stream);
          if (!selected) setChannelId(null);
          setDerived("");
        }}>{w.stop}</Button>
        <span data-live-derived="" title={stream.channel.topic}>{w.published} {stream.live.stats.published}
          {" · "}{w.dropped} {stream.live.stats.dropped}{" · "}{w.errors} {stream.live.stats.errors}</span>
      </>}
      {failed&&<span role="alert">{live?w.failed:t("ext.incomplete")}</span>}
      {(contributions("decoders").length>0||extTransforms().length>0)&&!selected&&<label>
        <input type="checkbox" checked={original} onChange={e=>setOriginal(e.target.checked)}/>{t("ext.originalBytes")}</label>}
              <Button
                size="sm"
                aria-label={t("raw.toggleViewTitle")}
        disabled={!msg || !bytes || !!linked}
                active={!linked && view === "hex"}
                aria-pressed={view === "hex"}
                onClick={() => setView(view === "hex" ? "text" : "hex")}
                title={t("raw.toggleViewTitle")}
              >
                {view === "hex" ? t("raw.text") : t("settings.hex")}
              </Button>
      </div>
      <div className="xv-message-meta">
        {msg && bytes ? <>
          <span style={{ color: "var(--xv-accent)" }}>{msg.topic}</span>
          <span data-raw-seq={msg.seq}>{t("raw.sequence")} {msg.seq}</span>
          <span title={String(msg.t)}>{new Date(msg.t / 1e6).toLocaleTimeString()}</span>
          <span>{t("raw.sizeBytes", { size: msg.size })}</span>
        </> : <span role="status">{error || t(activeChannel === null ? "raw.pickChannelHint" : "raw.loading")}</span>}
      </div>
      {msg && bytes && (
          <pre
            style={{
              margin: 0,
              background: "var(--xv-code-bg)",
              border: "1px solid var(--xv-border)",
              borderRadius: "var(--xv-radius-md)",
              padding: "var(--xv-space-12)",
              fontSize: "var(--xv-font-size-xs)",
              fontFamily: "var(--xv-font-mono)",
              color: "var(--xv-code-text)",
              overflow: "auto",
              flex: 1,
              minHeight: 0,
              whiteSpace: !linked && view === "hex" ? "pre" : "pre-wrap",
            }}
          >
            {entityText ?? (view === "hex"
              ? hexDump(bytes)
              : new TextDecoder("utf-8", { fatal: false })
                  .decode(bytes)
                  .replace(/[^\x20-\x7e\n]/g, "."))}
          </pre>
      )}
    </div>
  );
}
