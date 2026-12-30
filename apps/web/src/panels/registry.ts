import {standardPosition} from "../scene/spatial.ts";
import { isJointFeedback, isRobotPanel, isRobotSource, robotChannels, type RobotType } from "../robot/robotSignals";
import { gpsCandidates, gpsFields } from "../map/gps";
/**
 * 面板注册表：面板类型 / 实例描述 / 默认布局种子 / 持久化。
 *
 * 布局 schema（与布局库解耦，存 localStorage / 未来随包分发）：
 *   { version: 1, windows: { [id]: PanelInstance }, tree: MosaicNode<string> }
 * react-mosaic 的树只是运行时视图，加载时由 id 映射回面板实例。
 */
import { useMemo, useState } from "react";
import type { MosaicNode } from "../dock/types";
import { STRINGS, t, type StringKey } from "../i18n";
import {nextNamedLayout,type NamedLayoutState} from "../layout/revisions";
import { isRosImageChannel, isRosPoseStamped, isRosSceneChannel, isRosTfChannel } from "../ros/scene";
import {shareable} from "../catalog";
import { readSidecar } from "../sparsePack";
import { instantiateTemplate, TEMPLATE_DEFS, TEMPLATE_PACKS, type InstantiatedTemplate, type TemplateDef, type TemplatePack } from "./templates";
export { TEMPLATE_DEFS, TEMPLATE_PACKS };
export type { TemplatePack };

import { demoIds, instrumentLabels, type Instrument } from "../telemetry/projects";
import { deviceProfile, isPro, isProId, proLabels, type ProType } from "../pro/catalog";

export type PanelType =
  | ProType
  | Instrument
  | RobotType
  | "video"
  | "raw"
  | "plot"
  | "scene3d"
  | "image"
  | "log"
  | "table"
  | "gauge"
  | "diagnostics"
  | "states"
  | "audio"
  | "wall"
  | "health"
  | "signals"
  | "inspect"
  | "library"
  | "version"
  | "topicGraph"
  | "map"
  | "trajectory"
  /** 沙箱扩展面板：具体类型在 settings.extType（第三方 registerPanel 注册） */
  | "extension"
  | "query"
  | "markdown";

/** 面板实例（窗口 id → 描述）。bindId：video=轨 id，其余=通道 id；null=面板内自选。 */
export interface PanelInstance {
  id: string;
  type: PanelType;
  bindId: number | null;
  /** Only explicit titles are saved. Generated titles follow the UI language. */
  title?: string;
  titleMode?: "custom" | "topic";
  /** 面板设置（schema 驱动，随布局持久化） */
  settings?: Record<string, unknown>;
}

// ---------- 面板设置 schema（磁贴 ⚙ / 点面板 → 右侧设置窗口） ----------

interface SettingBase {
  key: string;
  label: StringKey;
  /** 设置项分组（i18n key） */
  group: StringKey;
}

/**
 * 设置字段。值都存进 `instance.settings[key]`，随布局持久化；
 * 面板组件从 Workspace 拿到同一份 settings，双向都改。
 */
export type SettingField =
  | (SettingBase & { type: "toggle" })
  | (SettingBase & { type: "select"; options: { value: string; label: StringKey }[] })
  /** 多选；值为 value 数组，空数组表示「不限」 */
  | (SettingBase & { type: "multiselect"; options: { value: string; label: StringKey }[] })
  | (SettingBase & { type: "number"; min?: number; max?: number; step?: number; unit?: StringKey })
  | (SettingBase & { type: "text"; placeholder?: StringKey })
  /** 十六进制颜色；空字符串 = 用默认（画布标注色） */
  | (SettingBase & { type: "color" })
  /** 曲线列表（Plot）：[{ channelId, path, filter }] */
  | (SettingBase & { type: "series" });

/** 3D 可见性设置的规范键（parse/渲染共用） */
export interface Visibility3D {
  cubes: boolean;
  spheres: boolean;
  cylinders: boolean;
  arrows: boolean;
  lines: boolean;
  triangles: boolean;
  texts: boolean;
  poses: boolean;
  grid: boolean;
  /** 车模（C4）：固定系原点的车体外框线稿 */
  car: boolean;
}

export const VISIBILITY_3D_DEFAULT: Visibility3D = {
  cubes: true, spheres: true, cylinders: true, arrows: true,
  lines: true, triangles: true, texts: true, poses: true, grid: true, car: true,
};

export const PANEL_SETTINGS_SCHEMA: Partial<Record<PanelType, SettingField[]>> = {
  query: [
    { key: "expr", type: "text", label: "query.exprPlaceholder", group: "settings.groupFilter" },
  ],
  gauge: [
    { key: "pa", type: "text", label: "lab.field", group: "settings.groupFilter" },
    { key: "mode", type: "select", label: "lab.view", group: "settings.groupContent", options: [{ value: "gauge", label: "panel.gauge" }, { value: "indicator", label: "desk.indicator" }] },
  ],
  states: [
    { key: "pa", type: "text", label: "lab.field", group: "settings.groupFilter" },
  ],
  inspect: [
    { key: "mode", type: "select", label: "lab.view", group: "settings.groupContent", options: [{ value: "fields", label: "lab.field" }, { value: "rows", label: "lab.rows" }, { value: "diff", label: "lab.diff" }] },
    { key: "follow", type: "toggle", label: "lab.follow", group: "settings.groupContent" },
  ],
  signals: [
    { key: "view", type: "select", label: "lab.view", group: "settings.groupContent", options: [{ value: "time", label: "lab.time" }, { value: "xy", label: "desk.xy" }, { value: "hist", label: "lab.hist" }, { value: "fft", label: "desk.fft" }, { value: "spectrogram", label: "lab.spectrogram" }, { value: "density", label: "lab.density" }, { value: "box", label: "lab.box" }] },
  ],
  markdown: [
    { key: "editor", type: "select", label: "lab.view", group: "settings.groupContent", options: [{ value: "split", label: "desk.split" }, { value: "edit", label: "desk.write" }, { value: "read", label: "desk.read" }] },
  ],
  version: [
    { key: "view", type: "select", label: "lab.view", group: "settings.groupContent", options: [{ value: "video", label: "panel.video" }, { value: "image", label: "panel.image" }, { value: "scene3d", label: "panel.scene3d" }, { value: "map", label: "panel.map" }, { value: "inspect", label: "panel.inspect" }, { value: "signals", label: "panel.signals" }] },
  ],
  health: [
    { key: "filter", type: "text", label: "graph.search", group: "settings.groupFilter" },
  ],
  topicGraph: [
    { key: "filter", type: "text", label: "graph.search", group: "settings.groupFilter" },
  ],
  library: [
    { key: "filter", type: "text", label: "lab.filter", group: "settings.groupFilter" },
  ],
  plot: [
    { key: "lineWidth", label: "settings.lineWidth", type: "number", group: "settings.groupDraw", min: 0.5, max: 8, step: 0.5, unit: "settings.unitPx" },
    { key: "series", label: "settings.series", type: "series", group: "settings.groupCurve" },
  ],
  raw: [
    {
      key: "view",
      label: "settings.viewFormat",
      type: "select",
      group: "settings.groupContent",
      options: [
        { value: "hex", label: "settings.hex" },
        { value: "text", label: "settings.text" },
      ],
    },
  ],
  log: [
    {
      key: "levels",
      label: "settings.showLevels",
      type: "multiselect",
      group: "settings.groupFilter",
      options: [
        { value: "info", label: "settings.levelInfo" },
        { value: "warn", label: "settings.levelWarn" },
        { value: "error", label: "settings.levelError" },
      ],
    },
    { key: "keyword", label: "settings.keyword", type: "text", group: "settings.groupFilter", placeholder: "settings.keywordPlaceholder" },
  ],
  table: [
    { key: "expandDepth", label: "settings.expandDepth", type: "number", group: "settings.groupContent", min: 0, max: 8, step: 1, unit: "settings.unitRows" },
  ],
  image: [
    { key: "annotateColor", label: "settings.annotateColor", type: "color", group: "settings.groupAnnotate" },
  ],
  scene3d: [
    { key: "cubes", label: "settings.visCubes", type: "toggle", group: "settings.groupObjects" },
    { key: "spheres", label: "settings.visSpheres", type: "toggle", group: "settings.groupObjects" },
    { key: "cylinders", label: "settings.visCylinders", type: "toggle", group: "settings.groupObjects" },
    { key: "arrows", label: "settings.visArrows", type: "toggle", group: "settings.groupObjects" },
    { key: "lines", label: "settings.visLines", type: "toggle", group: "settings.groupGeometry" },
    { key: "triangles", label: "settings.visTriangles", type: "toggle", group: "settings.groupGeometry" },
    { key: "texts", label: "settings.visTexts", type: "toggle", group: "settings.groupGeometry" },
    { key: "poses", label: "settings.visPoses", type: "toggle", group: "settings.groupGeometry" },
    { key: "grid", label: "settings.visGrid", type: "toggle", group: "settings.groupReference" },
    { key: "car", label: "settings.visCar", type: "toggle", group: "settings.groupReference" },
  ],
};

// Match precisely the profiles emitted by the example generators, including
// projects that reuse a device profile. Keep new demos out of the generic JSON parser.
const deviceSchemas = new Set(demoIds.map(id => "traxis.pro." + (isProId(id) ? deviceProfile(id) : id)));
export function isDeviceScene(c:ChannelLike) {
  return standardPosition(c) || deviceSchemas.has(c.schemaName ?? "");
}

export function isSceneChannel(c: ChannelLike): boolean {
  if (c.schemaName==="traxis.demo.CameraImage") return false;
  return (
    isDeviceScene(c) ||
    isRobotSource(c) ||
    c.encoding === "json" ||
    c.kind === "pointcloud" ||
    (!!c.schemaName && /pointcloud/i.test(c.schemaName)) ||
    isRosSceneChannel(c)
  );
}

/** 面板合成的可见 topic 列表（缺省 = 仅主绑定通道）。 */
export function sceneChannelsOf(instance: PanelInstance | undefined, primary: number | null): number[] {
  const list = instance?.settings?.sceneChannels as number[] | undefined;
  if (list && list.length > 0) return list;
  return primary !== null ? [primary] : [];
}

/** Plot 曲线的设置形态（颜色按顺序取序列色，不单独存）。 */
export interface PlotSeriesSpec {
  channelId: number;
  path: string;
  filter: string;
  /** 独立 Y 轴（各自归一化绘制） */
  ownAxis?: boolean;
}

export function plotSeriesOf(instance: PanelInstance | undefined): PlotSeriesSpec[] | null {
  const list = instance?.settings?.series;
  return Array.isArray(list) && list.length >= 0 ? (list as PlotSeriesSpec[]) : null;
}

/** 读取一个设置值（带类型默认）。 */
export function settingValue<T>(instance: PanelInstance | undefined, key: string, fallback: T): T {
  const v = instance?.settings?.[key];
  return (v === undefined || v === null) ? fallback : (v as T);
}

export function visibilityOf(instance: PanelInstance | undefined): Visibility3D {
  const v = instance?.settings?.visibility as Partial<Visibility3D> | undefined;
  return { ...VISIBILITY_3D_DEFAULT, ...v };
}

export const PANEL_LIBRARY: {type:PanelType; icon:import("../ui/Icon").IconName; alias?:StringKey}[] = [
  {type:"video", icon:"video", alias:"ux.cameraAlias"},
  {type:"wall", icon:"layers", alias:"ux.cameraAlias"},
  {type:"image", icon:"image"},
  {type:"scene3d", icon:"cube"},
  {type:"map", icon:"map", alias:"map.alias"},
  {type:"trajectory", icon:"route"},
  {type:"topicGraph", icon:"link"},
  {type:"plot", icon:"line-chart", alias:"ux.chart"},
  {type:"signals", icon:"sliders", alias:"ux.alias"},
  {type:"gauge", icon:"gauge"},
  {type:"states", icon:"arrows-up-down"},
  {type:"audio", icon:"waveform"},
  {type:"raw", icon:"braces", alias:"ux.fieldAlias"},
  {type:"table", icon:"table"},
  {type:"joints", icon:"sliders"},
  {type:"endpose", icon:"frames"},
  {type:"jointplot", icon:"line-chart"},
  {type:"gripper", icon:"arrows-up-down"},
  {type:"wrench", icon:"activity"},
  {type:"robotstate", icon:"compass"},
  {type:"episode", icon:"plan"},
  {type:"navigation", icon:"map"},
  {type:"toolpath", icon:"route"},
  {type:"inspect", icon:"copy", alias:"ux.fieldAlias"},
  {type:"query", icon:"search"},
  {type:"log", icon:"list", alias:"ux.logAlias"},
  {type:"diagnostics", icon:"activity"},
  {type:"health", icon:"warning"},
  {type:"library", icon:"folder-open"},
  {type:"version", icon:"compare"},
  {type:"markdown", icon:"plan"},
];

export const PANEL_LABEL: Record<PanelType, StringKey> = {
  ...proLabels,
  ...instrumentLabels,
  video: "panel.video",
  raw: "panel.raw",
  plot: "panel.plot",
  scene3d: "panel.scene3d",
  image: "panel.image",
  log: "panel.log",
  table: "panel.table",
  gauge: "panel.gauge",
  diagnostics: "panel.diagnostics",
  states: "panel.states",
  audio: "panel.audio",
  wall: "panel.wall",
  health: "panel.health",
  signals: "panel.signals",
  inspect: "panel.inspect",
  joints: "panel.joints",
  endpose: "panel.endpose",
  jointplot: "panel.jointplot",
  gripper: "panel.gripper",
  wrench: "panel.wrench",
  robotstate: "panel.robotstate",
  episode: "panel.episode",
  navigation: "panel.navigation",
  toolpath: "panel.toolpath",
  library: "panel.library",
  version: "panel.version",
  topicGraph: "panel.topicGraph",
  map: "panel.map",
  trajectory: "panel.trajectory",
  query: "panel.query",
  markdown: "panel.markdown",
  extension: "panel.extension",
};

/** 面板可见的通道描述（App 的 Channel 结构满足即可）。 */
export interface ChannelLike {
  id: number;
  topic: string;
  encoding: string;
  kind?: string;
  schemaName?: string;
  paths?: string[];
  /** 通道的消息总数（频率 = count / 时长，Topics 侧栏用） */
  count?: number;
  /** 所属轨（video 类面板绑定的是轨）；-1 = 未分配 */
  trackId?: number;
  /** 转换期预计算：推荐面板类型（scene3d/image/plot/raw/log/diagnostics） */
  recommendedPanel?: string;
}

/** 频率（Hz，一位小数）；没有消息或时长非法时不展示。 */
export function channelHz(c: { count?: number }, durationNs: number): string | null {
  const durSec = durationNs / 1e9;
  if (!Number.isFinite(durSec) || durSec <= 0 || !c.count || c.count <= 0) return null;
  return `${(c.count / durSec).toFixed(1)} Hz`;
}

// Topic names are useful for ordering the picker. Require an actual coordinate
// pair or a standard schema before changing the default layout.
export function pickGpsChannel(channels: ChannelLike[]) {
  return gpsCandidates(channels).find(c => !!gpsFields(c).lat);
}

export function recommendedPanel(c: ChannelLike): PanelType {
  if (isJointFeedback(c)) return "joints";
  if (c.recommendedPanel === "map" || pickGpsChannel([c])) return "map";
  return (c.recommendedPanel as PanelType) ?? fallbackPanelType(c);
}

/** 通道没有推荐面板时的兜底类型。 */
export function fallbackPanelType(c: ChannelLike): PanelType {
  if (isJointFeedback(c)) return "joints";
  if (pickGpsChannel([c])) return "map";
  if (c.kind === "video") return "video";
  if (c.kind === "image" || isImageChannel(c)) return "image";
  if (isSceneChannel(c)) return "scene3d";
  if (c.schemaName && /Log|diagnostic/i.test(c.schemaName)) return "log";
  return "raw";
}

export interface WorkspaceLayout {
  version: 1;
  windows: Record<string, PanelInstance>;
  tree: MosaicNode<string> | null;
}

let seq = 1;
/**
 * 生成一个未占用的面板 ID。taken 传当前布局里已有的窗口 ID——
 * 布局会持久化并在重载后恢复，而计数器从 0 重新开始，
 * 不对照现状去重就会生成重复 ID（react-mosaic 遇到重复叶子直接抛错白屏）。
 */
export function nextPanelId(type: PanelType, taken?: Iterable<string>): string {
  const used = new Set(taken);
  let id = `${type}-${seq++}`;
  while (used.has(id)) id = `${type}-${seq++}`;
  return id;
}

/** 通道进了视频轨：它的消息不再逐条存（成了一串图像组），只能用视频面板看——
 *  图像、Raw、Plot 这些面板对它无事可做。转换后的包里它的推荐面板就是 video；
 *  这里的判断按轨的类型来，早先转的包也适用。 */
export function isVideoTrackChannel(c: ChannelLike): boolean {
  return c.kind === "video";
}

/** 各面板类型可绑定的通道过滤（设置窗口与 Topics 拖拽共用）。 */
export function isAudioChannel(c: ChannelLike) {
  return c.kind !== "video" && c.kind !== "image" &&
    (c.recommendedPanel === "audio" || /audio|sound|pcm|opus|wav|vorbis|microphone|[/_]mic(?:[/_]|$)/i.test([c.kind,c.encoding,c.topic,c.schemaName].join(" ")));
}

export const hasTopicBinding = (type: string) => isRobotPanel(type) ||
  ["video","image","scene3d","raw","table","log","gauge","states","map","trajectory","query","diagnostics","audio"].includes(type);

export function channelCandidates(type: string, channels: ChannelLike[]): ChannelLike[] {
  if (isPro(type) || Object.hasOwn(instrumentLabels,type)) return channels.filter(c=>!["image","video","pointcloud","audio"].includes(c.kind??""));
  if (isRobotPanel(type)) return robotChannels(type, channels);
  if (!hasTopicBinding(type) && type !== "plot") return [];
  if (type === "video") return channels.filter(isVideoTrackChannel);
  const pool = channels.filter(c => !isVideoTrackChannel(c));
  switch (type) {
    case "scene3d": return pool.filter(isSceneChannel);
    case "map": return pool.filter(c => !["image","audio","pointcloud"].includes(c.kind ?? ""));
    case "trajectory": return pool.filter(c => c.encoding === "json" || isRosSceneChannel(c));
    case "audio": return pool.filter(isAudioChannel);
    case "diagnostics": return pool.filter(c => /DiagnosticArray|diagnostics/.test(c.schemaName+" "+c.topic) ||
      (!["image","pointcloud"].includes(c.kind ?? "") && /log|event|status/i.test(c.topic+" "+c.schemaName)));
    case "image": return pool.filter(isImageChannel);
    case "states": return pool.filter(c => c.encoding === "json" && c.kind !== "image");
    case "table": return pool.filter(c => (c.encoding === "json" || c.paths?.length) && c.kind !== "image");
    default: return pool.filter(c => c.kind !== "image");
  }
}

/** 这个面板类型接不接受这个通道（Topics 拖拽换绑定用；video 绑的是轨，按 kind 判）。 */
export function panelAcceptsChannel(type: string, c: ChannelLike): boolean {
  if (type === "video") return c.kind === "video";
  return channelCandidates(type, [c]).some((x) => x.id === c.id);
}

// ---------- 自动绑定（与旧 App autoPick 逻辑一致） ----------

/** 自定义 JSON 通道的话题名里像是 3D 内容的词。没有 schema 可依据时（早先转的包没有推荐面板）按它猜。 */
const JSON_SCENE_TOPIC =
  /scene|object|obstacle|bounding_?box|bbox|lane|path|trajectory|predict|marker|point_?cloud|lidar|perception|planning/i;

export function pickSceneChannel(channels: ChannelLike[]): ChannelLike | null {
  // 优先用转换期预计算的推荐（无需运行时猜测）
  return (
    channels.find((c) => c.recommendedPanel === "scene3d") ??
    // 老包的推荐里还没有这类消息：按类型兜底
    channels.find(isRosSceneChannel) ??
    channels.find((c) => c.encoding === "json" && JSON_SCENE_TOPIC.test(c.topic)) ??
    channels.find(isRobotSource) ??
    channels.find((c) => c.encoding === "json") ??
    null
  );
}
/** 自定义 JSON 的 TF：话题里有一段 tf（或 tf_static）、名字带 FrameTransform / frame_transform，或 schema 是 foxglove.FrameTransform */
const JSON_TF_NAME = /(^|\/)tf(_static)?(\/|$)|frame_?transform/i;

/** 该通道是不是 TF 变换流：自定义 JSON 按话题名与 schema 名认（线格式里没有类型可依据），或 ROS 的 tf2_msgs/TFMessage。 */
export function isTfChannel(c: ChannelLike): boolean {
  return (
    (c.encoding === "json" && (JSON_TF_NAME.test(c.topic) || JSON_TF_NAME.test(c.schemaName ?? ""))) ||
    isRosTfChannel(c)
  );
}

/** 包里全部 TF 通道的 id。 */
export function tfChannelIds(channels: ChannelLike[]): number[] {
  return channels.filter(isTfChannel).map((c) => c.id);
}

/** 3D 面板与 TF 坐标系窗口里可选的 TF 通道：自定义 JSON 通道都可能装着 FrameTransform，ROS 的只认 TFMessage。 */
export function tfChannelOptions(channels: ChannelLike[]): ChannelLike[] {
  return channels.filter((c) => c.encoding === "json" || isRosTfChannel(c));
}

/**
 * TF 变换流的选择。默认用全部 TF 通道：ROS 的 TF 分 /tf（动态）与 /tf_static（静态）两个话题，
 * 合在一起才是一棵完整的树。也可以只选一个，或者关闭。
 */
export function useTfSelection(channels: ChannelLike[]): {
  /** 参与合并的通道 id；空数组 = 关闭 */
  ids: number[];
  /** ids 的字符串形式，给 effect 当依赖 */
  key: string;
  /** 下拉当前的值："all" | "off" | 通道 id */
  value: string;
  /** 当前是否「全部」 */
  isAll: boolean;
  /** 包里 TF 通道的总数 */
  count: number;
  set: (value: string) => void;
} {
  const all = useMemo(() => tfChannelIds(channels), [channels]);
  // 只有一个 TF 通道时没有「全部」可选，直接选它
  const [useAll, setUseAll] = useState(() => all.length > 1);
  const [one, setOne] = useState<number | null>(() => all[0] ?? null);
  const ids = useAll ? all : one !== null ? [one] : [];
  return {
    ids,
    key: ids.join(","),
    value: useAll ? "all" : one === null ? "off" : String(one),
    isAll: useAll,
    count: all.length,
    set: (value) => {
      if (value === "all") {
        setUseAll(true);
      } else {
        setUseAll(false);
        setOne(value === "off" ? null : Number(value));
      }
    },
  };
}
/** 图像面板能显示的通道：按话题名认的 protobuf 压缩图，或 ROS 的 Image / CompressedImage。
 *  话题名里带 image 的 RawImage 如果转成了视频轨，不算（见 isVideoTrackChannel）。 */
export function isImageChannel(c: ChannelLike): boolean {
  // Overlay messages often share the camera topic prefix, but carry no pixels.
  if (/ImageAnnotations?$/i.test(c.schemaName ?? "")) return false;
  return !isVideoTrackChannel(c) && (c.schemaName==="traxis.demo.CameraImage" || isRosImageChannel(c) ||
    (c.encoding==="protobuf" && (/image/i.test(c.topic) || /Image$/.test(c.schemaName??""))) ||
    (/CompressedVideo$/.test(c.schemaName??"") && c.recommendedPanel==="image"));
}
export function pickImageChannel(channels: ChannelLike[]): ChannelLike | null {
  const showable = channels.filter((c) => !isVideoTrackChannel(c));
  return (
    showable.find((c) => c.recommendedPanel === "image") ??
    showable.find((c) => c.encoding === "protobuf" && /CompressedImage/i.test(c.topic)) ??
    // 老包的推荐里还没有 ROS 图像：按类型兜底
    showable.find(isRosImageChannel) ??
    null
  );
}
export function pickRawChannel(channels: ChannelLike[]): ChannelLike | null {
  return channels.find((c) => c.kind !== "video" && c.kind !== "image") ?? null;
}

/// ---------- 默认布局种子 ----------

type Node = MosaicNode<string>;

const split = (direction: "row" | "column", children: Node[], splitPercentages?: number[]): Node => ({
  type: "split",
  direction,
  children,
  splitPercentages,
});

/** 视频栅格：每行最多 3 个，各行摊匀——4 路是 2×2、7 路是 3+2+2，不会剩一个独占整行。 */
function buildVideoGrid(ids: string[]): Node | null {
  if (ids.length === 0) return null;
  const rowCount = Math.ceil(ids.length / 3);
  const base = Math.floor(ids.length / rowCount);
  const extra = ids.length % rowCount;
  const rows: Node[] = [];
  let at = 0;
  for (let r = 0; r < rowCount; r++) {
    const chunk = ids.slice(at, at + base + (r < extra ? 1 : 0));
    at += chunk.length;
    rows.push(chunk.length === 1 ? chunk[0] : split("row", chunk));
  }
  return rows.length === 1 ? rows[0] : split("column", rows);
}

/** Resolve display text without mutating saved layouts or their dirty state. */
export function panelTitle(win: PanelInstance, channels: ChannelLike[], videoTrackIds?: number[]): string {
  const key = PANEL_LABEL[win.type];
  const base = t(key);
  if (win.type === "extension") return win.title || String(win.settings?.extType ?? base);
  if (win.title && win.titleMode === "custom") return win.title;
  const video = win.type === "video";
  const ch = win.bindId == null ? undefined : channels.find(c =>
    video ? c.kind === "video" && c.trackId === win.bindId : c.id === win.bindId);
  const short = win.type === "toolpath" || win.type === "endpose"
    ? ch?.topic.split("/").filter(Boolean).slice(-2).join("/") : ch?.topic.split("/").pop();
  // Older versions persisted localized labels. Only translate an exact generated
  // label or its combination with the bound topic, leaving other names untouched.
  if (win.title) {
    const camera = video && /^camera (\d+)$/.exec(win.title);
    if (camera) return t("panel.cameraIndex",{index:camera[1]});
    for (const label of [STRINGS.zh[key], STRINGS.en[key]]) {
      if (win.title === label) return base;
      for (const part of [short, ch?.topic]) {
        if (part && win.title === label+" · "+part) return base+" · "+part;
      }
    }
    return win.title;
  }
  if (win.titleMode === "topic" && ch?.topic) return base+" · "+ch.topic;
  if (video) {
    const i = videoTrackIds?.indexOf(win.bindId ?? -1) ?? -1;
    return i >= 0 ? t("panel.cameraIndex",{index:i}) : base;
  }
  if (win.type==="plot" || Object.hasOwn(instrumentLabels, win.type)) return base;
  return short ? `${base} · ${short}` : base;
}

export function defaultLayout(channels: ChannelLike[], videoTrackIds: number[], recording = false): WorkspaceLayout {
  const windows: Record<string, PanelInstance> = {};
  const vIds = videoTrackIds.map(tid => {
    const id = `video-${tid}`;
    windows[id] = { id, type: "video", bindId: tid };
    return id;
  });

  const scene = pickSceneChannel(channels);
  const sceneId = nextPanelId("scene3d");
  windows[sceneId] = {
    id: sceneId,
    type: "scene3d",
    bindId: scene?.id ?? null,
    settings: scene && isRosPoseStamped(scene) ? { visibility: { car: false } } : undefined,
  };

  const plotId = nextPanelId("plot");
  windows[plotId] = { id: plotId, type: "plot", bindId: null };

  const raw = pickRawChannel(channels);
  const rawId = nextPanelId("raw");
  windows[rawId] = {
    id: rawId,
    type: "raw",
    bindId: raw?.id ?? null,
  };

  const image = pickImageChannel(channels);
  const imageId = nextPanelId("image");
  windows[imageId] = {
    id: imageId,
    type: "image",
    bindId: image?.id ?? null,
  };

  // 主体：3D 场景 | (Plot / (Raw | 图像))。有视频轨时再在上方加视频栅格。
  // 无视频时不能拿 Plot 去顶视频的位置——同一个面板出现在树的两个位置，布局库会拒绝渲染。
  const hasScene = !!scene && (scene.encoding !== "json" || scene.recommendedPanel === "scene3d" ||
    JSON_SCENE_TOPIC.test(scene.topic) || /SceneUpdate|PointCloud/i.test(scene.schemaName ?? ""));
  const gps = pickGpsChannel(channels);
  // Keep an established multi-camera review layout intact. Adding a map
  // from the library still binds the best fix in that recording.
  if (gps && !vIds.length && !(hasScene && image)) {
    const mapId = nextPanelId("map");
    windows[mapId] = {id:mapId,type:"map",bindId:gps.id,settings:{mapPrimary:{topic:gps.topic}}};
    if (!hasScene) delete windows[sceneId];
    if (!image) delete windows[imageId];
    let media: Node | null = null;
    if (image && channels.filter(isImageChannel).length>1) {
      const wall=nextPanelId("wall");
      windows[wall]={id:wall,type:"wall",bindId:null};
      media=wall;
      delete windows[imageId];
    } else if (image) media=imageId;
    const context = media || (hasScene ? sceneId : null);
    const detail = context ? {type:"tabs" as const,tabs:[plotId,rawId],activeTabIndex:0} :
      split("column",[plotId,rawId],[55,45]);
    const main = context ? split("column",[mapId,detail],[70,30]) : mapId;
    return {version:1,windows,tree:split("row",[main,context ?? detail],[60,40])};
  }
  if (channels.length && !hasScene && !image && !vIds.length) {
    delete windows[sceneId];
    delete windows[imageId];
    return {version: 1, windows, tree: split("row", [plotId,rawId], [65,35])};
  }
  if (recording && !vIds.length && channels.filter(isImageChannel).length > 1) {
    delete windows[imageId];
    const wall = nextPanelId("wall");
    windows[wall] = {id:wall,type:"wall",bindId:null};
    const signals = split("column",[plotId,rawId],[52,48]);
    if (!hasScene) delete windows[sceneId];
    const lower = hasScene ? split("row",[sceneId,signals],[60,40]) : signals;
    return {version:1,windows,tree:split(hasScene ? "column" : "row",[wall,lower],[55,45])};
  }
  // An image stream does not imply a 3D scene, nor does a scan imply a camera.
  // Give the available view the main pane. Plotting image dimensions adds no signal.
  if (!vIds.length && hasScene !== !!image) {
    const primary = hasScene ? sceneId : imageId;
    delete windows[hasScene ? imageId : sceneId];
    const details: string[] = [];
    if (channels.every(isImageChannel)) delete windows[plotId];
    else details.push(plotId);
    if (raw) details.push(rawId);
    else delete windows[rawId];
    const detail = details.length > 1 ? split("column", details, [50, 50]) : details[0];
    return { version: 1, windows, tree: detail ? split("row", [primary, detail], [62, 38]) : primary };
  }
  const main: Node = split("row", [
    sceneId,
    split("column", [
      plotId,
      split("row", [rawId, imageId], [50, 50]),
    ], [50, 50]),
  ], [40, 60]);
  const videos = buildVideoGrid(vIds);
  const tree: Node = videos ? split("column", [videos, main], [55, 45]) : main;
  return { version: 1, windows, tree };
}

// ---------- 持久化 ----------

export function layoutKey(pkgUrl: string): string {
  return `xv-layout:${pkgUrl}`;
}

export function loadLayout(pkgUrl: string): WorkspaceLayout | null {
  try {
    const raw = localStorage.getItem(layoutKey(pkgUrl));
    if (!raw) return null;
    const l = JSON.parse(raw) as WorkspaceLayout;
    if (l.version !== 1 || !l.windows || !l.tree) return null;
    return l;
  } catch {
    return null;
  }
}

export function saveLayout(pkgUrl: string, layout: WorkspaceLayout) {
  try {
    localStorage.setItem(layoutKey(pkgUrl), JSON.stringify(layout));
  } catch {
    // 存储满/无痕模式：静默
  }
}

/** 布局树中全部窗口 id。 */
export const collectIds = treeIds;

export function treeIds(node: MosaicNode<string> | null, out: Set<string> = new Set()): Set<string> {
  if (!node) return out;
  if (typeof node === "string") {
    out.add(node);
  } else if (node.type === "split") {
    for (const child of node.children) treeIds(child, out);
  } else if (node.type === "tabs") {
    for (const child of node.tabs) treeIds(child, out);
  }
  return out;
}


// ---------- v2 工作台布局：外层单例窗口（工作区 + 视图窗）+ 内层面板画布 ----------

export const SINGLETON_WORKSPACE = "workspace";
export const SINGLETON_PANELS = "panels";
export const SINGLETON_SETTINGS = "settings";
export const SINGLETON_LAYOUTS = "layouts";
export const SINGLETON_CONFIG = "config";
export const SINGLETON_VARIABLES = "variables";
export const SINGLETON_ANNOTATIONS = "annotations";
export const SINGLETON_TF = "tf";
export const SINGLETON_BATCH = "batch";
export const SINGLETON_DATASOURCE = "datasource";
export const SINGLETON_COMPARE = "compare";
export const SINGLETON_LIVE = "live";
export const SINGLETON_TIMELINE = "timeline";
/** Topics 侧栏（B4）：搜索话题、看频率，拖拽建面板 / 换绑定 */
export const SINGLETON_TOPICS = "topics";
/** 快捷键一览（B6）：`?` 或窗口菜单打开 */
export const SINGLETON_SHORTCUTS = "shortcuts";
/** 扩展管理：安装沙箱扩展包、查看权限和贡献项 */
export const SINGLETON_EXTENSIONS = "extensions";

/** 视图单例窗口定义（供菜单/渲染遍历）。 */
export const VIEW_SINGLETONS: Record<string, OuterWindow> = {
  // title 是 i18n key（渲染点用 t() 包）；"Topics" 中英一致，用 zh 表里的原文 key
  [SINGLETON_PANELS]: { id: SINGLETON_PANELS, title: "menu.panels" },
  [SINGLETON_SETTINGS]: { id: SINGLETON_SETTINGS, title: "view.settings" },
  [SINGLETON_LAYOUTS]: { id: SINGLETON_LAYOUTS, title: "view.layouts" },
  [SINGLETON_CONFIG]: { id: SINGLETON_CONFIG, title: "view.config" },
  [SINGLETON_VARIABLES]: { id: SINGLETON_VARIABLES, title: "view.variables" },
  [SINGLETON_ANNOTATIONS]: { id: SINGLETON_ANNOTATIONS, title: "view.annotations" },
  [SINGLETON_TF]: { id: SINGLETON_TF, title: "view.tf" },
  [SINGLETON_BATCH]: { id: SINGLETON_BATCH, title: "view.batch" },
  [SINGLETON_DATASOURCE]: { id: SINGLETON_DATASOURCE, title: "view.datasource" },
  [SINGLETON_COMPARE]: { id: SINGLETON_COMPARE, title: "view.compare" },
  [SINGLETON_LIVE]: { id: SINGLETON_LIVE, title: "view.live" },
  [SINGLETON_TIMELINE]: { id: SINGLETON_TIMELINE, title: "view.timeline" },
  [SINGLETON_TOPICS]: { id: SINGLETON_TOPICS, title: "view.topics" },
  [SINGLETON_SHORTCUTS]: { id: SINGLETON_SHORTCUTS, title: "view.shortcuts" },
  [SINGLETON_EXTENSIONS]: { id: SINGLETON_EXTENSIONS, title: "view.extensions" },
};

export interface OuterWindow {
  id: string;
  /** i18n key（渲染点用 t() 包） */
  title: StringKey;
}

export interface WorkspaceLayoutV2 {
  activeWorkspace?: string;
  extraWorkspaces?: Record<string, MosaicNode<string> | null>;
  layoutEntry?: string;
  desk?: import("./workbench").DeskMode;
  autoTopics?: boolean;
  version: 2;
  outerWindows: Record<string, OuterWindow>;
  outerTree: MosaicNode<string>;
  /** 内层面板画布（v1 的内容） */
  inner: WorkspaceLayout;
  /** 时间轴的偏好（W6）：放大过的可见范围与循环区间，随布局保存 */
  timeline?: TimelinePrefs;
  /** 布局声明依赖的扩展（X1.8）：分享的布局带面板时把扩展也带上 */
  extensions?: import("../extensions/manifest").ExtDependency[];
}

/** [起, 止]，纳秒 */
export type NsRange = [number, number];
export interface TimelinePrefs {
  /** 可见范围；回整段时删掉 */
  view?: NsRange;
  /** 循环区间；清除时删掉 */
  loop?: NsRange;
}

export function defaultOuter(mode: "source" | "blank" = "source"): { outerWindows: Record<string, OuterWindow>; outerTree: MosaicNode<string> } {
  return {
    outerWindows: {
      [SINGLETON_WORKSPACE]: { id: SINGLETON_WORKSPACE, title: "view.workspace" },
      [SINGLETON_PANELS]: { id: SINGLETON_PANELS, title: "menu.panels" },
  [SINGLETON_SETTINGS]: { id: SINGLETON_SETTINGS, title: "view.settings" },
      [SINGLETON_LAYOUTS]: { id: SINGLETON_LAYOUTS, title: "view.layouts" },
      [SINGLETON_CONFIG]: { id: SINGLETON_CONFIG, title: "view.config" },
      [SINGLETON_VARIABLES]: { id: SINGLETON_VARIABLES, title: "view.variables" },
      [SINGLETON_ANNOTATIONS]: { id: SINGLETON_ANNOTATIONS, title: "view.annotations" },
      [SINGLETON_TF]: { id: SINGLETON_TF, title: "view.tf" },
      [SINGLETON_BATCH]: { id: SINGLETON_BATCH, title: "view.batch" },
      [SINGLETON_DATASOURCE]: { id: SINGLETON_DATASOURCE, title: "view.datasource" },
      [SINGLETON_COMPARE]: { id: SINGLETON_COMPARE, title: "view.compare" },
      [SINGLETON_LIVE]: { id: SINGLETON_LIVE, title: "view.live" },
      [SINGLETON_TIMELINE]: { id: SINGLETON_TIMELINE, title: "view.timeline" },
      ...(mode === "blank" ? { [SINGLETON_TOPICS]: VIEW_SINGLETONS[SINGLETON_TOPICS] } : {}),
    },
    outerTree: mode === "blank" ? split("row", [
      split("column", [SINGLETON_LAYOUTS, SINGLETON_PANELS, SINGLETON_TOPICS], [38, 42, 20]),
      SINGLETON_WORKSPACE,
    ], [24, 76]) : split("column", [
      typeof window !== "undefined" && window.innerWidth < 860 ? SINGLETON_WORKSPACE :
      split("row", [
        {type:"tabs",tabs:[SINGLETON_LAYOUTS,SINGLETON_PANELS,SINGLETON_TOPICS],activeTabIndex:0},
        SINGLETON_WORKSPACE,
      ], [21,79]),
      SINGLETON_TIMELINE,
    ], [82, 18]),
  };
}

// A static ROS scene has one message per topic and no signal history.
// Keep its bytes alongside the matching geometry, without an empty chart or sidebar.
export function rosSnapshotLayout(channels: ChannelLike[]): WorkspaceLayoutV2 | undefined {
  const layer = channels.find(isRosSceneChannel);
  if (!layer) return;
  const scene = nextPanelId("scene3d");
  const raw = nextPanelId("raw");
  const compact = typeof window !== "undefined" && window.innerWidth < 700;
  // The marker array extends along +X from the ego outline to x=23 m.
  // Leave extra room for the horizontal spread when the canvas is narrow.
  const aspect = typeof window === "undefined" ? 16 / 9 : window.innerWidth / Math.max(1, window.innerHeight);
  const dist = Math.max(14.5, (compact ? 11 : 23) / aspect);
  const settings = layer.schemaName === "visualization_msgs/msg/MarkerArray"
    ? {initialView: {yaw: -1.95, pitch: .83, dist, target: [6, 2, .5]}}
    : undefined;
  return {
    version: 2,
    ...defaultOuter(),
    outerTree: split("column", [SINGLETON_WORKSPACE, SINGLETON_TIMELINE], [84, 16]),
    inner: {
      version: 1,
      windows: {
        [scene]: {id: scene, type: "scene3d", bindId: layer.id, settings},
        [raw]: {id: raw, type: "raw", bindId: layer.id},
      },
      tree: split(compact ? "column" : "row", [scene, raw], compact ? [66, 34] : [72, 28]),
    },
  };
}

/** 加载 v2；v1（旧内层布局）迁移为默认外层 + 旧内层；损坏回默认。 */
export function loadLayoutV2(pkgUrl: string): WorkspaceLayoutV2 | null {
  try {
    const raw = localStorage.getItem(layoutKey(pkgUrl));
    if (!raw) return null;
    const l = JSON.parse(raw);
    if (l.version === 2 && l.outerWindows && l.outerTree && l.inner?.windows) {
      // 旧 v2：外层含已废弃的 tools 合并窗 → 重播种外层、保留内层
      const ids = JSON.stringify(l.outerTree);
      if (ids.includes('"tools"')) {
        const outer = defaultOuter();
        return { version: 2, outerWindows: outer.outerWindows, outerTree: outer.outerTree, inner: l.inner };
      }
      // 旧 v2 布局里没有"时间轴"窗格（以前时间轴固定在页面底部）→ 补到最下方
      if (!ids.includes(`"${SINGLETON_TIMELINE}"`) && !l.outerWindows[SINGLETON_TIMELINE]) {
        const outerWindows = { ...l.outerWindows, [SINGLETON_TIMELINE]: { id: SINGLETON_TIMELINE, title: "view.timeline" as const } };
        const outerTree: MosaicNode<string> = { type: "split", direction: "column", children: [l.outerTree, SINGLETON_TIMELINE], splitPercentages: [85, 15] };
        return { ...l, outerWindows, outerTree };
      }
      return l as WorkspaceLayoutV2;
    }
    if (l.version === 1 && l.windows && l.tree) {
      const outer = defaultOuter();
      return { version: 2, outerWindows: outer.outerWindows, outerTree: outer.outerTree, inner: { windows: l.windows, tree: l.tree, version: 1 } };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveLayoutV2(pkgUrl: string, layout: WorkspaceLayoutV2) {
  try {
    localStorage.setItem(layoutKey(pkgUrl), JSON.stringify(layout));
  } catch {
    /* 忽略 */
  }
}

/** 单例窗口确保存在：树里没有才添加（已存在 = 聚焦语义由调用方处理）。 */
export function ensureSingleton(tree: MosaicNode<string>, id: string): MosaicNode<string> {
  if (treeIds(tree).has(id)) return tree;
  return split("row", [tree, id], [75, 25]);
}

/** Remove one singleton leaf and collapse the empty split nodes it leaves behind. */
export function removeSingleton(tree: MosaicNode<string>, id: string): MosaicNode<string> | null {
  if (typeof tree === "string") return tree === id ? null : tree;
  if (tree.type === "tabs") {
    const tabs = tree.tabs.filter((tab) => tab !== id);
    if (tabs.length === tree.tabs.length) return tree;
    if (tabs.length === 0) return null;
    if (tabs.length === 1) return tabs[0];
    return {
      ...tree,
      tabs,
      activeTabIndex: Math.min(tree.activeTabIndex, tabs.length - 1),
    };
  }
  const children: MosaicNode<string>[] = [];
  const keptIndexes: number[] = [];
  tree.children.forEach((child, index) => {
    const next = removeSingleton(child, id);
    if (next !== null) {
      children.push(next);
      keptIndexes.push(index);
    }
  });
  if (children.length === 0) return null;
  if (children.length === 1) return children[0];
  const splitPercentages = tree.splitPercentages
    ? (() => {
      const raw = keptIndexes.map((index) => tree.splitPercentages?.[index] ?? 0);
      const total = raw.reduce((sum, weight) => sum + weight, 0);
      return total > 0 ? raw.map((weight) => weight / total * 100) : undefined;
    })()
    : undefined;
  return { ...tree, children, splitPercentages };
}

/** Reinsert a singleton when a malformed/zero-sized tree still contains its id. */
export function restoreSingleton(tree: MosaicNode<string>, id: string): MosaicNode<string> {
  const without = removeSingleton(tree, id);
  return without === null ? id : ensureSingleton(without, id);
}

/** 向 split 节点追加 child 并保持 splitPercentages 等长（缺失则不写，库按均分处理）。 */
/** 激活树中包含 id 的 tab（若在 tabs 节点内）；返回新树。 */
export function focusSingleton(tree: MosaicNode<string>, id: string): MosaicNode<string> {
  const walk = (node: MosaicNode<string>): MosaicNode<string> => {
    if (typeof node === "string") return node;
    if (node.type === "tabs") {
      const idx = node.tabs.indexOf(id);
      return idx >= 0 ? { ...node, activeTabIndex: idx } : node;
    }
    return { ...node, children: node.children.map(walk) };
  };
  return walk(tree);
}

export function appendToSplit(node: MosaicNode<string>, id: string, direction: "row" | "column"): MosaicNode<string> {
  if (typeof node !== "string" && node.type === "split" && node.direction === direction) {
    const n = node.children.length + 1;
    return { ...node, children: [...node.children, id], splitPercentages: node.splitPercentages ? Array.from({ length: n }, () => 100 / n) : undefined };
  }
  return split(direction, [node, id]);
}

// ---------- 命名布局管理（创建/复制/重命名/删除/列表/文件导出导入） ----------

export function layoutsIndexKey(pkgUrl: string): string {
  return `xv-layouts:${pkgUrl}`;
}

export interface NamedLayoutEntry extends NamedLayoutState {
  name: string;
}

export function listNamedLayouts(pkgUrl: string): NamedLayoutEntry[] {
  try {
    const raw = localStorage.getItem(layoutsIndexKey(pkgUrl));
    const map = raw ? (JSON.parse(raw) as Record<string, Omit<NamedLayoutEntry,"name">>) : {};
    return Object.entries(map)
      .map(([name, v]) => ({ name, layout:v?.layout, updatedAt: v?.updatedAt ?? 0,
        revisions:Array.isArray(v?.revisions)?v.revisions:undefined }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

export function getNamedLayout(pkgUrl: string, name: string): WorkspaceLayoutV2 | null {
  try {
    const raw = localStorage.getItem(layoutsIndexKey(pkgUrl));
    const map = raw ? JSON.parse(raw) : {};
    const entry = map[name];
    return entry && entry.layout ? (entry.layout as WorkspaceLayoutV2) : null;
  } catch {
    return null;
  }
}

function writeNamed(pkgUrl: string, name: string, layout: WorkspaceLayoutV2 | null) {
  const key = layoutsIndexKey(pkgUrl);
  let map: Record<string, NamedLayoutState> = {};
  try {
    map = JSON.parse(localStorage.getItem(key) ?? "{}");
  } catch { /* 忽略 */ }
  if (layout === null) delete map[name];
  else map = {...map, [name]: nextNamedLayout(Object.hasOwn(map,name)?map[name]:undefined,layout,Date.now())};
  localStorage.setItem(key, JSON.stringify(map));
}

export function putNamedLayout(pkgUrl: string, name: string, layout: WorkspaceLayoutV2) {
  writeNamed(pkgUrl, name, layout);
}

export function deleteNamedLayout(pkgUrl: string, name: string) {
  writeNamed(pkgUrl, name, null);
}

export function renameNamedLayout(pkgUrl: string, oldName: string, newName: string) {
  const key=layoutsIndexKey(pkgUrl);
  const map=JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string,NamedLayoutState>;
  if (!Object.hasOwn(map,oldName) || !map[oldName]?.layout) return;
  const entry=map[oldName];
  delete map[oldName];
  localStorage.setItem(key,JSON.stringify({...map,[newName]:entry}));
}


// ---------- 布局分发：?layout= URL 参数 / 包内 layout.json ----------

// External layouts cross the same validation boundary as a layout file.
async function validatedLayout(l:WorkspaceLayoutV2) {
  const {safeLayout}=await import("../layout/validate");
  return safeLayout(l) ? l : null;
}

/** 从 URL 解析 ?layout=（base64url JSON 或远程 URL）；失败返回 null。 */
export async function layoutFromUrlParam(): Promise<WorkspaceLayoutV2 | null> {
  try {
    const raw = new URLSearchParams(location.search).get("layout");
    if (!raw || layoutParamRequestsDefault()) return null;
    // 远程 URL 形式
    if (/^https?:\/\//.test(raw)) {
      const resp = await fetch(raw);
      if (!resp.ok) return null;
      const l = (await resp.json()) as WorkspaceLayoutV2;
      return await validatedLayout(l);
    }
    // base64url 内联形式
    const b64 = raw.replace(/-/g, "+").replace(/_/g, "/");
    const l = JSON.parse(base64ToUtf8(b64)) as WorkspaceLayoutV2;
    return await validatedLayout(l);
  } catch {
    return null;
  }
}

/** `?layout=default`：不用分享链接、本地保存的、包里带的布局，直接按默认规则播种（忽略之前存下来的）。 */
export function layoutParamRequestsDefault(): boolean {
  return new URLSearchParams(location.search).get("layout") === "default";
}

/** UTF-8 → base64（btoa 只支持 Latin1，标题含中文必须走 TextEncoder）。 */
function utf8ToBase64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function base64ToUtf8(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/** 把布局编码为分享用 base64url（?layout= 内联）。 */
export function shareLayoutJson(layout: WorkspaceLayoutV2, space?:number): string {
  // Filter credential fields and signed addresses in nested panel settings, including extensions.
  const data = JSON.stringify(layout, (key, value) => {
    if (key === "layoutEntry") return undefined;
    if (/password|secret|authorization|cookie|token|api[_-]?key|credential/i.test(key)) return undefined;
    if (typeof value === "string" && /(?:https?|wss?):\/\/[^/\s]*@|[?#&][^\s]*=|\bBearer\s+/i.test(value)) return undefined;
    return value;
  }, space);
  return data;
}

export function layoutToShareParam(layout: WorkspaceLayoutV2): string {
  return utf8ToBase64(shareLayoutJson(layout)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 生成当前页面的分享链接。 */
export function shareUrlFor(layout: WorkspaceLayoutV2, source: string): string {
  if (!shareable(source)) return "";
  const u = new URL(location.pathname, location.origin);
  u.searchParams.set("pkg",source);
  u.searchParams.set("layout", layoutToShareParam(layout));
  return u.toString();
}

/** 从包里读取随包 layout.json（目录包在包目录下，单文件包是 bundle 的条目；不存在返回 null）。 */
export async function layoutFromPackage(baseUrl: string): Promise<WorkspaceLayoutV2 | null> {
  try {
    const bytes = await readSidecar(baseUrl, "layout.json");
    if (!bytes || bytes.length>4*1024*1024) return null;
    const l = JSON.parse(new TextDecoder().decode(bytes)) as WorkspaceLayoutV2;
    return await validatedLayout(l);
  } catch {
    return null;
  }
}


// ---------- 布局模板（P2）：一键切换工作台预设 ----------

export interface LayoutTemplate {
  id: string;
  /** i18n key（渲染点用 t() 包） */
  name: StringKey;
  description: StringKey;
  /** 模板包：工作流 / 框架（布局列表里分组显示） */
  pack: TemplatePack;
  /** 生成布局（按可用通道/视频轨实例化） */
  build: (channels: ChannelLike[], videoTrackIds: number[]) => WorkspaceLayoutV2;
  /** 槽位名（i18n 键）：没匹配上时布局列表按它提示 */
  slotIds: StringKey[];
}


export const LAYOUT_TEMPLATES: LayoutTemplate[] = TEMPLATE_DEFS.map((def) => ({
  id: def.id,
  pack: def.pack,
  name: def.nameKey,
  description: def.descKey,
  slots: def.slots,
  build: (channels: ChannelLike[], videoTrackIds: number[]) => applyTemplate(def, channels, videoTrackIds).layout,
  slotIds: def.slots.map((slot) => slot.id as StringKey),
}));

/** 实例化一份模板：布局 + 没匹配上的槽位（布局列表据此提示，X2.1） */
export function applyTemplate(def: TemplateDef, channels: ChannelLike[], videoTrackIds: number[]): InstantiatedTemplate {
  return instantiateTemplate(def, channels, videoTrackIds, defaultOuter());
}
