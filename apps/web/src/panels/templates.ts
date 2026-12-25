/**
 * 声明式布局模板（X2.1/X2.2）：模板 = 「槽位 + 匹配器」。
 *
 * 每个槽位描述一种面板（类型 + 匹配器）；实例化时按槽位顺序消费通道——话题、schema、编码、
 * 转换期推荐面板都能作为匹配条件。没匹配上的槽位照样开面板（空着，等用户手绑），
 * `unfilled` 返回给布局列表提示。视频槽走轨道不占通道，每个匹配的轨道各开一格。
 *
 * 模板分两类包（X2.2）：workflow（按工作流：泊车复盘、感知调试、视频巡检、远程排障、极简）
 * 与 framework（按框架：ROS 1、ROS 2、PX4——匹配器写的是各框架的编码与 schema 惯例）。
 */
import { isRosSceneChannel } from "../ros/scene";
import type { ChannelLike, PanelInstance, PanelType, WorkspaceLayoutV2 } from "./registry";
import type { MosaicNode } from "../dock/types";
import type { StringKey } from "../i18n";

export type TemplatePack = "workflow" | "framework";

export interface SlotMatcher {
  /** 话题任一子串命中（不区分大小写） */
  topics?: string[];
  /** schema 名的正则（源字符串，不区分大小写） */
  schema?: string;
  /** 消息编码，任一命中（json / cdr / ros1 / protobuf …） */
  encodings?: string[];
  /** 转换期推荐的面板类型 */
  recommended?: string;
}

export interface TemplateSlot {
  /** 槽位名：i18n 键（tpl.slot.*）；没匹配上时布局列表按它提示 */
  id: string;
  panel: PanelType;
  /** 最多开几个面板（视频/图像栅格用）；缺省 1 */
  max?: number;
  /** 每个匹配的通道/轨道各开一个面板；缺省 false（多通道合进一个面板，如 3D 的多选） */
  onePerChannel?: boolean;
  match?: SlotMatcher;
}

export interface TemplateDef {
  id: string;
  pack: TemplatePack;
  nameKey: StringKey;
  descKey: StringKey;
  slots: TemplateSlot[];
}

const matchesChannel = (ch: Ch, m?: SlotMatcher): boolean => {
  if (!m) return true;
  if (m.topics && !m.topics.some((s) => ch.topic.toLowerCase().includes(s.toLowerCase()))) return false;
  if (m.schema && !new RegExp(m.schema, "i").test(ch.schemaName ?? "")) return false;
  if (m.encodings && !m.encodings.includes(ch.encoding)) return false;
  if (m.recommended && ch.recommendedPanel !== m.recommended) return false;
  return true;
};
type Ch = ChannelLike;

export interface InstantiatedTemplate {
  layout: WorkspaceLayoutV2;
  /** 没匹配到通道/轨道的槽位名（i18n 键），布局列表据此提示 */
  unfilled: StringKey[];
}

/** 把一份模板定义实例化成布局（X2.1）。通道按槽位顺序消费；视频槽走轨道。 */
export function instantiateTemplate(
  def: TemplateDef,
  channels: Ch[],
  videoTrackIds: number[],
  outer: Pick<WorkspaceLayoutV2, "outerWindows" | "outerTree">,
): InstantiatedTemplate {
  const taken = new Set<number>();
  const takenTracks = new Set<number>();
  const usedIds = new Set<string>();
  const windows: Record<string, PanelInstance> = {};
  const videos: string[] = [];
  const others: string[] = [];
  const unfilled: StringKey[] = [];
  let sceneId: string | null = null;

  const nextId = (type: PanelType): string => {
    let n = 1;
    while (usedIds.has(`${type}-${n}`)) n++;
    usedIds.add(`${type}-${n}`);
    return `${type}-${n}`;
  };

  for (const slot of def.slots) {
    const panels: PanelInstance[] = [];
    let filled: boolean;
    if (slot.panel === "video") {
      const max = slot.max ?? 4;
      const tracks = videoTrackIds.filter((tid) => !takenTracks.has(tid)).slice(0, max);
      tracks.forEach((tid) => takenTracks.add(tid));
      tracks.forEach(tid => panels.push({ id: `video-${tid}`, type: "video", bindId: tid }));
      filled = tracks.length > 0;
    } else {
      const hit = channels.filter(c => {
        if (taken.has(c.id) || !matchesChannel(c, slot.match)) return false;
        if (slot.panel !== "scene3d" || def.pack !== "framework") return true;
        // Do not consume e.g. JointState, Image and Imu merely because they are sensor_msgs.
        return isRosSceneChannel(c) || /(?:^|[./])(?:PointCloud2?|SceneUpdate)$/i.test(c.schemaName ?? "");
      });
      hit.forEach((c) => taken.add(c.id));
      if (hit.length === 0) {
        panels.push({ id: nextId(slot.panel), type: slot.panel, bindId: null });
        filled = false;
      } else if (slot.onePerChannel) {
        const max = slot.max ?? 4;
        for (const c of hit.slice(0, max)) {
          panels.push({ id: nextId(slot.panel), type: slot.panel, bindId: c.id });
        }
        filled = true;
      } else if (slot.panel === "scene3d") {
        panels.push({
          id: nextId(slot.panel),
          type: slot.panel,
          bindId: hit[0]!.id,
          settings: { sceneChannels: hit.map((c) => c.id) },
        });
        filled = true;
      } else {
        const first = hit[0]!;
        panels.push({ id: nextId(slot.panel), type: slot.panel, bindId: first.id });
        filled = true;
      }
    }
    for (const p of panels) windows[p.id] = p;
    if (slot.panel === "video") videos.push(...panels.map((p) => p.id));
    else if (slot.panel === "scene3d" && !sceneId) {
      sceneId = panels[0]?.id ?? null;
      others.push(...panels.map((p) => p.id));
    } else others.push(...panels.map((p) => p.id));
    if (!filled) unfilled.push((`tpl.slot.${slot.id}`) as StringKey);
  }

  const tree = arrange(videos, sceneId, others);
  return { layout: { version: 2, ...outer, inner: { windows, tree, version: 1 } }, unfilled };
}

/** 视频栅格：1 个一行；2 个左右分；3–4 个两行两列 */
function videoGrid(ids: string[]): MosaicNode<string> | null {
  if (ids.length === 0) return null;
  if (ids.length === 1) return ids[0]!;
  if (ids.length === 2) return { type: "split", direction: "row", children: ids as MosaicNode<string>[], splitPercentages: [50, 50] };
  const top = ids.slice(0, 2);
  const bottom = ids.slice(2, 4);
  const rows = [top, bottom].map((row): MosaicNode<string> => ({ type: "split", direction: "row", children: row as MosaicNode<string>[], splitPercentages: row.map(() => 100 / row.length) }));
  return {
    type: "split",
    direction: "column",
    children: rows,
    splitPercentages: bottom.length === top.length ? [50, 50] : [60, 40],
  };
}

/** 其余面板的排布：第一个在上（Plot 通常如此），其余两两一行排在下面；只有一个就它自己 */
function stackRest(ids: string[]): MosaicNode<string> | null {
  if (ids.length === 0) return null;
  if (ids.length === 1) return ids[0]!;
  const [first, ...rest] = ids;
  if (rest.length === 1) {
    return { type: "split", direction: "column", children: [first!, rest[0]!], splitPercentages: [55, 45] };
  }
  const rows: MosaicNode<string>[] = [];
  for (let i = 0; i < rest.length; i += 2) {
    const pair = rest.slice(i, i + 2) as MosaicNode<string>[];
    rows.push({ type: "split", direction: "row", children: pair, splitPercentages: pair.map(() => 100 / pair.length) });
  }
  const lower: MosaicNode<string> = rows.length === 1 ? rows[0]! : { type: "split", direction: "column", children: rows, splitPercentages: rows.map(() => 100 / rows.length) };
  return { type: "split", direction: "column", children: [first!, lower], splitPercentages: [55, 45] };
}

function arrange(videos: string[], sceneId: string | null, others: string[]): MosaicNode<string> {
  const rest = others.filter((id) => id !== sceneId);
  const lower = stackRest(rest);
  let main: MosaicNode<string> = lower ?? sceneId ?? "placeholder";
  if (sceneId && lower) {
    main = { type: "split", direction: "row", children: [sceneId, lower], splitPercentages: [40, 60] };
  } else if (sceneId) {
    main = sceneId;
  }
  const grid = videoGrid(videos);
  if (grid) {
    return { type: "split", direction: "column", children: [grid, main], splitPercentages: [45, 55] };
  }
  return main;
}

// ---- 内置模板（X2.2：工作流包 + 框架包）----

export const TEMPLATE_PACKS: { id: TemplatePack; labelKey: StringKey }[] = [
  { id: "workflow", labelKey: "tpl.pack.workflow" },
  { id: "framework", labelKey: "tpl.pack.framework" },
];

export const TEMPLATE_DEFS: TemplateDef[] = [
  {
    id: "parking",
    pack: "workflow",
    nameKey: "tpl.parking.name",
    descKey: "tpl.parking.desc",
    slots: [
      { id: "video", panel: "video", max: 4 },
      { id: "scene", panel: "scene3d", match: { recommended: "scene3d" } },
      { id: "plot", panel: "plot", match: { recommended: "plot" } },
      { id: "raw", panel: "raw", match: { recommended: "raw" } },
      { id: "log", panel: "log", match: { recommended: "log" } },
      { id: "image", panel: "image", match: { recommended: "image" } },
      { id: "table", panel: "table", match: { recommended: "table" } },
    ],
  },
  {
    id: "perception",
    pack: "workflow",
    nameKey: "tpl.perception.name",
    descKey: "tpl.perception.desc",
    slots: [
      { id: "scene", panel: "scene3d", match: { recommended: "scene3d" } },
      { id: "plot", panel: "plot", match: { recommended: "plot" } },
      { id: "states", panel: "states", match: { recommended: "states" } },
      { id: "diagnostics", panel: "diagnostics", match: { recommended: "diagnostics" } },
    ],
  },
  {
    id: "video",
    pack: "workflow",
    nameKey: "tpl.video.name",
    descKey: "tpl.video.desc",
    slots: [
      { id: "video", panel: "video", max: 4 },
      { id: "image", panel: "image", match: { recommended: "image" } },
      { id: "plot", panel: "plot", match: { recommended: "plot" } },
    ],
  },
  {
    id: "remote",
    pack: "workflow",
    nameKey: "tpl.remote.name",
    descKey: "tpl.remote.desc",
    slots: [
      { id: "plot", panel: "plot", match: { recommended: "plot" } },
      { id: "log", panel: "log", match: { recommended: "log" } },
      { id: "table", panel: "table", match: { recommended: "table" } },
      { id: "raw", panel: "raw", match: { recommended: "raw" } },
    ],
  },
  {
    id: "minimal",
    pack: "workflow",
    nameKey: "tpl.minimal.name",
    descKey: "tpl.minimal.desc",
    slots: [
      { id: "scene", panel: "scene3d", match: { recommended: "scene3d" } },
      { id: "plot", panel: "plot", match: { recommended: "plot" } },
    ],
  },
  {
    id: "ros1",
    pack: "framework",
    nameKey: "tpl.ros1.name",
    descKey: "tpl.ros1.desc",
    slots: [
      { id: "scene", panel: "scene3d", match: { schema: "(nav_msgs|sensor_msgs|visualization_msgs|geometry_msgs|foxglove)" } },
      { id: "plot", panel: "plot", match: { recommended: "plot" } },
      { id: "raw", panel: "raw", match: { recommended: "raw" } },
      { id: "log", panel: "log", match: { recommended: "log" } },
    ],
  },
  {
    id: "ros2",
    pack: "framework",
    nameKey: "tpl.ros2.name",
    descKey: "tpl.ros2.desc",
    slots: [
      { id: "scene", panel: "scene3d", match: { schema: "(nav_msgs|sensor_msgs|visualization_msgs|geometry_msgs|foxglove)", encodings: ["cdr"] } },
      { id: "plot", panel: "plot", match: { recommended: "plot" } },
      { id: "raw", panel: "raw", match: { recommended: "raw" } },
      { id: "log", panel: "log", match: { recommended: "log" } },
    ],
  },
  {
    id: "px4",
    pack: "framework",
    nameKey: "tpl.px4.name",
    descKey: "tpl.px4.desc",
    slots: [
      { id: "plot", panel: "plot", match: { topics: ["fmu", "px4", "uorb"], recommended: "plot" } },
      { id: "table", panel: "table", match: { topics: ["fmu", "px4", "uorb"] } },
      { id: "raw", panel: "raw", match: { topics: ["fmu", "px4", "uorb"] } },
    ],
  },
];
