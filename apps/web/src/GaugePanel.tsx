import { PanelStatus } from "./panels/PanelStatus";
import { TopicSelect } from "./ui/TopicSelect";
import { usePanelPackEpoch, usePanelBinding, usePanelText } from "./panels/controls";
/**
 * Gauge/Indicator 面板：单值仪表（2D 弧形表盘）或布尔指示灯。
 * 当前值 = playhead 附近 numeric_series 采样（Rust 侧扫描）。
 */
import { isPointValue, type SeriesValue } from "./seriesValues";
import { t } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { useElementSize } from "./useElementSize";
import { recordingSeries, type DataSource } from "./datasource";
import { themeColor } from "./theme";

export interface GaugePanelProps {
  initialPath?: string;
  initialChannel?: number | null;
  indicator?: boolean;
  ds: DataSource | null;
  channels: { id: number; topic: string; encoding: string; kind?: string; paths?: string[] }[];
  timeNs: number;
}

export function GaugePanel({ ds, channels, timeNs, initialChannel, initialPath, indicator }: GaugePanelProps) {
  const dataEpoch = usePanelPackEpoch();
  const [channelId, setChannelId] = usePanelBinding(initialChannel ?? null);
  const [path, setPath] = usePanelText("pa", initialPath);
  const [mode, setMode] = usePanelText("mode", indicator ? "indicator" : "gauge");
  const [value, setValue] = useState<number | null>(null);
  const [error, setError] = useState("");
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const channel = channels.find((c) => c.id === channelId);
  const paths = [...new Set([...(channel?.paths ?? []),...(initialPath && channelId===initialChannel?[initialPath]:[])])];

  useEffect(() => {
    if (!ds || channelId === null || !path) {
      setValue(null);
      return;
    }
    try {
      const recording = recordingSeries(ds, channelId, path);
      const r = recording ?? JSON.parse(ds.numeric_series(channelId, Math.max(0, timeNs - 1e9), timeNs, path, "")) as { values: SeriesValue[] };
      const vals = r.values ?? [];
      // 最后一个有值的点（null 是 inf / nan）
      let last: number | null = null;
      for (let i = vals.length - 1; i >= 0; i--) {
        if (recording && recording.times[i] > timeNs) continue;
        if (recording && recording.times[i] < timeNs - 1e9) break;
        if (isPointValue(vals[i])) {
          last = vals[i];
          break;
        }
      }
      setValue(last);
      setError("");
    } catch (e) {
      setValue(null);
      setError(String(e).replace("Error:", "").trim().slice(0, 100));
    }
  }, [dataEpoch, ds, channelId, path, timeNs]);

  const plotSize = useElementSize<HTMLDivElement>();

  // gauge 绘制
  useEffect(() => {
    if (mode !== "gauge") return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, plotSize.width);
    const h = Math.max(1, plotSize.height);
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const cx = w / 2;
    const r = Math.max(1, Math.min(w / 2 - 16, h - 26));
    const cy = (h + r) / 2 - 8;
    // 弧（-180°..0°）
    ctx.lineWidth = 10;
    ctx.strokeStyle = themeColor("--xv-canvas-tick");
    ctx.beginPath();
    ctx.arc(cx, cy, r, Math.PI, 2 * Math.PI);
    ctx.stroke();
    if (value !== null && Number.isFinite(value)) {
      const t = Math.max(0, Math.min(1, value / 100));
      ctx.strokeStyle = themeColor("--xv-accent");
      ctx.beginPath();
      ctx.arc(cx, cy, r, Math.PI, Math.PI + t * Math.PI);
      ctx.stroke();
    }
    ctx.fillStyle = themeColor("--xv-text");
    ctx.font = "18px ui-monospace, monospace";
    const text = value === null ? "—" : value.toFixed(1);
    ctx.fillText(text, cx - ctx.measureText(text).width / 2, cy - 8);
  }, [mode, value, plotSize.width, plotSize.height]);

  const isBool = value === 0 || value === 1;

  return (
    <div style={{ padding: "var(--xv-space-8)", height: "100%", display: "flex", flexDirection: "column" }}>
      <div className="xv-panel-tools" style={{ display: "flex", gap: "var(--xv-space-6)", marginBottom: "var(--xv-space-6)", flexWrap: "wrap" }}>
        <TopicSelect
          className="xv-select"
          value={channelId ?? ""}
          onChange={(e) => setChannelId(e.target.value === "" ? null : Number(e.target.value))}
          style={{ maxWidth: 200 }}
        >
          <option value="">{t("panel.selectChannel")}</option>
          {channels
            .filter((c) => c.kind !== "video" && c.kind !== "image")
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.topic}
              </option>
            ))}
        </TopicSelect>
        <select
          className="xv-select"
          disabled={!paths.length}
          value={path}
          onChange={(e) => setPath(e.target.value)}
          style={{ maxWidth: 180 }}
        >
          <option value="">{t("gauge.pickPath")}</option>
          {paths.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
        <select
          className="xv-select"
          value={mode}
          onChange={(e) => setMode(e.target.value as "gauge" | "indicator")}
          
        >
          <option value="gauge">{t("gauge.modeGauge")}</option>
          <option value="indicator">{t("gauge.modeIndicator")}</option>
        </select>
      </div>
      <PanelStatus message={error} />
      <div ref={plotSize.ref} style={{ flex: 1, minHeight: 0, position: "relative" }}>
      {mode === "gauge" ? (
        <canvas ref={canvasRef} style={{ width: "100%", height: "100%", position: "absolute", inset: 0, display: "block" }} />
      ) : (
        <div style={{ height: "100%", display: "grid", placeItems: "center" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "var(--xv-space-12)" }}>
            <span
              style={{
                width: 22,
                height: 22,
                borderRadius: "var(--xv-radius-full)",
                background: value === 1 ? "var(--xv-ok)" : value === 0 ? "var(--xv-text-faint)" : "var(--xv-warn)",
              }}
            />
            <span className="xv-readout">
              {value === null ? "—" : isBool ? t(value === 1 ? "gauge.on" : "gauge.off") : String(value)}
            </span>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
