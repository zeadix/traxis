import { PanelStatus } from "./panels/PanelStatus";
import { TopicSelect } from "./ui/TopicSelect";
import { usePanelPackEpoch, usePanelBinding } from "./panels/controls";
/**
 * Table 面板：消息 JSON 树形展开（可折叠），对标 Foxglove Table。
 * 常用字段路径（转换期预计算）作为快捷列提示。
 */
import { t } from "./i18n";
import { useEffect, useState } from "react";
import { Icon } from "./ui/Icon";
import type { DataSource } from "./datasource";

export interface TablePanelProps {
  /** 面板设置（B2）：expandDepth = JSON 树默认展开的层级；随布局持久化 */
  settings?: Record<string, unknown>;
  onSettingChange?: (key: string, value: unknown) => void;
  ds: DataSource | null;
  channels: { id: number; topic: string; encoding?: string; kind?: string; paths?: string[] }[];
  channelId: number | null;
  timeNs: number;
}

function JsonNode({ label, value, depth, expandDepth = 2 }: { label: string; value: unknown; depth: number; expandDepth?: number }) {
  const [open, setOpen] = useState(depth < expandDepth);
  useEffect(() => setOpen(depth < expandDepth), [depth, expandDepth]);
  const isObj = value !== null && typeof value === "object";
  if (!isObj) {
    const text = typeof value === "string" ? `"${value}"` : String(value);
    return (
      <div style={{ paddingLeft: depth * 14, fontSize: "var(--xv-font-size-xs)", fontFamily: "var(--xv-font-mono)" }}>
        <span style={{ color: "var(--xv-text-dim)" }}>{label}: </span>
        <span style={{ color: typeof value === "number" ? "var(--xv-accent-strong)" : "var(--xv-text-mid)" }}>{text}</span>
      </div>
    );
  }
  const entries = Array.isArray(value) ? value.map((v, i) => [String(i), v] as const) : Object.entries(value as object);
  return (
    <div>
      <button type="button" aria-expanded={open} className="xv-tree-row" style={{ paddingLeft: depth * 14 }} onClick={() => setOpen(!open)}>
        <Icon name={open ? "chevron-down" : "chevron-right"} size={12} className="xv-tree-row__caret" />
        <span className="xv-tree-row__key">{label}</span>
        <span style={{ color: "var(--xv-text-faint)" }}> {Array.isArray(value) ? `[${entries.length}]` : `{${entries.length}}`}</span>
      </button>
      {open && entries.map(([k, v]) => <JsonNode key={k} label={k} value={v} depth={depth + 1} expandDepth={expandDepth} />)}
    </div>
  );
}

export function TablePanel({ ds, channels, channelId: initialChannelId, timeNs, settings }: TablePanelProps) {
  const dataEpoch = usePanelPackEpoch();
  const [channelId, setChannelId] = usePanelBinding(initialChannelId);
  const [parsed, setParsed] = useState<unknown>(null);
  const [error, setError] = useState("");
  const channel = channels.find((c) => c.id === channelId);
  const expandDepth = settings && Number.isFinite(Number(settings.expandDepth)) ? Number(settings.expandDepth) : 2;


  useEffect(() => {
    if (!ds || channelId === null) {
      setParsed(null);
      setError("");
      return;
    }
    try {
      const m = JSON.parse(ds.raw_message(channelId, timeNs));
      const data = Uint8Array.from(atob(m.base64), (c) => c.charCodeAt(0));
      setParsed(JSON.parse(new TextDecoder().decode(data)));
      setError("");
    } catch (e) {
      setParsed(null);
      setError(String(e).replace("Error:", "").trim().slice(0, 120));
    }
  }, [dataEpoch, ds, channelId, timeNs]);

  return (
    <div style={{ padding: "var(--xv-space-8)", height: "100%", display: "flex", flexDirection: "column" }}>
      <div className="xv-panel-tools">
      <TopicSelect
        aria-label={t("table.pickChannel")}
        className="xv-select"
        value={channelId ?? ""}
        onChange={(e) => setChannelId(e.target.value === "" ? null : Number(e.target.value))}
        title={channel?.topic}
      >
        <option value="">{t("table.pickChannel")}</option>
        {channels
          .filter((c) => (c.encoding === "json" || c.paths?.length) && c.kind !== "video" && c.kind !== "image")
          .map((c) => (
            <option key={c.id} value={c.id}>
              {c.topic}
            </option>
          ))}
      </TopicSelect>
      </div>
      {channel && channel.paths && channel.paths.length > 0 && (
        <div title={channel.paths.join(" · ")} style={{ fontSize: "var(--xv-font-size-2xs)", color: "var(--xv-text-faint)", marginBottom: "var(--xv-space-4)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {t("table.numericPaths", { paths: channel.paths.slice(0, 6).join(" · ") })}
          {channel.paths.length > 6 ? ` +${channel.paths.length - 6}` : ""}
        </div>
      )}
      <PanelStatus message={error} />
      <div style={{ flex: 1, overflowY: "auto" }}>
        {parsed !== null && <JsonNode label={t("table.message")} value={parsed} depth={0} expandDepth={expandDepth} />}
      </div>
    </div>
  );
}
