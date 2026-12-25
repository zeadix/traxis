import { TopicSelect } from "./ui/TopicSelect";
import { usePanelBinding, usePanelText } from "./panels/controls";
/**
 * 查询面板（Node Playground 降级版）：用 xv-query 表达式在时间窗内过滤消息，
 * 结果表格化（时间/尺寸/预览），点击跳转。比 JS 沙箱安全且够用。
 */
import { t } from "./i18n";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { DataSource } from "./datasource";
import { Button } from "./ui/Button";

export interface QueryPanelProps {
  ds: DataSource | null;
  channels: { id: number; topic: string; encoding: string; kind?: string }[];
  t0: number;
  t1: number;
  onSeek?: (t: number) => void;
}

interface Row {
  t: number;
  size: number;
  preview: string | null;
  /** 完整解码内容（文本或 JSON 字符串）——导出用 */
  content: string;
}

/** J8：下载文本文件（Blob + 隐式锚点）。 */
function downloadText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** CSV 单元格转义：含逗号/引号/换行时加引号，引号翻倍。 */
function csvCell(v: string): string {
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function QueryPanel({ ds, channels, t0, t1, onSeek }: QueryPanelProps) {
  const [channelId, setChannelId] = usePanelBinding(null);
  const [expr, setExpr] = usePanelText("expr");
  const [rows, setRows] = useState<Row[]>([]);
  const [stats, setStats] = useState<{ total: number; matched: number } | null>(null);
  const [error, setError] = useState("");
  const [running, setRunning] = useState(false);
  /** 最近一次查询的序号：上一次还没取完数据又执行了新的，旧的那次回来后不覆盖结果 */
  const runSeq = useRef(0);
  // Invalidate the result and outstanding read before an edited form can export it.
  useLayoutEffect(() => {
    setRows([]);
    setStats(null);
    setError("");
    setRunning(false);
    return () => { ++runSeq.current; };
  }, [ds, channelId, t0, t1, expr]);

  const run = useCallback(async () => {
    if (!ds || channelId === null) return;
    const seq = ++runSeq.current;
    setRunning(true);
    setError("");
    try {
      // 按块取数的数据源先把窗口里的块取回再查；别的数据源直接查
      const raw = ds.queryReady
        ? await ds.queryReady("query_messages", [channelId, t0, t1, expr, 500])
        : ds.query_messages!(channelId, t0, t1, expr, 500);
      if (seq !== runSeq.current) return;
      const r = JSON.parse(raw as string) as {
        total: number;
        matched: number;
        messages: { t: number; size: number; base64: string }[];
      };
      const parsed = r.messages.map((m) => {
        let preview: string | null;
        let content = "";
        try {
          const bytes = Uint8Array.from(atob(m.base64), (c) => c.charCodeAt(0));
          const text = new TextDecoder().decode(bytes);
          content = text;
          preview = text.length > 160 ? `${text.slice(0, 160)}…` : text;
        } catch {
          // Use the current UI language for the byte count when rendering.
          preview = null;
        }
        return { t: m.t, size: m.size, preview, content };
      });
      setRows(parsed);
      setStats({ total: r.total, matched: r.matched });
    } catch (e) {
      if (seq !== runSeq.current) return;
      setRows([]);
      setStats(null);
      setError(String(e).replace("Error:", "").trim().slice(0, 200));
    } finally {
      if (seq === runSeq.current) setRunning(false);
    }
  }, [ds, channelId, t0, t1, expr]);

  /** J8：导出当前结果为 CSV（头部注释记录复算所需的全部信息）。 */
  const exportCsv = useCallback(() => {
    if (rows.length === 0) return;
    const topic = channels.find((c) => c.id === channelId)?.topic ?? "";
    const lines = [
      t("query.csvHeader"),
      t("query.csvChannel", { topic }),
      t("query.csvExpr", { expr: expr || t("query.all") }),
      t("query.csvTimeWindow", { t0s: (t0 / 1e9).toFixed(3), t1s: (t1 / 1e9).toFixed(3), ns0: t0, ns1: t1 }),
      t("query.csvTimeNote"),
      "t,tRel_s,size,content",
      ...rows.map((r) => `${r.t},${((r.t - t0) / 1e9).toFixed(6)},${r.size},${csvCell(r.content)}`),
    ];
    downloadText(`xv-query-${topic.split("/").pop() ?? "export"}.csv`, lines.join("\n"));
  }, [rows, channels, channelId, t0, t1, expr]);

  /** J8：导出为 JSONL（首行元数据，行内容 JSON 解析失败时为字符串）——可复算且机器可读。 */
  const exportJsonl = useCallback(() => {
    if (rows.length === 0) return;
    const topic = channels.find((c) => c.id === channelId)?.topic ?? "";
    const meta = JSON.stringify({ type: "xv-query-export", channel: topic, query: expr, t0, t1, count: rows.length });
    const lines = rows.map((r) => {
      // 内容本身是 JSON 时保留结构（可复算）；否则存字符串
      let data: unknown = r.content;
      try {
        data = JSON.parse(r.content);
      } catch {
        /* 保持字符串 */
      }
      return JSON.stringify({ t: r.t, tRel: (r.t - t0) / 1e9, size: r.size, data });
    });
    downloadText(`xv-query-${topic.split("/").pop() ?? "export"}.jsonl`, [meta, ...lines].join("\n"));
  }, [rows, channels, channelId, t0, t1, expr]);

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
        <Button size="sm" onClick={run} disabled={running || channelId === null}>
          {running ? t("query.running") : t("query.run")}
        </Button>
        <Button size="sm" icon="download" onClick={exportCsv} disabled={rows.length === 0} title={t("query.exportCsvTitle")}>
          CSV
        </Button>
        <Button size="sm" onClick={exportJsonl} disabled={rows.length === 0} title={t("query.exportJsonlTitle")}>
          JSONL
        </Button>
      </div>
      {stats && (
        <div style={{ fontSize: "var(--xv-font-size-xs)", color: "var(--xv-text-dim)", marginBottom: "var(--xv-space-4)", fontFamily: "var(--xv-font-mono)" }}>
          {t("query.hits", { matched: stats.matched.toLocaleString(), total: stats.total.toLocaleString() })}
          {stats.matched > rows.length ? t("query.showingFirst", { count: rows.length }) : ""}
        </div>
      )}
      {error && <div style={{ color: "var(--xv-danger)", fontSize: "var(--xv-font-size-xs)", marginBottom: "var(--xv-space-4)" }}>{error}</div>}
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
