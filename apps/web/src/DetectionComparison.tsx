import { useMemo, useRef, useState } from "react";
import type { DataSource } from "./datasource";
import { getLocale, localWords, t } from "./i18n";
import { ensurePacksForChannels } from "./loader";
import { isSceneChannel, type ChannelLike } from "./panels/registry";
import { downloadCsv } from "./review";
import type { RosDecoded } from "./ros/scene";
import { pairDetections, readDetections, scoreDetections, type DetectionBinding, type DetectionPair } from "./scene/detectionPairs";
import type { ObjectRef } from "./scene/parse";
import { Button } from "./ui/Button";
import { TopicSelect } from "./ui/TopicSelect";
import detectionWords from "./detectionWords.json";

export function detectionText(key:keyof typeof detectionWords.en) {
  const words = detectionWords[getLocale() === "zh" ? "zh" : "en"];
  return localWords(words)[key];
}

interface Source {
  ds: DataSource;
  channels: ChannelLike[];
  preferred?: number;
  time: number;
}
interface Mapping extends DetectionBinding { channel?: number }
const initial: Mapping = { list:"entities", key:"id", renderId:"id" };
const payloadLimit = 4 * 1024 * 1024;
const supported = (c: ChannelLike) => ["json", "cdr", "ros1"].includes(c.encoding.toLowerCase());
const identity = (ds: DataSource) => ds.recordingIdentity ?? ds.info ?? ds;
const states = ["paired", "a-only", "b-only", "ambiguous"] as const;
const statusKey = {
  paired:"compare.detectionPaired", "a-only":"compare.detectionAOnly",
  "b-only":"compare.detectionBOnly", ambiguous:"compare.detectionAmbiguous",
} as const;
const bindingFields = {
  list:"compare.detectionList", key:"compare.detectionKey", renderId:"compare.detectionRender",
} as const;

async function read(source: Source, channel: ChannelLike, binding: Mapping, ageNs: number) {
  const { ds, time } = source;
  if (ds.ensurePack) await ensurePacksForChannels(ds, ds.baseUrl, [channel.id]);
  const method = channel.encoding.toLowerCase() === "json" ? "raw_message" : "ros_decode_message";
  const readMessage = method === "raw_message" ? ds.raw_message : ds.ros_decode_message;
  if (!readMessage) throw new Error("array");
  const raw = ds.queryReady ? await ds.queryReady(method, [channel.id, time]) : readMessage.call(ds, channel.id, time);
  if (typeof raw !== "string" || raw.length > payloadLimit * 2) throw new Error("limit");
  const msg = JSON.parse(raw) as RosDecoded & { base64?: string };
  if (!Number.isFinite(msg.t) || msg.t > time || time - msg.t > ageNs) throw new Error("stale");
  if (!Number.isSafeInteger(msg.size) || msg.size < 0 || msg.size > payloadLimit) throw new Error("limit");
  const value: unknown = method === "raw_message"
    ? JSON.parse(new TextDecoder("utf-8", { fatal:true }).decode(Uint8Array.from(atob(msg.base64 ?? ""), c => c.charCodeAt(0))))
    : msg.value;
  return { ...readDetections(value, { list:binding.list.trim(), key:binding.key.trim(), renderId:binding.renderId.trim() }),
    sourceTime:msg.t, topic:channel.topic, channel:channel.id };
}

function TargetBinding({ side, channels, channel, mapping, set }: {
  side:"A" | "B"; channels:ChannelLike[]; channel?:ChannelLike;
  mapping:Mapping; set:(mapping:Mapping)=>void;
}) {
  return <fieldset className="xv-detection-binding">
    <legend>{side}</legend>
    <TopicSelect className="xv-select" aria-label={side + " · " + detectionText("compare.detectionTopic")} value={channel?.id ?? ""}
      onChange={e => set({ ...mapping, channel:e.target.value === "" ? undefined : Number(e.target.value) })}>
      <option value="">{t("compare.pickChannel")}</option>
      {channels.filter(supported).map(c => <option key={c.id} value={c.id} data-topic={c.topic}>{c.topic}</option>)}
    </TopicSelect>
    {(["list", "key", "renderId"] as const).map(field => <label key={field}>{detectionText(bindingFields[field])}
      <input className="xv-input" aria-label={side + " · " + detectionText(bindingFields[field])} value={mapping[field]} maxLength={128}
        onChange={e => set({ ...mapping, [field]:e.target.value })} />
    </label>)}
  </fieldset>;
}

export function DetectionComparison({ a, b, playing, inRange, onHighlight }: {
  a:Source; b:Source; playing?:boolean; inRange:boolean;
  onHighlight:(a:ObjectRef|null,b:ObjectRef|null)=>void;
}) {
  const [ma, setA] = useState(initial);
  const [mb, setB] = useState(initial);
  const [reference, setReference] = useState(false);
  const [age, setAge] = useState(250);
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState<DetectionPair["status"] | "all">("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const [report, setReport] = useState<{
    a:Awaited<ReturnType<typeof read>>; b:Awaited<ReturnType<typeof read>>;
    keyA:object; keyB:object; timeA:number; timeB:number; age:number; rows:DetectionPair[];
  }>();
  const keyA = identity(a.ds), keyB = identity(b.ds);
  const channelA = a.channels.find(c => c.id === (ma.channel ?? a.preferred) && supported(c));
  const channelB = b.channels.find(c => c.id === (mb.channel ?? b.preferred) && supported(c));
  const active = report && report.keyA === keyA && report.keyB === keyB ? report : undefined;
  const current = active && active.timeA === a.time && active.timeB === b.time && !playing &&
    channelA?.id === active.a.channel && channelB?.id === active.b.channel;
  const canScan = !!channelA && !!channelB && inRange && !playing && !!ma.key.trim() && !!mb.key.trim();

  function invalidate() {
    generation.current++;
    setReport(undefined);
    setError("");
    setBusy(false);
  }
  async function scan() {
    if (!channelA || !channelB || !canScan) return;
    const token = ++generation.current;
    setBusy(true);
    setError("");
    setReport(undefined);
    setPage(0);
    try {
      const [left, right] = await Promise.all([read(a, channelA, ma, age * 1e6), read(b, channelB, mb, age * 1e6)]);
      if (token === generation.current)
        setReport({ a:left, b:right, keyA, keyB, timeA:a.time, timeB:b.time, age, rows:pairDetections(left.detections, right.detections) });
    } catch (cause) {
      if (token !== generation.current) return;
      const message = cause instanceof Error ? cause.message : "";
      setError(message === "stale" ? detectionText("compare.detectionStale") :
        message === "array" ? detectionText("compare.detectionInvalid") :
        message === "limit" ? detectionText("compare.detectionLimit") : t("compare.readFailed"));
    } finally {
      if (token === generation.current) setBusy(false);
    }
  }
  const filtered = useMemo(() => active?.rows.filter(row => filter === "all" || row.status === filter) ?? [], [active, filter]);
  const counts = useMemo(() => {
    const result = {paired:0, "a-only":0, "b-only":0, ambiguous:0};
    for (const row of active?.rows ?? []) result[row.status]++;
    return result;
  }, [active]);
  const score = active && reference ? scoreDetections(counts, active.a.unidentified + active.b.unidentified) : undefined;
  const percent = (value:number|null) => value === null ? "—" : (value * 100).toFixed(1).replace(/\.0$/, "") + "%";
  const pageSize = 40;

  return <section className="xv-detection-comparison" aria-label={detectionText("compare.detectionTitle")}>
    <p className="xv-note">{detectionText("compare.detectionHint")}</p>
    <div className="xv-compare-scenes__views">
      <TargetBinding side="A" channels={a.channels} channel={channelA} mapping={ma} set={mapping => { invalidate(); setA(mapping); }} />
      <TargetBinding side="B" channels={b.channels} channel={channelB} mapping={mb} set={mapping => { invalidate(); setB(mapping); }} />
    </div>
    <div className="xv-lab-bar">
      <label>{detectionText("compare.detectionAge")} <input className="xv-input" type="number" min="0" max="10000" value={age}
        onChange={e => { invalidate(); setAge(Math.max(0, Math.min(10000, Number(e.target.value) || 0))); }} /></label>
      <Button size="sm" disabled={busy || !canScan} onClick={() => void scan()}>{busy ? t("app.loading") : detectionText("compare.detectionScan")}</Button>
      <label><input type="checkbox" checked={reference} onChange={e => setReference(e.target.checked)} />
        {detectionText("compare.detectionReference")}</label>
      {active && <Button size="sm" onClick={() => downloadCsv("traxis-detection-pairs", [
        ["A playhead (ns)",active.timeA,"B playhead (ns)",active.timeB,"Maximum age (ms)",active.age],
        ["A topic",active.a.topic,"A log time (ns)",active.a.sourceTime,"A unidentified",active.a.unidentified],
        ["B topic",active.b.topic,"B log time (ns)",active.b.sourceTime,"B unidentified",active.b.unidentified],
        ...(score ? [["Ground truth","A","False positives",score.falsePositive,"Missed",score.missed,
          "Precision",score.precision,"Recall",score.recall]] : []),
        ["Business ID","Status","A render IDs","B render IDs"],
        ...active.rows.map(row => [row.key,row.status,JSON.stringify(row.a.map(d => d.renderId)),JSON.stringify(row.b.map(d => d.renderId))]),
      ])}>CSV</Button>}
    </div>
    {error && <p role="alert">{error}</p>}
    {active && <>
      <div className="xv-lab-bar" data-detection-summary="">
        {states.map(status => <span key={status} data-detection-count={status}>
          {detectionText(statusKey[status])} {counts[status]}
        </span>)}
        <span>{detectionText("compare.detectionUnknown")} A {active.a.unidentified} · B {active.b.unidentified}</span>
        <span>A {active.a.sourceTime} · B {active.b.sourceTime} ns</span>
        <select className="xv-select" aria-label={detectionText("compare.detectionFilter")} value={filter}
          onChange={e => { setFilter(e.target.value as typeof filter); setPage(0); }}>
          <option value="all">{detectionText("compare.detectionFilter")}</option>
          {states.map(status => <option key={status} value={status}>{detectionText(statusKey[status])}</option>)}
        </select>
      </div>
      {reference && <p className="xv-note" data-detection-score="">
        {score ? [
          detectionText("compare.detectionFalse") + " " + score.falsePositive,
          detectionText("compare.detectionMissed") + " " + score.missed,
          detectionText("compare.detectionPrecision") + " " + percent(score.precision),
          detectionText("compare.detectionRecall") + " " + percent(score.recall),
        ].join(" · ") : detectionText("compare.detectionUnscored")}
      </p>}
      <ul className="xv-detection-rows">
        {filtered.slice(page * pageSize, (page + 1) * pageSize).map(row => {
          const idA = channelA && isSceneChannel(channelA) && row.a[0]?.renderId;
          const idB = channelB && isSceneChannel(channelB) && row.b[0]?.renderId;
          return <li key={row.key}><code>{row.key}</code><span>{detectionText(statusKey[row.status])}</span>
            <Button size="sm" disabled={!current || row.status === "ambiguous" || (!idA && !idB)}
              onClick={() => onHighlight(channelA && idA ? {channel:channelA.id,id:idA} : null,
                channelB && idB ? {channel:channelB.id,id:idB} : null)}>{detectionText("compare.detectionHighlight")}</Button>
          </li>;
        })}
      </ul>
      {filtered.length > pageSize && <div className="xv-lab-bar">
        <Button size="sm" aria-label={t("lab.prev")} disabled={page === 0} onClick={() => setPage(page - 1)}>←</Button>
        <span>{page + 1} / {Math.ceil(filtered.length / pageSize)}</span>
        <Button size="sm" disabled={(page + 1) * pageSize >= filtered.length} onClick={() => setPage(page + 1)}>→</Button>
      </div>}
    </>}
  </section>;
}
