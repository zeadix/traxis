/**
 * 布局历史（W3）：撤销 / 重做的纯逻辑，不依赖 React（history.test.mts 在 node 里直接测）。
 *
 * 记什么：主要记录「结构」——面板的增删、移动、合并 / 拆分、外层窗口的变化。一次拖分栏会连着提交几十次，
 * 按时间合并成一条；切换 tab、普通面板设置不进历史。相机墙内部布局由调用方显式指定面板。
 * 撤销 / 重做普通布局时只还原结构：还原之后仍然存在的面板沿用它当前的设置与绑定——撤销一次拖动，
 * 不该把之后调好的曲线设置也冲掉。
 */
import type { MosaicNode } from "./types";

/** 布局里与历史有关的骨架（WorkspaceLayoutV2 的子集；窗口定义的类型由调用方给） */
export interface LayoutCore<W = unknown> {
  activeWorkspace?: string;
  extraWorkspaces?: Record<string, MosaicNode<string> | null>;
  layoutEntry?: string;
  outerTree: MosaicNode<string> | null;
  inner: { tree: MosaicNode<string> | null; windows: Record<string, W> };
}

export interface PanelEdit { panel: string; group?: string; also?: string[] }
export type LayoutChangeKind = "structure" | "resize" | "tab" | "settings" | "replace" | PanelEdit;

/** 一个历史条目：提交那一刻的结构（树是不可变的、窗口定义每次替换新对象，直接存引用即可） */
export interface Snapshot<W = unknown> {
  outerTree: MosaicNode<string> | null;
  replace?: boolean;
  activeWorkspace?: string;
  extraWorkspaces?: Record<string, MosaicNode<string> | null>;
  layoutEntry?: string;
  edit?: PanelEdit;
  innerTree: MosaicNode<string> | null;
  windows: Record<string, W>;
}

export interface HistoryState<W = unknown> {
  past: Snapshot<W>[];
  future: Snapshot<W>[];
  /** 上一次提交的种类与时刻：分栏拖动靠它合并 */
  lastKind: LayoutChangeKind | null;
  lastAt: number;
}

/** 同一次拖分栏的两次提交间隔上限：超过它算另一次拖动（另起一条历史） */
export const RESIZE_COALESCE_MS = 800;
export const HISTORY_MAX = 100;

export const emptyHistory = <W>(): HistoryState<W> => ({ past: [], future: [], lastKind: null, lastAt: 0 });

export function snapshotOf<W>(layout: LayoutCore<W>, edit?: PanelEdit, replace = false): Snapshot<W> {
  return { edit, replace, activeWorkspace:layout.activeWorkspace, extraWorkspaces:layout.extraWorkspaces, layoutEntry: layout.layoutEntry, outerTree: layout.outerTree, innerTree: layout.inner.tree, windows: layout.inner.windows };
}

/** 抹掉分栏比例与激活的 tab 之后的形状：叶子 id、tabs 成员与顺序、分栏方向与嵌套。 */
function shape(node: MosaicNode<string> | null): string {
  if (node == null) return "n";
  if (typeof node === "string") return JSON.stringify(node);
  if (node.type === "tabs") return `t(${node.tabs.map((id) => JSON.stringify(id)).join(",")})`;
  return `s(${node.direction}[${node.children.map(shape).join(",")}])`;
}

/** 只有分栏比例：形状相同时靠它区分「拖了分栏」和「只是换了激活的 tab / 改了设置」。 */
function weights(node: MosaicNode<string> | null, out: string[] = []): string[] {
  if (node == null || typeof node === "string") return out;
  if (node.type === "tabs") return out;
  out.push((node.splitPercentages ?? []).join("/"));
  for (const c of node.children) weights(c, out);
  return out;
}

const sameJson = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** 这次布局变化属于哪一类。第一次拿到布局（之前是 null）算结构变化，但不该有可撤销的东西——由 pushHistory 处理。 */
export function classifyChange<W>(prev: LayoutCore<W> | null, next: LayoutCore<W>): LayoutChangeKind {
  if (!prev) return "structure";
  const outerSame = shape(prev.outerTree) === shape(next.outerTree);
  // Selecting a different workspace swaps the active and inactive trees.
  // Compare by stable workspace id, independent of which one has focus.
  const ordered = (l:LayoutCore<W>) => Object.entries({...l.extraWorkspaces,[l.activeWorkspace??"workspace"]:l.inner.tree})
    .sort(([a],[b])=>a.localeCompare(b)).map(([,tree])=>tree);
  const oldTrees=ordered(prev), newTrees=ordered(next);
  const innerSame = sameJson(oldTrees.map(shape),newTrees.map(shape));
  if (!outerSame || !innerSame) return "structure";
  const resized =
    weights(prev.outerTree).join(";") !== weights(next.outerTree).join(";") ||
    !sameJson(oldTrees.map(t=>weights(t)),newTrees.map(t=>weights(t)));
  if (resized) return "resize";
  const treeChanged = !sameJson(prev.outerTree, next.outerTree) || !sameJson(prev.inner.tree, next.inner.tree);
  return treeChanged ? "tab" : "settings";
}

/** 提交一次变化后的历史。`prev` 是变化前的布局（进历史的那一条）。 */
export function pushHistory<W>(h: HistoryState<W>, prev: LayoutCore<W> | null, kind: LayoutChangeKind, now: number): HistoryState<W> {
  if (kind === "tab" || kind === "settings") return { ...h, lastKind: kind, lastAt: now };
  // 没有可记的前一状态（刚拿到布局）或同一次拖分栏的后续提交：不新增条目
  const edit = typeof kind === "object" ? kind : undefined;
  const previous = h.lastKind;
  const sameGroup = edit?.group && previous && typeof previous === "object" &&
    previous.panel === edit.panel && previous.group === edit.group;
  const coalesce = (sameGroup || (kind === "resize" && previous === "resize")) && now - h.lastAt < RESIZE_COALESCE_MS;
  if (!prev || coalesce) return { ...h, lastKind: kind, lastAt: now };
  const past = h.past.length >= HISTORY_MAX ? h.past.slice(h.past.length - HISTORY_MAX + 1) : h.past;
  // 新的一步会清掉「重做」：回到过去再往前走，原来的未来就不作数了
  return { past: [...past, snapshotOf(prev,edit,kind==="replace")], future: [], lastKind: kind, lastAt: now };
}

/** 把历史里的结构套回当前布局：两处都有的窗口沿用当前的定义（设置与绑定是最新的）。 */
export function applySnapshot<W>(current: LayoutCore<W>, snapshot: Snapshot<W>): LayoutCore<W> {
  const { activeWorkspace: _active, extraWorkspaces: _extra, ...base } = current;
  const workspaces = {
    ...(snapshot.activeWorkspace && {activeWorkspace:snapshot.activeWorkspace}),
    ...(snapshot.extraWorkspaces && {extraWorkspaces:snapshot.extraWorkspaces}),
  };
  if (snapshot.replace) {
    return {...base, ...workspaces, layoutEntry:snapshot.layoutEntry, outerTree:snapshot.outerTree,
      inner:{...current.inner, tree:snapshot.innerTree, windows:snapshot.windows}};
  }
  if (snapshot.edit) {
    const {panel} = snapshot.edit;
    if (!Object.hasOwn(current.inner.windows,panel) || !Object.hasOwn(snapshot.windows,panel)) return current;
    const windows = {...current.inner.windows};
    for (const id of [panel, ...(snapshot.edit.also ?? [])]) {
      if (Object.hasOwn(windows, id) && Object.hasOwn(snapshot.windows, id)) windows[id] = snapshot.windows[id];
    }
    return {...current,inner:{...current.inner,windows}};
  }
  const windows: Record<string, W> = {};
  for (const [id, w] of Object.entries(snapshot.windows)) windows[id] = current.inner.windows[id] ?? w;
  return { ...base, ...workspaces, outerTree: snapshot.outerTree, inner: { ...current.inner, tree: snapshot.innerTree, windows } };
}

export function undo<W>(h: HistoryState<W>, current: LayoutCore<W>): { history: HistoryState<W>; layout: LayoutCore<W> } | null {
  const target = h.past[h.past.length - 1];
  if (!target) return null;
  return {
    history: { past: h.past.slice(0, -1), future: [...h.future, snapshotOf(current,target.edit,target.replace)], lastKind: null, lastAt: 0 },
    layout: applySnapshot(current, target),
  };
}

export function redo<W>(h: HistoryState<W>, current: LayoutCore<W>): { history: HistoryState<W>; layout: LayoutCore<W> } | null {
  const target = h.future[h.future.length - 1];
  if (!target) return null;
  return {
    history: { past: [...h.past, snapshotOf(current,target.edit,target.replace)], future: h.future.slice(0, -1), lastKind: null, lastAt: 0 },
    layout: applySnapshot(current, target),
  };
}
