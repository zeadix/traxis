/**
 * Foxglove 布局导入（X2.4）：解析 Foxglove Studio 导出的布局 JSON，按面板类型映射到自家面板，
 * 话题按名字匹配通道（全名一致优先，其次是后缀一致）；映射不上的面板类型原样列出来给用户看。
 *
 * 认两种形状：`{ layout: { <名字>: { firstMap, secondMap, panels } } }`（Studio 导出，可能带多层包装）
 * 与直接的 `{ firstMap, secondMap, panels }`。mosaic 树的结构（split 方向与比例）原样保留。
 */
import type { ChannelLike, PanelInstance, PanelType, WorkspaceLayoutV2 } from "../panels/registry";
import type { MosaicNode } from "../dock/types";
import { defaultOuter, pickGpsChannel } from "../panels/registry";

/** Foxglove 面板类型 → 自家面板类型；表外的类型进 unmapped */
const PANEL_TYPE_MAP: Record<string, PanelType> = {
  "3D": "scene3d",
  "3D Panel": "scene3d",
  Plot: "plot",
  Image: "image",
  "Raw Messages": "raw",
  Log: "log",
  Table: "table",
  Gauge: "gauge",
  Indicator: "gauge",
  Diagnostics: "diagnostics",
  "State Transitions": "states",
  Markdown: "markdown",
  Audio: "audio",
  "Topic Graph": "topicGraph",
  Map: "map",
};

interface FoxPanel {
  type?: string;
  title?: string;
  state?: {
    topics?: Record<string, unknown> | unknown[];
    topic?: string;
    paths?: { value?: string }[];
    [k: string]: unknown;
  };
}

interface FoxMosaic {
  firstMap?: string | FoxMosaic;
  secondMap?: string | FoxMosaic;
  direction?: string;
  splitPercentage?: number;
  panels?: Record<string, FoxPanel>;
}

export interface FoxgloveImportResult {
  layout: WorkspaceLayoutV2;
  /** 映上的面板数 */
  mapped: number;
  /** 没映射上的面板（类型 + 标题），界面里列出来 */
  unmapped: { type: string; title: string }[];
}

/** 从面板状态里挖出它关心的话题名（3D 是 topics 字典；Plot 是路径列表；图像/原始是单个 topic） */
function topicsOf(panel: FoxPanel): string[] {
  const out = new Set<string>();
  const st = panel.state ?? {};
  const add = (v: unknown) => {
    if (typeof v === "string" && v.startsWith("/")) out.add(v.split("#")[0] ?? v);
  };
  if (Array.isArray(st.topics)) st.topics.forEach(add);
  else if (st.topics && typeof st.topics === "object") for (const k of Object.keys(st.topics)) add(k);
  if (typeof st.topic === "string") add(st.topic);
  for (const p of Array.isArray(st.paths) ? st.paths : []) add(p?.value?.split(".")[0] ?? "");
  return [...out];
}

/** 话题名 → 我们的通道 id：全名一致优先，其次后缀一致（Foxglove 常带 Latched / 前缀差异） */
function bindChannel(topics: string[], channels: { id: number; topic: string }[]): number | null {
  for (const topic of topics) {
    const exact = channels.find((c) => c.topic === topic);
    if (exact) return exact.id;
  }
  for (const topic of topics) {
    const suffix = channels.filter((c) => c.topic === topic || c.topic.endsWith(topic) || topic.endsWith(c.topic));
    if (suffix.length === 1) return suffix[0].id;
  }
  return null;
}

export function importFoxgloveLayout(raw: unknown, channels: ChannelLike[]): FoxgloveImportResult | null {
  try {
    let obj = raw as Record<string, unknown>;
    // 剥包装：{ layout: { 名字: mosaic } } → mosaic；取第一个（导入单个布局）
    while (obj && typeof obj === "object" && !("firstMap" in obj)) {
      const vals = Object.values(obj).filter((v) => v && typeof v === "object");
      const next = vals.find((v) => "firstMap" in (v as Record<string, unknown>)) ?? vals[0];
      if (!next) return null;
      obj = next as Record<string, unknown>;
    }
    const mosaic = obj as FoxMosaic;
    const panels = mosaic.panels ?? {};
    const windows: Record<string, PanelInstance> = {};
    const usedIds = new Set<string>();
    const unmapped: { type: string; title: string }[] = [];
    let mapped = 0;

    const nextId = (type: PanelType): string => {
      let n = 1;
      while (usedIds.has(`${type}-${n}`)) n++;
      usedIds.add(`${type}-${n}`);
      return `${type}-${n}`;
    };

    const toPanel = (foxId: string): string | null => {
      const panel = panels[foxId];
      if (!panel?.type) return null;
      let ours = PANEL_TYPE_MAP[panel.type];
      if (!ours) {
        unmapped.push({ type: panel.type, title: panel.title ?? panel.type });
        return null;
      }
      const topics = topicsOf(panel);
      let bindId = topics.length > 0 ? bindChannel(topics, channels) : null;
      // Keep local metric Path and scan layouts in the trajectory viewer.
      // Only import topic names, never a remote basemap or its permission.
      const fixes: ChannelLike[] = [];
      if (ours === "map") {
        for (const topic of topics) {
          const id = bindChannel([topic], channels);
          const channel = channels.find(c => c.id === id);
          if (channel && !fixes.includes(channel)) fixes.push(channel);
        }
        const gps = pickGpsChannel(fixes);
        if (gps) bindId = gps.id;
        else if (topics.some(topic => /\/(?:path|plan|scan|trajectory|costmap|occupancy_grid)$/i.test(topic)) ||
          fixes.some(c => /\/(?:Path|LaserScan|OccupancyGrid)$/.test(c.schemaName ?? ""))) ours = "trajectory";
      }
      // Foxglove 的面板 id 带 `!` 随机后缀：自己起干净的 id
      const id = nextId(ours);
      if (topics.length && bindId == null) unmapped.push({ type: panel.type, title: topics.join(", ") });
      else mapped += 1;
      const series = (panel.state?.paths ?? []).flatMap(({value}) => {
        if (!value) return [];
        const dot = value.indexOf(".");
        if (dot < 1) return [];
        const channelId = bindChannel([value.slice(0,dot)], channels);
        return channelId == null ? [] : [{channelId, path:value.slice(dot+1), filter:""}];
      });
      windows[id] = {
        id,
        type: ours,
        bindId,
        ...(panel.title && !/^\d+$/.test(panel.title) ? {title:panel.title, titleMode:"custom" as const} : {}),
        // 3D 的可见话题表照搬（按名字匹配上的那些）
        settings: ours==="map" && topics.length ? {
          mapPrimary:{topic:channels.find(c=>c.id===bindId)?.topic ?? topics[0]},
          mapExtra:fixes.filter(c=>c.id!==bindId && pickGpsChannel([c])).map(c=>({topic:c.topic,channel:c.id})),
        } : panel.type === "Indicator" ? {indicator:true} :
          ours === "plot" && series.length ? {series} : ours === "scene3d" && topics.length > 0 ? { importedTopics: topics } : undefined,
      };
      return id;
    };

    const toNode = (m: string | FoxMosaic | undefined): MosaicNode<string> | null => {
      if (m === undefined || m === null) return null;
      if (typeof m === "string") return toPanel(m);
      const first = toNode(m.firstMap);
      const second = toNode(m.secondMap);
      if (!first) return second;
      if (!second) return first;
      const pct = typeof m.splitPercentage === "number" && m.splitPercentage > 0 && m.splitPercentage < 100 ? m.splitPercentage : 50;
      return {
        type: "split",
        direction: m.direction === "column" ? "column" : "row",
        children: [first, second],
        splitPercentages: [pct, 100 - pct],
      };
    };

    const referenced = new Set<string>();
    const markReferenced = (m: string | FoxMosaic | undefined): void => {
      if (typeof m === "string") referenced.add(m);
      else if (m && typeof m === "object") {
        markReferenced(m.firstMap);
        markReferenced(m.secondMap);
      }
    };
    markReferenced(mosaic);
    // mosaic 树里没引用、类型又映射不上的面板（Foxglove 把 Tab 容器的孩子平铺在 panels 里）：列出来
    for (const [foxId, panel] of Object.entries(panels)) {
      if (!referenced.has(foxId) && panel.type && !PANEL_TYPE_MAP[panel.type]) {
        unmapped.push({ type: panel.type, title: panel.title ?? panel.type });
      }
    }
    const tree = toNode(mosaic);
    if (!tree || mapped === 0) return null;
    return { layout: { version: 2, ...defaultOuter(), inner: { windows, tree, version: 1 } }, mapped, unmapped };
  } catch {
    return null;
  }
}
