import { PanelStatus } from "./panels/PanelStatus";
import { TopicSelect } from "./ui/TopicSelect";
import { usePanelPackEpoch, usePanelBinding } from "./panels/controls";
/**
 * Log 面板：通道消息日志流（回扫当前块+前一块），级别（wasm 认出 JSON / ROS Log / foxglove.Log 的
 * 级别字段；认不出就按正文的 error / warn 关键字猜）+ 关键字过滤。数据经 wasm log_messages（Rust 解压解码）。
 */
import { useEffect, useMemo, useState } from "react";
import {useReviewEvents} from "./EventTrack";
import { getLocale, t } from "./i18n";
import type { DataSource } from "./datasource";

export interface LogPanelProps {
  /** 面板设置（B2）：levels = 显示的级别（空 = 全部）、keyword = 过滤关键字；随布局持久化 */
  settings?: Record<string, unknown>;
  onSettingChange?: (key: string, value: unknown) => void;
  ds: DataSource | null;
  channels: { id: number; topic: string; encoding: string; kind?: string }[];
  channelId: number | null;
  timeNs: number;
  onSeek?:(ns:number)=>void;
}

interface LogMsg {
  t: number;
  size: number;
  text: string;
  /** wasm 按消息形状认出来的级别（debug/info/warn/error/fatal）；没有就按正文猜 */
  level?: string;
}

type Level = "error" | "warn" | "info";
const levelLabels = {error:"settings.levelError", warn:"settings.levelWarn", info:"settings.levelInfo"} as const;

function detectLevel(text: string): Level {
  const lower = text.toLowerCase();
  if (lower.includes("error") || lower.includes("fail") || lower.includes("错误")) return "error"; // i18n-ignore：消息文本的关键字匹配（取值比较），不是显示文字
  if (lower.includes("warn") || lower.includes("警告")) return "warn"; // i18n-ignore：同上，关键字匹配
  return "info";
}

/** 一条消息的显示级别：先看 wasm 认出来的（fatal 归 error、debug 归 info），没有再按正文猜。 */
function levelOf(m: LogMsg): Level {
  if (m.level === "error" || m.level === "fatal") return "error";
  if (m.level === "warn") return "warn";
  if (m.level === "info" || m.level === "debug") return "info";
  return detectLevel(m.text);
}

const LEVEL_COLOR: Record<Level, string> = {
  error: "var(--xv-danger)",
  warn: "var(--xv-warn)",
  info: "var(--xv-text-dim)",
};

export function LogPanel({ onSeek,ds, channels, channelId: initialChannelId, timeNs, settings, onSettingChange }: LogPanelProps) {
  const dataEpoch = usePanelPackEpoch();
  const [channelId, setChannelId] = usePanelBinding(initialChannelId);
  const [messages, setMessages] = useState<LogMsg[]>([]);
  const [error, setError] = useState("");
  // 过滤条件：设置里有就跟着设置走（设置窗口与面板内控件写同一份）；没传设置时退回本地状态
  const [localKeyword, setLocalKeyword] = useState("");
  const [localLevels, setLocalLevels] = useState<Level[]>([]);
  const keyword = settings && typeof settings.keyword === "string" ? settings.keyword : localKeyword;
  const levels: Level[] =
    settings && Array.isArray(settings.levels) ? (settings.levels as Level[]) : localLevels;
  const setKeyword = (v: string) => {
    if (settings) onSettingChange?.("keyword", v);
    else setLocalKeyword(v);
  };
  const selected = (v: "all" | Level) => v === "all" ? !levels.length : levels.includes(v);
  const setLevelFilter = (v: "all" | Level) => {
    const next = v === "all" ? [] : selected(v) ? levels.filter(level => level !== v) : [...levels, v];
    if (onSettingChange) onSettingChange("levels", next);
    else setLocalLevels(next);
  };

  useEffect(() => {
    if (!ds || channelId === null) {
      setMessages([]);
      return;
    }
    try {
      const r = JSON.parse(ds.log_messages!(channelId, timeNs, 200)) as { messages: LogMsg[] };
      setMessages(r.messages);
      setError("");
    } catch (e) {
      setMessages([]);
      setError(String(e).replace("Error:", "").trim().slice(0, 120));
    }
  }, [dataEpoch, ds, channelId, timeNs]);

  const filtered = useMemo(() => {
    const kw = keyword.toLowerCase();
    return messages
      .map((m) => ({ ...m, level: levelOf(m) }))
      .filter((m) => (levels.length === 0 ? true : levels.includes(m.level)))
      .filter((m) => (kw ? m.text.toLowerCase().includes(kw) : true));
  }, [messages, keyword, levels]);

  const topic=channels.find(c=>c.id===channelId)?.topic??"";
  const lang = getLocale();
  useReviewEvents(useMemo(()=>filtered.filter(m=>m.level!=="info").map(m=>({
    at:m.t,from:m.t,kind:"log" as const,clock:"log",label:topic+" · "+t(levelLabels[m.level])+" · "+m.text,
  })),[filtered,topic,lang]));
  // U7 级别计数（不过滤级别，只按关键字算——芯片上显示的是"该级别共有多少条"）
  const levelCounts = useMemo(() => {
    const kw = keyword.toLowerCase();
    const c: Record<Level, number> = { error: 0, warn: 0, info: 0 };
    for (const m of messages) {
      const lv = levelOf(m);
      if (kw && !m.text.toLowerCase().includes(kw)) continue;
      c[lv]++;
    }
    return c;
  }, [messages, keyword]);

  return (
    <div style={{ padding: "var(--xv-space-8)", height: "100%", display: "flex", flexDirection: "column" }}>
      <div className="xv-panel-tools" style={{ display: "flex", gap: "var(--xv-space-6)", marginBottom: "var(--xv-space-6)", flexWrap: "wrap" }}>
        <TopicSelect
          className="xv-select"
          value={channelId ?? ""}
          onChange={(e) => setChannelId(e.target.value === "" ? null : Number(e.target.value))}
          style={{ maxWidth: 220 }}
        >
          <option value="">{t("log.pickChannel")}</option>
          {channels
            .filter((c) => c.kind !== "video" && c.kind !== "image")
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.topic}
              </option>
            ))}
        </TopicSelect>
        {/* U7 级别芯片：多选过滤 + 每级计数（计数按关键字过滤后统计） */}
        <div className="xv-seg" style={{ flexWrap: "wrap", height: "auto", padding: "2px" }} role="group" aria-label={t("panel.levelFilterTitle")} title={t("panel.levelFilterTitle")}>
          {(["all", "error", "warn", "info"] as const).map(v => (
            <button
              key={v}
              type="button"
              aria-pressed={selected(v)}
              className={`xv-seg__item${selected(v) ? " xv-seg__item--on" : ""}`}
              onClick={() => setLevelFilter(v)}
            >
              {v === "all" ? t("panel.allLevels") : t(levelLabels[v])}
              {v !== "all" && <span className="xv-log-count"> {levelCounts[v]}</span>}
            </button>
          ))}
        </div>
        <input
          className="xv-input"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          placeholder={t("panel.searchLogs")}
          style={{ width: 140 }}
        />
        <span style={{ fontSize: "var(--xv-font-size-xs)", color: "var(--xv-text-dim)" }}>{filtered.length} {t("panel.logsCount")}</span>
      </div>
      <PanelStatus message={error} />
      <div style={{ flex: 1, overflowY: "auto", fontFamily: "var(--xv-font-mono)", fontSize: "var(--xv-font-size-xs)" }}>
        {filtered.map((m, i) => (
          <div className="xv-log-row" key={`${m.t}-${i}`} style={{ display: "flex", gap: "var(--xv-space-8)", padding: "var(--xv-space-2) 0", borderBottom: "1px solid var(--xv-border-subtle)" }}>
            <button className="xv-log-jump" title={String(m.t)+" ns"} onClick={()=>onSeek?.(m.t)}>{new Date(m.t / 1e6).toLocaleTimeString()}</button>
            <span style={{ color: LEVEL_COLOR[m.level], flexShrink: 0, width: 40 }}>{t(levelLabels[m.level])}</span>
            <details className="xv-log-text"><summary>{m.text}</summary>{m.text}</details>
          </div>
        ))}
        {filtered.length === 0 && !error && <div style={{ color: "var(--xv-text-faint)", fontSize: "var(--xv-font-size-sm)" }}>{t("panel.noLogs")}</div>}
      </div>
    </div>
  );
}
