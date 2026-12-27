import { TopicSelect } from "./ui/TopicSelect";
import { usePanelBinding, usePanelText } from "./panels/controls";
/**
 * 查询面板（Node Playground 降级版）：用 xv-query 表达式在时间窗内过滤消息，
 * 结果表格化（时间/尺寸/预览），点击跳转。比 JS 沙箱安全且够用。
 */
import { t } from "./i18n";
import { useLayoutEffect, useRef, useState } from "react";
import type { DataSource } from "./datasource";
import { Button } from "./ui/Button";

export interface QueryPanelProps {
  ds: DataSource | null;
  channels: { id: number; topic: string; encoding: string; kind?: string }[];
  t0: number;
  t1: number;
  onSeek?: (t: number) => void;
}

import type { QueryPreview, Stats } from "./timeline/queryExport";

export function QueryPanel({ ds, channels, t0, t1, onSeek }: QueryPanelProps) {
  const [channelId, setChannelId] = usePanelBinding(null);
  const [expr, setExpr] = usePanelText("expr");
  const [rows, setRows] = useState<QueryPreview[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState("");
  const [running, setRunning] = useState(false);
  const job = useRef<AbortController | null>(null);
  const [progress,count] = useState(0);
  useLayoutEffect(() => {
    setRows([]);
    setStats(null);
    setError("");
    setRunning(false);
    return () => { job.current?.abort(); job.current=null; };
  }, [ds?.info, channelId, t0, t1, expr]);

  async function run(format?:"csv"|"jsonl") {
    if (job.current || !ds || channelId===null || (format && !stats)) return;
    const controller=new AbortController();
    job.current=controller;
    setRunning(true);
    setError("");
    count(0);
    if (!format) { setStats(null); setRows([]); }
    try {
      const {queryResult}=await import("./timeline/queryExport");
      controller.signal.throwIfAborted();
      const result=await queryResult({ds,channels,id:channelId,t0,t1,expr,signal:controller.signal,
        progress:n=>{if (!controller.signal.aborted) count(n);},
        save:format && stats ? {format,expected:stats} : undefined});
      if (!format && !controller.signal.aborted) {
        setStats(result.stats);
        setRows(result.rows);
      }
    } catch (e) {
      if (!controller.signal.aborted && (e as Error).name!=="AbortError")
        setError(String(e).replace("Error:", "").trim().slice(0,200));
    } finally {
      if (job.current===controller) {
        job.current=null;
        setRunning(false);
      }
    }
  }

  return (
    <div style={{ padding: "var(--xv-space-8)", height: "100%", display: "flex", flexDirection: "column", background: "var(--xv-bg)" }}>
      <div className="xv-panel-tools" style={{ display: "flex", gap: "var(--xv-space-6)", marginBottom: "var(--xv-space-6)", flexWrap: "wrap" }}>
        <TopicSelect
          value={channelId ?? ""}
          onChange={(e) => setChannelId(e.target.value === "" ? null : Number(e.target.value))}
          className="xv-select" style={{ maxWidth: 240 }}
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
        <input
          value={expr}
          onChange={(e) => setExpr(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && run()}
          placeholder={t("query.exprPlaceholder")}
          className="xv-input" style={{ flex: "1 1 180px", minWidth: 0 }}
        />
        <Button size="sm" onClick={()=>running ? job.current?.abort() : void run()} disabled={channelId === null}>
          {running ? t("lab.stop")+" · "+progress : t("query.run")}
        </Button>
        <Button size="sm" icon="download" onClick={()=>void run("csv")} disabled={running || rows.length === 0} title={t("query.exportCsvTitle")}>
          CSV
        </Button>
        <Button size="sm" onClick={()=>void run("jsonl")} disabled={running || rows.length === 0} title={t("query.exportJsonlTitle")}>
          JSONL
        </Button>
      </div>
      {stats && (
        <div style={{ fontSize: "var(--xv-font-size-xs)", color: "var(--xv-text-dim)", marginBottom: "var(--xv-space-4)", fontFamily: "var(--xv-font-mono)" }}>
          {t("query.hits", { matched: stats.matched.toLocaleString(), total: stats.total.toLocaleString() })}
          {stats.matched > rows.length ? t("query.showingFirst", { count: rows.length }) : ""}
        </div>
      )}
      {error && <div role="alert" style={{ color: "var(--xv-danger)", fontSize: "var(--xv-font-size-xs)", marginBottom: "var(--xv-space-4)" }}>{error}</div>}
      <div style={{ flex: 1, overflowY: "auto", fontSize: "var(--xv-font-size-xs)", fontFamily: "var(--xv-font-mono)" }}>
        {rows.map((r, i) => (
          <div
            key={i}
            onClick={() => onSeek?.(r.t)}
            style={{ display: "flex", gap: "var(--xv-space-8)", padding: "var(--xv-space-2) 0", borderBottom: "1px solid var(--xv-border-subtle)", cursor: "pointer" }}
            title={t("query.rowSeekTitle")}
          >
            <span style={{ color: "var(--xv-accent)", width: 64, flexShrink: 0 }}>{((r.t - t0) / 1e9).toFixed(2)}s</span>
            <span style={{ color: "var(--xv-text-faint)", width: 64, flexShrink: 0, textAlign: "right" }}>{r.size}B</span>
            <span style={{ color: "var(--xv-text-mid)", flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {r.preview ?? t("query.previewBytes", {size:r.size})}
            </span>
          </div>
        ))}
        {rows.length === 0 && !error && (
          <div style={{ color: "var(--xv-text-faint)" }}>{t("query.emptyHint")}</div>
        )}
      </div>
    </div>
  );
}
