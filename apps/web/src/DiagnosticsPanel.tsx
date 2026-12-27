import type { ExtDataSource } from "./extensions/extDataSource";
/**
 * Diagnostics 面板（对标 Foxglove Diagnostics）：按级别聚合日志/状态消息，
 * 统计各通道 error/warn/info 数量并可下钻。
 */
import { usePanelPackEpoch } from "./panels/controls";
import { RosStatus } from "./RosStatus";
import { t } from "./i18n";
import { useEffect, useMemo, useState } from "react";
import type { DataSource } from "./datasource";

export interface DiagnosticsPanelProps {
  ds: DataSource | null;
  channels: { id: number; topic: string; encoding: string; kind?: string; schemaName?:string }[];
  onSeek?:(time:number)=>void;
  timeNs: number;
}

interface Row {
  channelId: number;
  topic: string;
  error: number;
  warn: number;
  info: number;
  last?: string;
  lastT?: number;
}

function classify(text: string): "error" | "warn" | "info" {
  const t = text.toLowerCase();
  if (t.includes("error") || t.includes("fail") || t.includes("错误") || t.includes("异常")) return "error"; // i18n-ignore：消息文本的关键字匹配（取值比较），不是显示文字
  if (t.includes("warn") || t.includes("警告")) return "warn"; // i18n-ignore：同上，关键字匹配
  return "info";
}

export function DiagnosticsPanel({ ds, channels, timeNs, onSeek }: DiagnosticsPanelProps) {
  const [rows, setRows] = useState<Row[]>([]);
  const [scan, setScan] = useState(false);
  const selectable = useMemo(
    () => channels.filter((c) => c.kind !== "video" && c.kind !== "image" && c.kind !== "pointcloud" && !/DiagnosticArray/.test(c.schemaName??"") && /log|event|status/i.test(c.topic+" "+c.schemaName)),
    [channels],
  );

  const dataEpoch = usePanelPackEpoch();
  useEffect(() => {
    if (!ds || selectable.length === 0) return;
    setScan(true);
    const timer = setTimeout(() => {
      const out: Row[] = [];
      for (const c of selectable) {
        try {
          const r = JSON.parse(ds.log_messages!(c.id, timeNs, 60)) as {
            messages: { t: number; text: string }[];
          };
          if (!r.messages || r.messages.length === 0) continue;
          const row: Row = { channelId: c.id, topic: c.topic, error: 0, warn: 0, info: 0 };
          for (const m of r.messages) {
            row[classify(m.text)] += 1;
            if (!row.lastT || m.t > row.lastT) {
              row.lastT = m.t;
              row.last = m.text.slice(0, 80);
            }
          }
          out.push(row);
        } catch {
          /* 忽略无数据通道 */
        }
      }
      out.sort((a, b) => b.error - a.error || b.warn - a.warn);
      setRows(out);
      setScan(false);
    }, 30);
    return () => clearTimeout(timer);
  }, [ds, selectable, timeNs, dataEpoch]);

  const rejected = ds?.kind === "ext" ? (ds as unknown as ExtDataSource).rejectionStats?.() ?? [] : [];
  const totals = rows.reduce(
    (acc, r) => ({ error: acc.error + r.error, warn: acc.warn + r.warn, info: acc.info + r.info }),
    { error: 0, warn: 0, info: 0 },
  );

  return (
    <div style={{ padding: "var(--xv-space-8)", height: "100%", display: "flex", flexDirection: "column", background: "var(--xv-bg)" }}>
      <RosStatus ds={ds} channels={channels} timeNs={timeNs} onSeek={onSeek}/>
      <div style={{ display: "flex", flexWrap:"wrap", gap: "var(--xv-space-16)", alignItems: "center", marginBottom: "var(--xv-space-6)", fontSize: "var(--xv-font-size-xs)" }}>
        <span style={{ color: "var(--xv-danger)" }}>{t("settings.levelError")} {totals.error}</span>
        <span style={{ color: "var(--xv-warn)" }}>{t("settings.levelWarn")} {totals.warn}</span>
        <span style={{ color: "var(--xv-text-dim)" }}>{t("settings.levelInfo")} {totals.info}</span>
        <span style={{ color: "var(--xv-text-faint)" }}>{scan ? t("diag.scanning") : t("diag.channelsWithData", { count: rows.length })}</span>
      </div>
      <div style={{ flex: 1, overflowY: "auto", fontSize: "var(--xv-font-size-xs)", fontFamily: "var(--xv-font-mono)" }}>
        {rejected.map(({topic, reason, count}) => (
          <div key={JSON.stringify([topic,reason])} className="xv-warn">
            {t("ext.rejections", {topic, reason:t(reason), count})}
          </div>
        ))}
        {rows.map((r) => (
          <div
            key={r.channelId}
            style={{ display: "flex", gap: "var(--xv-space-8)", padding: "var(--xv-space-4) 0", borderBottom: "1px solid var(--xv-border-subtle)", alignItems: "center" }}
          >
            <span title={t("settings.levelError")} style={{ color: r.error > 0 ? "var(--xv-danger)" : "var(--xv-text-faint)" }}>{t("settings.levelError")} {r.error}</span>
            <span title={t("settings.levelWarn")} style={{ color: r.warn > 0 ? "var(--xv-warn)" : "var(--xv-text-faint)" }}>{t("settings.levelWarn")} {r.warn}</span>
            <span title={t("settings.levelInfo")} style={{ color: "var(--xv-text-dim)" }}>{t("settings.levelInfo")} {r.info}</span>
            <span style={{ color: "var(--xv-text-mid)", flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {r.topic.split("/").pop()}
            </span>
            <span style={{ color: "var(--xv-text-faint)", maxWidth: 240, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {r.last}
            </span>
          </div>
        ))}
        {rows.length === 0 && !scan && <div style={{ color: "var(--xv-text-faint)" }}>{t("diag.empty")}</div>}
      </div>
    </div>
  );
}
