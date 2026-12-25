import { PanelStatus } from "./panels/PanelStatus";
import { TopicSelect } from "./ui/TopicSelect";
import { usePanelPackEpoch, usePanelBinding, usePanelText } from "./panels/controls";
/**
 * 状态机面板（对标 Foxglove State Transmissions）：从指定 json 通道的某个字段
 * 提取状态序列，按时间轴画状态段（颜色 + 标签）。
 */
import { isPointValue, type SeriesValue } from "./seriesValues";
import { t } from "./i18n";
import { useEffect, useMemo, useState } from "react";
import { recordingSeries, type DataSource } from "./datasource";

export interface StatesPanelProps {
  ds: DataSource | null;
  channels: { id: number; topic: string; encoding: string; kind?: string; paths?: string[] }[];
  t0: number;
  t1: number;
  timeNs: number;
  onSeek?: (t: number) => void;
}

interface Segment {
  t: number;
  v: number;
}

/** 曲线按出现顺序取色。序列色在 workspace.css 里定义（--xv-series-1…8），与状态色分开 */
const PALETTE = [
  "var(--xv-series-1)",
  "var(--xv-series-2)",
  "var(--xv-series-3)",
  "var(--xv-series-4)",
  "var(--xv-series-5)",
  "var(--xv-series-6)",
  "var(--xv-series-7)",
  "var(--xv-series-8)",
];

export function StatesPanel({ ds, channels, t0, t1, timeNs, onSeek }: StatesPanelProps) {
  const dataEpoch = usePanelPackEpoch();
  const [channelId, setChannelId] = usePanelBinding(null);
  const [path, setPath] = usePanelText("pa");
  const [data, setData] = useState<Segment[]>([]);
  const [error, setError] = useState("");
  const selectable = useMemo(() => channels.filter((c) => c.encoding === "json" && c.kind !== "video"), [channels]);
  const channel = channels.find((c) => c.id === channelId);

  useEffect(() => {
    if (!ds || channelId === null || !path) {
      setData([]);
      return;
    }
    try {
      const r = recordingSeries(ds, channelId, path) ??
        JSON.parse(ds.numeric_series(channelId, t0, t1, path, "")) as { times: number[]; values: SeriesValue[] };
      const segs: Segment[] = [];
      for (let i = 0; i < r.times.length; i++) {
        // 没有值的点（inf / nan → null）不算一种状态
        const v = r.values[i];
        if (!isPointValue(v)) continue;
        if (segs.length === 0 || segs[segs.length - 1].v !== v) segs.push({ t: r.times[i], v });
      }
      setData(segs);
      setError("");
    } catch (e) {
      setData([]);
      setError(String(e).replace("Error:", "").trim().slice(0, 110));
    }
  }, [dataEpoch, ds, channelId, path, t0, t1]);

  const span = Math.max(1, t1 - t0);
  const values = [...new Set(data.map((s) => s.v))];
  const colorOf = (v: number) => PALETTE[Math.abs(values.indexOf(v)) % PALETTE.length];

  return (
    <div style={{ padding: "var(--xv-space-8)", height: "100%", display: "flex", flexDirection: "column", background: "var(--xv-bg)" }}>
      <div className="xv-panel-tools" style={{ display: "flex", gap: "var(--xv-space-6)", marginBottom: "var(--xv-space-6)", flexWrap: "wrap" }}>
        <TopicSelect
          className="xv-select"
          value={channelId ?? ""}
          onChange={(e) => setChannelId(e.target.value === "" ? null : Number(e.target.value))}
          style={{ maxWidth: 200 }}
        >
          <option value="">{t("panel.selectChannel")}</option>
          {selectable.map((c) => (
            <option key={c.id} value={c.id}>
              {c.topic}
            </option>
          ))}
        </TopicSelect>
        <select
          className="xv-select"
          disabled={!channel?.paths?.length}
          value={path}
          onChange={(e) => setPath(e.target.value)}
          style={{ maxWidth: 200 }}
        >
          <option value="">{t("states.pickStatePath")}</option>
          {(channel?.paths ?? []).map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
        <span style={{ fontSize: "var(--xv-font-size-xs)", color: "var(--xv-text-dim)" }}>{t("states.segments", { count: data.length })}</span>
      </div>
      <PanelStatus message={error} />
      <div
        style={{ position: "relative", flex: 1, minHeight: 0, background: "var(--xv-bg-elevated)", borderRadius: "var(--xv-radius-sm)", overflow: "hidden", cursor: data.length ? "pointer" : "default" }}
        aria-disabled={!data.length} tabIndex={data.length ? 0 : -1} aria-label={t("panel.states")} role="slider"
        aria-valuemin={0} aria-valuemax={span/1e9} aria-valuenow={(timeNs-t0)/1e9}
        onKeyDown={e=>{
          if(e.key!=="ArrowLeft" && e.key!=="ArrowRight") return;
          e.preventDefault(); e.stopPropagation();
          const point = e.key==="ArrowRight" ? data.find(s=>s.t>timeNs) : [...data].reverse().find(s=>s.t<timeNs);
          if (point) onSeek?.(point.t);
        }}
        onClick={(e) => {
          if (!data.length) return;
          const rect = e.currentTarget.getBoundingClientRect();
          onSeek?.(t0 + ((e.clientX - rect.left) / rect.width) * span);
        }}
      >
        {data.map((s, i) => {
          const next = data[i + 1]?.t ?? t1;
          const left = ((s.t - t0) / span) * 100;
          const width = ((next - s.t) / span) * 100;
          return (
            <div
              key={`${s.t}-${i}`}
              title={`${((s.t - t0) / 1e9).toFixed(2)}s → ${v(v0(s.v))}`}
              style={{
                position: "absolute",
                left: `${left}%`,
                width: `${Math.max(0.4, width)}%`,
                top: 0,
                bottom: 0,
                background: colorOf(s.v),
                opacity: 0.75,
                borderRight: "1px solid var(--xv-bg)",
              }}
            />
          );
        })}
        {/* 播放头 */}
        <div
          style={{
            position: "absolute",
            left: `${(((timeNs - t0) / span) * 100).toFixed(2)}%`,
            top: 0,
            bottom: 0,
            width: 2,
            background: "var(--xv-bg-elevated)",
          }}
        />
      </div>
      <div style={{ display: "flex", gap: "var(--xv-space-12)", flexWrap: "wrap", marginTop: "var(--xv-space-6)" }}>
        {values.map((v0v) => (
          <span key={v0v} style={{ fontSize: "var(--xv-font-size-2xs)", color: "var(--xv-text-dim)", display: "flex", alignItems: "center", gap: "var(--xv-space-4)" }}>
            <span style={{ width: 8, height: 8, background: colorOf(v0v), display: "inline-block", borderRadius: "var(--xv-radius-sm)" }} />
            {v(v0v)}
          </span>
        ))}
      </div>
    </div>
  );
}

function v0(v: number) {
  return v;
}
function v(x: number) {
  return Number.isInteger(x) ? String(x) : x.toFixed(2);
}
