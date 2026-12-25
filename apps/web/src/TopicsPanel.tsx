import { topicSearch } from "./ui/topicSearch";
/**
 * Topics 侧栏（B4）：包里的全部通道，按话题搜、看频率；拖到工作区空白处建推荐面板，
 * 拖到已有面板上换绑定。每行还有「+」按钮——不拖也能建面板。
 */
import { useMemo, useState } from "react";
import { Button } from "./ui/Button";
import { Icon } from "./ui/Icon";
import { channelHz, recommendedPanel, PANEL_LABEL, type ChannelLike, type PanelType } from "./panels/registry";
import { t, type StringKey } from "./i18n";

export interface TopicsPanelProps {
  channels: ChannelLike[];
  /** 包时长（纳秒）：频率 = count / 时长 */
  durationNs: number;
  /** 「+」按钮：按推荐类型新建面板并绑定该话题 */
  onOpenChannel?: (channelId: number) => void;
}

/** 面板类型的行徽标文案（推荐面板/兜底类型的行徽标），渲染时过 t() */
const TYPE_BADGE: Partial<Record<string, StringKey>> = {
  map: "panel.map",
  scene3d: "topics.badge3d",
  image: "panel.image",
  plot: "panel.plot",
  raw: "panel.raw",
  log: "panel.log",
  diagnostics: "topics.badgeDiagnostics",
  table: "panel.table",
  video: "panel.video",
};

/** 话题的短名：最后一个非空的段；全空（如 "/") 时用原话题 */
function shortTopic(topic: string): string {
  const parts = topic.split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : topic;
}

export function TopicsPanel({ channels, durationNs, onOpenChannel }: TopicsPanelProps) {
  const [query, setQuery] = useState("");
  const list = useMemo(() => {
    const q = topicSearch(query);
    const rows = channels.map((c) => ({
      c,
      short: shortTopic(c.topic),
      hz: channelHz(c, durationNs),
      type: recommendedPanel(c),
    }));
    if (!q.query) return rows.sort((a,b)=>a.c.topic.localeCompare(b.c.topic));
    return rows.map(row => ({row, rank:q.score(row.c.topic)}))
      .filter(({row,rank})=>Number.isFinite(rank) || row.c.schemaName?.toLowerCase().includes(q.query))
      .sort((a,b)=>a.rank-b.rank || a.row.c.topic.localeCompare(b.row.c.topic))
      .map(({row})=>row);
  }, [channels, durationNs, query]);

  const groups = useMemo(() => {
    const map = new Map<string, typeof list>();
    for (const item of list) {
      const prefix = item.c.topic.split("/").filter(Boolean)[0] ?? "/";
      if (!map.has(prefix)) map.set(prefix,[]);
      map.get(prefix)!.push(item);
    }
    return [...map];
  },[list]);
  const [collapsed, fold] = useState<Set<string>>(new Set());
  const dragData = (c: ChannelLike) => JSON.stringify({ channelId: c.id });

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", overflow: "hidden" }}>
      <div style={{ padding: "var(--xv-space-8) var(--xv-space-12)", borderBottom: "1px solid var(--xv-border-subtle)" }}>
        <input
          className="xv-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("topics.search")}
          aria-label={t("topics.searchAria")}
          style={{ width: "100%", boxSizing: "border-box" }}
        />
        <div style={{ fontSize: "var(--xv-font-size-2xs)", color: "var(--xv-text-faint)", marginTop: "var(--xv-space-4)" }}>
          {list.length} {t("topics.count")}
        </div>
      </div>
      <div style={{ flex: 1, overflowY: "auto", minHeight: 0 }}>
        {groups.map(([prefix,items])=>{
          const open = !!query.trim() || !collapsed.has(prefix);
          return <section className="xv-topic-group" key={prefix}>
            <button type="button" aria-expanded={open} disabled={!!query} onClick={()=>{
              const next=new Set(collapsed);
              if (open) next.add(prefix); else next.delete(prefix);
              fold(next);
            }}><Icon name={open?"chevron-down":"chevron-right"} size={13}/><span>{prefix}</span><small>{items.length}</small></button>
          {open && items.map(({ c, short, hz, type }) => (
          <div
            key={c.id}
            data-xv-topic-row={c.id} data-topic={c.topic}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData("text/x-xv-channel", dragData(c));
              e.dataTransfer.effectAllowed = "copy";
            }}
            title={`${c.topic}${c.schemaName ? `\n${c.schemaName}` : ""}`}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "var(--xv-space-6)",
              padding: "var(--xv-space-4) var(--xv-space-12)",
              borderBottom: "1px solid var(--xv-border-subtle)",
              cursor: "grab",
            }}
          >
            <Icon name="target" size={12} className="xv-topic-row__dot" />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: "var(--xv-font-size-sm)", color: "var(--xv-text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {short}
              </div>
              <div style={{ fontFamily: "var(--xv-font-mono)", fontSize: "var(--xv-font-size-2xs)", color: "var(--xv-text-faint)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {c.topic}
              </div>
            </div>
            {hz && <span className="xv-topic-hz" style={{ fontFamily: "var(--xv-font-mono)", fontSize: "var(--xv-font-size-2xs)", color: "var(--xv-text-dim)" }}>{hz}</span>}
            <span
              style={{
                fontSize: "var(--xv-font-size-2xs)",
                color: "var(--xv-text-dim)",
                border: "1px solid var(--xv-border)",
                borderRadius: "var(--xv-radius-sm)",
                padding: "0 var(--xv-space-4)",
              }}
            >
              {t(TYPE_BADGE[type] ?? PANEL_LABEL[type]) ?? type}
            </span>
            <Button
              variant="ghost"
              size="sm"
              icon="plus"
              aria-label={`${t("topics.addPanel")} ${short}`}
              title={t("topics.addPanelTitleType", { label: t(PANEL_LABEL[type as PanelType] ?? type) })}
              onClick={() => onOpenChannel?.(c.id)}
            />
          </div>
        ))}</section>})}
        {list.length === 0 && (
          <div style={{ padding: "var(--xv-space-16)", fontSize: "var(--xv-font-size-sm)", color: "var(--xv-text-faint)" }}>
            {t("topics.none")}
          </div>
        )}
      </div>
    </div>
  );
}
