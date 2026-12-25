/**
 * 停靠布局核心类型：与旧 react-mosaic 布局树的 JSON 结构 100% 同构，
 * 既有 localStorage（xv-layout:*）/ ?layout= 分享 / 包内 layout.json 全部零迁移。
 *
 *   LayoutNode<T> = T（叶子 id）
 *                 | { type:"split", direction:"row"|"column", children, splitPercentages? }
 *                 | { type:"tabs", tabs: T[], activeTabIndex }
 */

export type MosaicPath = number[];

export type SplitDirection = "row" | "column";

export interface SplitNode<T> {
  type: "split";
  direction: SplitDirection;
  children: LayoutNode<T>[];
  splitPercentages?: number[];
}

export interface TabsNode<T> {
  type: "tabs";
  tabs: T[];
  activeTabIndex: number;
}

export type LayoutNode<T> = T | SplitNode<T> | TabsNode<T>;

/** 兼容别名：既有代码以 MosaicNode<string> 指代布局树。 */
export type MosaicNode<T> = LayoutNode<T>;

export type DropPosition = "top" | "bottom" | "left" | "right";

/** 拖拽源：一个窗口、Tab 组里的单个 Tab、或整个 Tab 组。 */
export interface DragSource {
  /** 被移动的窗口 id（tab 拖拽 = 单个 id；整组 = 组内全部 id，按 tabs 顺序） */
  ids: string[];
  /** 源在树中的路径（tab = [..tabsPath, tabIndex]；窗口/整组 = 自身路径） */
  originPath: MosaicPath;
  kind: "window" | "tab" | "tabs-group";
  /** 跟随浮卡上显示的标题 */
  label: string;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * 落点意图：resolveDropTarget 的唯一输出，同时驱动虚线预览框与松手后的树变换。
 * 目标与方位由几何求解器给出；rect 为宿主坐标系，由 DockLayout 按「真做这次落子后
 * 源面板在结果布局里的矩形」填充（见 simulateDropRect）——预览框就是结果本身。
 */
export type DropIntent =
  | {
      kind: "split";
      /** 目标叶子 id（松手前按 id 重新定位，路径在删除源后会漂移） */
      targetId: string;
      position: DropPosition;
      rect: Rect;
    }
  | {
      kind: "tab-merge";
      /** 目标是单个叶子：与其合并成新 Tab 组 */
      targetId?: string;
      /** 目标是既有 Tab 组：以组内一个未被拖走的 tab id 作定位锚 */
      anchorTabId?: string;
      /** 插入到 Tab 栏的位置（拖到 Tab 栏上时给出；标题栏/中心 = 追加到末尾） */
      index?: number;
      /** 拖的是源 Tab 组自己时的原位重排（index = 新位置） */
      reorder?: boolean;
      rect: Rect;
      /** Tab 栏插入指示线（宿主坐标 x + 栏矩形） */
      caret?: { x: number; barRect: Rect } | null;
    }
  | {
      kind: "root-edge";
      position: DropPosition;
      rect: Rect;
    };

export type DockChangeMeta =
  | { type: "drop"; sourcePath: MosaicPath; intent: DropIntent }
  | { type: "resize"; path: MosaicPath; splitPercentages: number[] }
  | { type: "tab-active"; path: MosaicPath; index: number }
  | { type: "remove"; path: MosaicPath };

/** 拖拽进行中的实时快照（几何求解的全部输入；拖拽开始时测量一次）。 */
export interface DockSnapshot {
  hostRect: Rect;
  /** 本层顶层磁贴的外边距（皮肤决定：内层 4px / 外层 0px）——分数矩形换算成磁贴像素矩形时扣除 */
  tileMargin: { left: number; top: number; right: number; bottom: number };
  /** 单窗口叶子（Tab 组的当前内容面板不计入，由 tabGroups 承担） */
  leaves: {
    id: string;
    path: MosaicPath;
    rect: Rect;
    toolbarRect: Rect;
    contentRect: Rect;
    inTabs: boolean;
  }[];
  /** Tab 组 */
  tabGroups: {
    path: MosaicPath;
    rect: Rect;
    barRect: Rect;
    tabs: { id: string; rect: Rect }[];
  }[];
}

/** 沟槽吸附：指针不在任何面板上时，吸附到 12px 内最近面板边缘解析。 */
export const GUTTER_ABSORB_PX = 12;
/** 容器最外缘停靠带宽度。 */
export const ROOT_EDGE_PX = 18;
/** 内容区中心「合并为标签页」热区阈值（归一化坐标，距四边均大于该值判为中心）。 */
export const CENTER_ZONE = 0.34;
/** 拖拽启动位移阈值（px）：小于它视为点击。 */
export const DRAG_THRESHOLD_PX = 5;
/** 分割线手柄热区宽度（px），居中于边界——覆盖内层磁贴 4px 外边距 + 1px 边框的整条面板缝。 */
export const SPLIT_HANDLE_PX = 10;
/**
 * 分割线手柄的端点避让（px）：手柄两端落在内部边界（与另一条分割线相接或交叉）时各让出
 * 这么长。必须大于热区半宽，否则在交叉点上竖线手柄与横线手柄的矩形重叠，按下会抓到
 * 另一条线（想拖「A | B」的竖线却抓到了下面的横线）。
 */
export const SPLIT_HANDLE_TRIM_PX = 6;

/** Reserved outer-window IDs. Workspace tabs cannot contain utility windows. */
export function isWorkspaceId(id:string) {
  return /^workspace(?:-[1-9]\d*)?$/.test(id);
}
