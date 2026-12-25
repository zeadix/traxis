/**
 * 自研轻量停靠布局引擎（替代 react-mosaic）：
 *  - 声明式渲染 N-ary 布局树（叶子绝对定位，百分比与旧库几何一致）；
 *  - Pointer Events 拖拽：窗口标题栏 / 单个 Tab / 整组抓手，位移 >5px 启动，Esc 取消；
 *  - 单源真相：resolveDropTarget 的意图同时驱动磁吸变形预览框、Tab 插入指示线与
 *    松手后的 applyDrop；预览矩形不是几何估计，而是「真做这次落子」后源面板的实际矩形
 *    （simulateDropRect），预览框就是结果本身；
 *  - 拖拽过程不改树（无 0% hide），面板不可能"消失"；
 *  - 外部原生拖拽（面板库 / Topics）复用同一预览并把落点意图写给调用方消费；
 *  - DOM 保留 .mosaic-tile / .mosaic-window-title / .mosaic-tab-button 等既有类名，
 *    6 套皮肤与 30+ 既有 E2E 选择器零迁移。
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { t, type StringKey } from "../i18n";
import { resolveDropTarget } from "./geometry";
import {
  applyDrop,
  getNodeAtPath,
  isSplit,
  isTabs,
  removeAtPath,
  resizeSplit,
  setTabActive,
} from "./tree";
import {
  DRAG_THRESHOLD_PX,
  SPLIT_HANDLE_PX,
  SPLIT_HANDLE_TRIM_PX,
  type DockChangeMeta,
  type DockSnapshot,
  type DragSource,
  type DropIntent,
  type MosaicNode,
  type MosaicPath,
  type Rect,
} from "./types";

// ---------- 对外 contexts（Workspace 的 WindowControls / TabGroupControls 使用） ----------

export interface DockActions {
  remove(path: MosaicPath): void;
}

export const DockContext = createContext<{ mosaicActions: DockActions }>({
  mosaicActions: { remove() {} },
});

export const DockWindowContext = createContext<{ path: MosaicPath }>({ path: [] });

interface DockTileCtx {
  path: MosaicPath;
  inTabs: boolean;
  startWindowDrag(e: ReactPointerEvent): void;
}

const DockDragCtx = createContext<DockTileCtx | null>(null);

// ---------- 布局计算（宿主内的分数矩形） ----------

interface Frac {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface SplitHandle {
  path: MosaicPath;
  index: number;
  dir: "row" | "column";
  /** 手柄沿轴中心在宿主中的绝对分数（0..1） */
  boundaryAbs: number;
  /** 所属 split 在宿主中的绝对分数区间（沿轴）——resize 百分比按它换算 */
  region: Frac;
  locked: boolean;
}

interface TileSpec {
  id: string;
  path: MosaicPath;
  fr: Frac;
}

interface TabsSpec {
  path: MosaicPath;
  fr: Frac;
  tabs: string[];
  activeIndex: number;
}

interface LayoutPlan {
  tiles: TileSpec[];
  tabGroups: TabsSpec[];
  handles: SplitHandle[];
}

function planLayout(node: MosaicNode<string> | null, fr: Frac, path: MosaicPath, plan: LayoutPlan, locked: boolean[]): void {
  if (!node) return;
  if (typeof node !== "object") {
    plan.tiles.push({ id: node, path, fr });
    return;
  }
  if (isTabs(node)) {
    plan.tabGroups.push({ path, fr, tabs: node.tabs, activeIndex: Math.min(node.activeTabIndex, node.tabs.length - 1) });
    return;
  }
  const n = node.children.length;
  const weights = node.splitPercentages && node.splitPercentages.length === n ? node.splitPercentages : Array.from({ length: n }, () => 100 / n);
  let acc = 0;
  node.children.forEach((child, i) => {
    const start = acc;
    const span = weights[i] / 100;
    acc += span;
    const childFr: Frac = node.direction === "row"
      ? { left: fr.left + start * fr.width, top: fr.top, width: span * fr.width, height: fr.height }
      : { left: fr.left, top: fr.top + start * fr.height, width: fr.width, height: span * fr.height };
    planLayout(child, childFr, [...path, i], plan, locked);
    if (i < n - 1) {
      plan.handles.push({
        path,
        index: i,
        dir: node.direction,
        boundaryAbs: start + span,
        region: fr,
        locked: locked[plan.handles.length] === true,
      });
    }
  });
}

const pct = (f: number): string => `${+(f * 100).toFixed(4)}%`;

/** 落点形状的缓存键：目标 + 方位 / 锚点 + 插入位（rect 不参与）。 */
function intentKey(intent: DropIntent): string {
  if (intent.kind === "split") return `split:${intent.targetId}:${intent.position}`;
  if (intent.kind === "root-edge") return `root:${intent.position}`;
  return `merge:${intent.anchorTabId ?? intent.targetId ?? ""}:${intent.index ?? ""}:${intent.reorder ? "r" : ""}`;
}

/** 外部原生拖拽（面板库 / Topics）的模拟源：不在树中的新面板。 */
const EXTERNAL_SOURCE: DragSource = { ids: ["__xv_external__"], originPath: [], kind: "window", label: "" };

/** 本层顶层磁贴的外边距：取第一个叶子 / Tab 组的计算值（空布局按 0）。 */
function measureTileMargin(host: HTMLElement): DockSnapshot["tileMargin"] {
  const el = host.querySelector<HTMLElement>(":scope > .mosaic > .mosaic-root > [data-dock-leaf], :scope > .mosaic > .mosaic-root > [data-dock-tabs]");
  if (!el) return { left: 0, top: 0, right: 0, bottom: 0 };
  const cs = getComputedStyle(el);
  const px = (v: string) => parseFloat(v) || 0;
  return { left: px(cs.marginLeft), top: px(cs.marginTop), right: px(cs.marginRight), bottom: px(cs.marginBottom) };
}

/**
 * 预览矩形 = 「真做这次落子」后源面板在结果布局里的矩形（单源真相的最强形式）。
 * 几何求解器只回答「落在谁旁边 / 哪一侧」；矩形不按「目标现在的矩形对半」去猜——
 * 落子之后目标的矩形可能已经变了（同父重排时兄弟继承、源摘除后祖先折叠 / 兄弟子树
 * 撑满、时间轴的固定高度），这些全都由同一套 applyDrop + fit + planLayout 算出来。
 * 返回 null 表示这次落子是空操作（不显示预览，松手也不改树）。
 */
function simulateDropRect(
  tree: MosaicNode<string> | null,
  source: DragSource,
  intent: DropIntent,
  host: Rect,
  margin: DockSnapshot["tileMargin"],
  fit: ((t: MosaicNode<string>) => MosaicNode<string>) | undefined,
): Rect | null {
  const next = applyDrop(tree, source, intent);
  if (!next || next === tree) return null;
  const plan: LayoutPlan = { tiles: [], tabGroups: [], handles: [] };
  planLayout(fit ? fit(next) : next, { left: 0, top: 0, width: 1, height: 1 }, [], plan, []);
  const id = source.ids[0];
  // 源落子后要么是叶子（分割 / 边缘停靠 / 拖出成独立窗），要么进了某个 Tab 组（合并 / 重排）
  const fr = plan.tabGroups.find((g) => g.tabs.includes(id))?.fr ?? plan.tiles.find((tl) => tl.id === id)?.fr;
  if (!fr) return null;
  // 宿主坐标系（与几何求解器的 rect 同一契约）：磁贴矩形 = 分配区域扣除磁贴外边距
  return {
    x: fr.left * host.width + margin.left,
    y: fr.top * host.height + margin.top,
    width: fr.width * host.width - margin.left - margin.right,
    height: fr.height * host.height - margin.top - margin.bottom,
  };
}

/** 落点语义胶囊文案键（显式映射，避免动态键绕过 i18n 门禁） */
const SIDE_LABEL: Record<string, string> = {
  splitLeft: "dock.splitLeft",
  splitRight: "dock.splitRight",
  splitTop: "dock.splitTop",
  splitBottom: "dock.splitBottom",
  dockLeft: "dock.dockLeft",
  dockRight: "dock.dockRight",
  dockTop: "dock.dockTop",
  dockBottom: "dock.dockBottom",
};

// ---------- 拖拽会话（sessionRef 为真相源；state 只服务渲染） ----------

interface PendingDrag {
  source: DragSource;
  originTabsPath: number[] | null;
  draggedTabIndex: number | null;
  start: { x: number; y: number };
  /** tab 点击（未拖成）时激活 */
  tabActivate?: { path: MosaicPath; index: number };
}

interface ActiveSession {
  source: DragSource;
  originTabsPath: number[] | null;
  draggedTabIndex: number | null;
  snapshot: DockSnapshot;
  intent: DropIntent | null;
  pointer: { x: number; y: number };
}

interface DragUi {
  ids: string[];
  label: string;
  count: number;
  pointer: { x: number; y: number };
  intent: DropIntent | null;
}

export interface DockLayoutProps {
  value: MosaicNode<string> | null;
  onChange: (tree: MosaicNode<string> | null, meta?: DockChangeMeta) => void;
  renderTile: (id: string, path: MosaicPath) => ReactNode;
  className?: string;
  /** 与 fixedHeightDividers 输出同序：锁定的分割线不可拖 */
  lockedDividers?: boolean[];
  /** 外部原生拖拽（面板库 / Topics）预览；意图写入该 ref 供 onDrop 消费 */
  externalDragRef?: MutableRefObject<DropIntent | null>;
  /** 对落子后的树做与渲染时相同的适配（固定高度磁贴的权重适配）；预览模拟用它保证「预览即结果」 */
  fitLayout?: (tree: MosaicNode<string>) => MosaicNode<string>;
  /** 空布局占位文案 */
  emptyHint?: ReactNode;
  /** Tab 组页签标题（缺省 = 窗口 id） */
  renderTabTitle?: (args: { tabKey: string }) => ReactNode;
  /** Tab 组工具条控件（拆出/最大化/关闭分组） */
  renderTabToolbarControls?: (args: { path: MosaicPath; activeId: string }) => ReactNode;
}

export function DockLayout({ value, onChange, renderTile, className, lockedDividers = [], externalDragRef, fitLayout, emptyHint, renderTabTitle, renderTabToolbarControls }: DockLayoutProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const pendingRef = useRef<PendingDrag | null>(null);
  const sessionRef = useRef<ActiveSession | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const extSnapshotRef = useRef<DockSnapshot | null>(null);
  const [dragUi, setDragUi] = useState<DragUi | null>(null);
  const [extIntent, setExtIntent] = useState<DropIntent | null>(null);
  /** 预览模拟缓存（见 withPreviewRect） */
  const simRef = useRef<{ key: string; tree: MosaicNode<string> | null; snapshot: DockSnapshot | null; rect: Rect | null } | null>(null);

  const plan = useMemo<LayoutPlan>(() => {
    const p: LayoutPlan = { tiles: [], tabGroups: [], handles: [] };
    planLayout(value, { left: 0, top: 0, width: 1, height: 1 }, [], p, lockedDividers);
    return p;
  }, [value, lockedDividers]);

  const measureSnapshot = useCallback((): DockSnapshot | null => {
    const host = hostRef.current;
    if (!host) return null;
    const hostRect = host.getBoundingClientRect();
    const leaves: DockSnapshot["leaves"] = [];
    host.querySelectorAll<HTMLElement>("[data-dock-leaf]").forEach((el) => {
      const id = el.getAttribute("data-dock-leaf");
      if (!id) return;
      const rect = el.getBoundingClientRect();
      const toolbar = el.querySelector<HTMLElement>(".mosaic-window-toolbar");
      const body = el.querySelector<HTMLElement>(".mosaic-window-body");
      leaves.push({
        id,
        path: JSON.parse(el.getAttribute("data-dock-path") ?? "[]") as MosaicPath,
        rect,
        toolbarRect: toolbar?.getBoundingClientRect() ?? rect,
        contentRect: body?.getBoundingClientRect() ?? rect,
        inTabs: !!el.closest("[data-dock-tabs]"),
      });
    });
    const tabGroups: DockSnapshot["tabGroups"] = [];
    host.querySelectorAll<HTMLElement>("[data-dock-tabs]").forEach((el) => {
      const bar = el.querySelector<HTMLElement>(".mosaic-tab-bar");
      if (!bar) return;
      const tabs: { id: string; rect: Rect }[] = [];
      el.querySelectorAll<HTMLElement>("[data-dock-tab-id]").forEach((btn) => {
        const tabId = btn.getAttribute("data-dock-tab-id");
        if (tabId) tabs.push({ id: tabId, rect: btn.getBoundingClientRect() });
      });
      tabGroups.push({
        path: JSON.parse(el.getAttribute("data-dock-path") ?? "[]") as MosaicPath,
        rect: el.getBoundingClientRect(),
        barRect: bar.getBoundingClientRect(),
        tabs,
      });
    });
    return { hostRect, leaves, tabGroups, tileMargin: measureTileMargin(host) };
  }, []);

  /**
   * 给几何意图补上「模拟落子结果」的预览矩形（按意图形状 + 当前树缓存，指针在同一落区内
   * 移动不重算）。返回 null = 空操作：不显示预览。
   */
  const withPreviewRect = useCallback((intent: DropIntent | null, source: DragSource, snapshot: DockSnapshot): DropIntent | null => {
    if (!intent) return null;
    const key = intentKey(intent);
    let cache = simRef.current;
    if (!cache || cache.key !== key || cache.tree !== value || cache.snapshot !== snapshot) {
      cache = { key, tree: value, snapshot, rect: simulateDropRect(value, source, intent, snapshot.hostRect, snapshot.tileMargin, fitLayout) };
      simRef.current = cache;
    }
    return cache.rect ? { ...intent, rect: cache.rect } : null;
  }, [fitLayout, value]);

  const endSession = useCallback(() => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    sessionRef.current = null;
    pendingRef.current = null;
    setDragUi(null);
    document.body.classList.remove("xv-dock-dragging");
  }, []);

  const commitDrop = useCallback((source: DragSource, intent: DropIntent) => {
    const next = applyDrop(value, source, intent);
    if (next === value) return;
    onChange(next, { type: "drop", sourcePath: source.originPath, intent });
  }, [onChange, value]);

  const startPending = useCallback((e: ReactPointerEvent, pending: PendingDrag) => {
    if (sessionRef.current || pendingRef.current) return;
    // 阻止文字选择与原生拖拽（选区拖动会触发浏览器 dragstart → pointercancel 抑制后续 pointer 事件，
    // 这正是「第一次拖拽后后续拖拽全部失效」的根因）
    e.preventDefault();
    e.stopPropagation();
    const start = { x: e.clientX, y: e.clientY };
    const pointerId = e.pointerId;
    pendingRef.current = pending;
    const resolveOpts = (s: ActiveSession) => ({
      draggedIds: new Set(s.source.ids),
      originTabsPath: s.originTabsPath,
      draggedTabIndex: s.draggedTabIndex,
    });
    const onMove = (ev: PointerEvent) => {
      // 漏收 pointerup（拖拽中切窗 / 被系统弹窗打断）：同一指针已经没有按键却还在收到 move，
      // 说明松手事件丢了——取消会话。否则之后不按键移动鼠标浮卡还在跟，下一次点击会被当成落子。
      if (ev.pointerId === pointerId && ev.buttons === 0) { endSession(); return; }
      const s = sessionRef.current;
      const pend = pendingRef.current;
      if (s) {
        s.pointer = { x: ev.clientX, y: ev.clientY };
        s.intent = withPreviewRect(resolveDropTarget(s.snapshot, s.pointer, resolveOpts(s)), s.source, s.snapshot);
        setDragUi({ ids: s.source.ids, label: s.source.label, count: s.source.ids.length, pointer: s.pointer, intent: s.intent });
        return;
      }
      if (pend && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > DRAG_THRESHOLD_PX) {
        const snapshot = measureSnapshot();
        if (!snapshot) { endSession(); return; }
        document.body.classList.add("xv-dock-dragging");
        const first = resolveDropTarget(snapshot, { x: ev.clientX, y: ev.clientY }, {
          draggedIds: new Set(pend.source.ids),
          originTabsPath: pend.originTabsPath,
          draggedTabIndex: pend.draggedTabIndex,
        });
        const s2: ActiveSession = {
          source: pend.source,
          originTabsPath: pend.originTabsPath,
          draggedTabIndex: pend.draggedTabIndex,
          snapshot,
          intent: withPreviewRect(first, pend.source, snapshot),
          pointer: { x: ev.clientX, y: ev.clientY },
        };
        sessionRef.current = s2;
        pendingRef.current = null;
        setDragUi({ ids: s2.source.ids, label: s2.source.label, count: s2.source.ids.length, pointer: s2.pointer, intent: s2.intent });
      }
    };
    const onUp = (ev: PointerEvent) => {
      const s = sessionRef.current;
      if (s) {
        const intent = resolveDropTarget(s.snapshot, { x: ev.clientX, y: ev.clientY }, resolveOpts(s));
        if (intent) commitDrop(s.source, intent);
        endSession();
        return;
      }
      const pend = pendingRef.current;
      if (pend?.tabActivate && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) <= DRAG_THRESHOLD_PX) {
        onChange(setTabActive(value, pend.tabActivate.path, pend.tabActivate.index), { type: "tab-active", path: pend.tabActivate.path, index: pend.tabActivate.index });
      }
      endSession();
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && (sessionRef.current || pendingRef.current)) {
        ev.preventDefault();
        endSession();
      }
    };
    const onCancel = () => endSession();
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey, true);
    cleanupRef.current = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [commitDrop, endSession, measureSnapshot, onChange, value, withPreviewRect]);

  // ---- 分割线拖拽调宽 ----
  const onSplitPointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const path = JSON.parse(el.dataset.splitPath ?? "[]") as MosaicPath;
    const index = Number(el.dataset.splitIndex ?? "0");
    const dir = (el.dataset.splitDir as "row" | "column") ?? "row";
    const boundaryAbs = Number(el.dataset.boundaryAbs ?? "0");
    const regionStart = Number(el.dataset.regionStart ?? "0");
    const regionSpan = Number(el.dataset.regionSpan ?? "1");
    if (!el.dataset.splitPath || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const hostBox = hostRef.current?.getBoundingClientRect();
    if (!hostBox) return;
    const axisLen = dir === "row" ? hostBox.width : hostBox.height;
    const startPointer = dir === "row" ? e.clientX : e.clientY;
    const pointerId = e.pointerId;
    // 最近一次呈现出来的树：位置没变（next 还是它）就不触发保存 / 重渲染。
    // 不能拿「按下时的 value」比——拖出去再拖回起点时算出的正是 value，而界面停在上一 move 的位置。
    let last = value;
    const onMove = (ev: PointerEvent) => {
      // 漏收 pointerup：同一指针已经没有按键却还在收到 move → 结束调宽，
      // 否则之后不按键移动鼠标，分割线还会继续跟着走（「不可控制」）。
      if (ev.pointerId === pointerId && ev.buttons === 0) { onUp(); return; }
      const delta = (dir === "row" ? ev.clientX : ev.clientY) - startPointer;
      const newBoundary = boundaryAbs + delta / Math.max(axisLen, 1);
      // local = 边界在父区域中的百分比位置（必须按父区域换算；按子面板自身跨度换算会被
      // 放大约 100/权重 倍）。resizeSplit 收的正是这个「边界位置」——不是某个孩子自身的宽度。
      // 始终以按下时的树 + 指针绝对位移重算：每一步都与指针对齐，不累积漂移。
      const local = (newBoundary - regionStart) / Math.max(regionSpan, 1e-6);
      const next = resizeSplit(value, path, index, local * 100);
      if (next === last) return;
      last = next;
      const node = getNodeAtPath(next, path);
      onChange(next, { type: "resize", path, splitPercentages: isSplit(node) ? node.splitPercentages ?? [] : [] });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.classList.remove("xv-dock-resizing", "xv-dock-resize-ew", "xv-dock-resize-ns");
    };
    document.body.classList.add("xv-dock-resizing", dir === "row" ? "xv-dock-resize-ew" : "xv-dock-resize-ns");
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, [onChange, value]);

  // ---- 外部原生拖拽（面板库 / Topics）：同一套预览与意图 ----
  useEffect(() => {
    if (!externalDragRef) return;
    const isExternal = (e: DragEvent): boolean => {
      const types = e.dataTransfer?.types;
      return !!types && (types.includes("text/x-xv-panel-type") || types.includes("text/x-xv-channel"));
    };
    const onDragOver = (e: DragEvent) => {
      if (!isExternal(e)) return;
      let snap = extSnapshotRef.current;
      if (!snap) {
        snap = measureSnapshot();
        extSnapshotRef.current = snap;
      }
      if (!snap) return;
      const intent = withPreviewRect(resolveDropTarget(snap, { x: e.clientX, y: e.clientY }, { draggedIds: new Set() }), EXTERNAL_SOURCE, snap);
      setExtIntent(intent);
      externalDragRef.current = intent;
    };
    const clear = () => {
      extSnapshotRef.current = null;
      setExtIntent(null);
      window.setTimeout(() => { if (externalDragRef) externalDragRef.current = null; }, 0);
    };
    const onDrop = (e: DragEvent) => { if (isExternal(e)) clear(); };
    const onDragEnd = () => clear();
    document.addEventListener("dragover", onDragOver);
    document.addEventListener("drop", onDrop, true);
    document.addEventListener("dragend", onDragEnd);
    return () => {
      document.removeEventListener("dragover", onDragOver);
      document.removeEventListener("drop", onDrop, true);
      document.removeEventListener("dragend", onDragEnd);
    };
  }, [externalDragRef, measureSnapshot, withPreviewRect]);

  useEffect(() => () => cleanupRef.current?.(), []);

  const activeIntent = dragUi?.intent ?? extIntent;

  const tiles = plan.tiles.map((tl) => {
    const ctx: DockTileCtx = {
      path: tl.path,
      inTabs: false,
      startWindowDrag: (e) => {
        if (e.button !== 0) return;
        const label = hostRef.current?.querySelector<HTMLElement>(`[data-dock-leaf="${CSS.escape(tl.id)}"] .mosaic-window-title`)?.textContent?.trim() ?? tl.id;
        startPending(e, {
          source: { ids: [tl.id], originPath: tl.path, kind: "window", label },
          originTabsPath: null,
          draggedTabIndex: null,
          start: { x: e.clientX, y: e.clientY },
        });
      },
    };
    const dimmed = dragUi?.ids.includes(tl.id) === true;
    return (
      <div
        key={tl.id}
        className={`mosaic-tile${dimmed ? " xv-dock-source-dragging" : ""}`}
        style={{
          left: pct(tl.fr.left), top: pct(tl.fr.top),
          right: pct(1 - tl.fr.left - tl.fr.width), bottom: pct(1 - tl.fr.top - tl.fr.height),
        }}
        data-dock-leaf={tl.id}
        data-dock-path={JSON.stringify(tl.path)}
      >
        <DockWindowContext.Provider value={{ path: tl.path }}>
          <DockDragCtx.Provider value={ctx}>
            {renderTile(tl.id, tl.path)}
          </DockDragCtx.Provider>
        </DockWindowContext.Provider>
      </div>
    );
  });

  const tabGroups = plan.tabGroups.map((g) => {
    const activeId = g.tabs[g.activeIndex];
    const activePath = [...g.path, g.activeIndex];
    const ownDrag = dragUi ? dragUi.ids.length === g.tabs.length && dragUi.ids.every((id) => g.tabs.includes(id)) : false;
    const barCtx: DockTileCtx = {
      path: activePath,
      inTabs: true,
      startWindowDrag: () => { /* 组内容标题栏不可拖（tab 与组抓手承担） */ },
    };
    const activate = (index: number) => {
      onChange(setTabActive(value,g.path,index),{type:"tab-active",path:g.path,index});
      requestAnimationFrame(()=>hostRef.current?.querySelector<HTMLButtonElement>(
        '[data-dock-tab-id="'+CSS.escape(g.tabs[index])+'"]')?.focus());
    };
    const removeTab = (i:number) => {
      onChange(removeAtPath(value,[...g.path,i]),{type:"remove",path:[...g.path,i]});
      const next = g.tabs[i+1] ?? g.tabs[i-1];
      if (next) requestAnimationFrame(()=>hostRef.current?.querySelector<HTMLElement>(
        '[data-dock-tab-id="'+CSS.escape(next)+'"], [data-dock-leaf="'+CSS.escape(next)+'"] button')?.focus());
    };
    const startTabDrag = (e: ReactPointerEvent, index: number) => {
      if (e.button !== 0) return;
      const id = g.tabs[index];
      const label = hostRef.current?.querySelector<HTMLElement>(`[data-dock-tabs] [data-dock-tab-id="${CSS.escape(id)}"]`)?.textContent?.trim() ?? id;
      startPending(e, {
        source: { ids: [id], originPath: [...g.path, index], kind: "tab", label },
        originTabsPath: g.path,
        draggedTabIndex: index,
        start: { x: e.clientX, y: e.clientY },
        tabActivate: { path: g.path, index },
      });
    };
    const startGroupDrag = (e: ReactPointerEvent) => {
      if (e.button !== 0) return;
      startPending(e, {
        source: { ids: [...g.tabs], originPath: g.path, kind: "tabs-group", label: t("dock.tabCount", { count: g.tabs.length }) },
        originTabsPath: null,
        draggedTabIndex: null,
        start: { x: e.clientX, y: e.clientY },
      });
    };
    return (
      <div
        key={`tabs-${g.path.join(".")}`}
        className={`mosaic-tabs-container${ownDrag ? " xv-dock-source-dragging" : ""}`}
        style={{
          left: pct(g.fr.left), top: pct(g.fr.top),
          right: pct(1 - g.fr.left - g.fr.width), bottom: pct(1 - g.fr.top - g.fr.height),
        }}
        data-dock-tabs=""
        data-dock-path={JSON.stringify(g.path)}
      >
        <div className="mosaic-tab-bar">
          <div className="mosaic-tab-bar-tabs">
            {g.tabs.map((id, i) => (
              <div key={id} className="xv-tab-pair">
              <button
                type="button"
                aria-pressed={g.activeIndex===i}
                onClick={e=>{if(e.detail===0)activate(i);}}
                onKeyDown={e=>{
                  if(e.key==="Delete") { e.preventDefault(); removeTab(i); return; }
                  const target=({ArrowLeft:(i+g.tabs.length-1)%g.tabs.length,ArrowRight:(i+1)%g.tabs.length,
                    Home:0,End:g.tabs.length-1} as Record<string,number>)[e.key];
                  if (target!=null) { e.preventDefault(); e.stopPropagation(); activate(target); }
                }}
                className={`mosaic-tab-button${i === g.activeIndex ? " -active" : ""}`}
                data-dock-tab-id={id}
                data-dock-tab-index={i}
                onPointerDown={(e) => startTabDrag(e, i)}
              >
                <span className="mosaic-tab-button-content">
                  {renderTabTitle ? renderTabTitle({ tabKey: id }) : id}
                </span>
              </button>
              <button type="button" className="mosaic-tab-close-button" aria-label={t("win.close")+" "+id}
                title={t("win.close")} onClick={()=>removeTab(i)}/>
              </div>
            ))}
          </div>
          <div className="mosaic-tab-bar-controls">
            <button
              type="button"
              className="mosaic-tab-drag-button"
              title={t("dock.dragGroup")}
              aria-label={t("dock.dragGroup")}
              onPointerDown={startGroupDrag}
            />
            <div className="mosaic-tab-toolbar-controls">
              {renderTabToolbarControls ? renderTabToolbarControls({ path: g.path, activeId }) : null}
            </div>
          </div>
        </div>
        <div className="mosaic-tile">
          <DockWindowContext.Provider value={{ path: activePath }}>
            <DockDragCtx.Provider value={barCtx}>
              {activeId !== undefined ? renderTile(activeId, activePath) : null}
            </DockDragCtx.Provider>
          </DockWindowContext.Provider>
        </div>
      </div>
    );
  });

  const handles = plan.handles.map((h, i) => {
    const row = h.dir === "row";
    const boundaryPct = pct(row ? h.region.left + h.boundaryAbs * h.region.width : h.region.top + h.boundaryAbs * h.region.height);
    // 热区居中于边界，覆盖内层磁贴 4px 外边距 + 1px 边框的整条面板缝。
    // 端点避让：手柄两端落在内部边界（与另一条分割线相接 / 交叉）时各让出 SPLIT_HANDLE_TRIM_PX——
    // 树形布局里任意两条手柄只在「一条的端点落在另一条上」处相接，两端都让出后矩形不再重叠，
    // 否则在交点上按下会抓到另一条线（想拖「A | B」的竖线却抓到了下面的横线）。
    const EDGE = 1e-4;
    const trims = (start: number, span: number): [number, number] =>
      [start > EDGE ? SPLIT_HANDLE_TRIM_PX : 0, start + span < 1 - EDGE ? SPLIT_HANDLE_TRIM_PX : 0];
    const half = SPLIT_HANDLE_PX / 2;
    const style: CSSProperties = row
      ? (() => {
          const [t0, t1] = trims(h.region.top, h.region.height);
          return { left: `calc(${boundaryPct} - ${half}px)`, top: `calc(${pct(h.region.top)} + ${t0}px)`, width: SPLIT_HANDLE_PX, height: `max(0px, calc(${pct(h.region.height)} - ${t0 + t1}px))` };
        })()
      : (() => {
          const [l0, l1] = trims(h.region.left, h.region.width);
          return { top: `calc(${boundaryPct} - ${half}px)`, left: `calc(${pct(h.region.left)} + ${l0}px)`, height: SPLIT_HANDLE_PX, width: `max(0px, calc(${pct(h.region.width)} - ${l0 + l1}px))` };
        })();
    const absBoundary = row ? h.region.left + h.boundaryAbs * h.region.width : h.region.top + h.boundaryAbs * h.region.height;
    const regionStart = row ? h.region.left : h.region.top;
    const regionSpan = row ? h.region.width : h.region.height;
    return (
      <div
        key={`h-${h.path.join(".")}-${i}`}
        className={`mosaic-split ${row ? "-row" : "-column"}${h.locked ? " xv-height-locked" : ""}`}
        style={style}
        data-split-path={JSON.stringify(h.path)}
        data-split-index={h.index}
        data-split-dir={h.dir}
        data-boundary-abs={absBoundary}
        data-region-start={regionStart}
        data-region-span={regionSpan}
        onPointerDown={h.locked ? undefined : onSplitPointerDown}
      >
        <div className="mosaic-split-line" />
      </div>
    );
  });

  const preview = activeIntent ? (() => {
    const r = activeIntent.rect;
    const label = activeIntent.kind === "tab-merge"
      ? t(activeIntent.reorder ? "dock.tabMove" : "dock.mergeTab")
      : t(SIDE_LABEL[activeIntent.kind === "root-edge" ? `dock${activeIntent.position[0].toUpperCase()}${activeIntent.position.slice(1)}` : `split${activeIntent.position[0].toUpperCase()}${activeIntent.position.slice(1)}`] as StringKey);
    return (
      <div
        className={`xv-dock-preview xv-dock-preview--${activeIntent.kind}`}
        style={{ left: r.x, top: r.y, width: r.width, height: r.height }}
        data-dock-preview=""
        data-dock-intent={activeIntent.kind}
        data-dock-position={activeIntent.kind === "tab-merge" ? (activeIntent.reorder ? "reorder" : "center") : activeIntent.position}
      >
        <span className="xv-dock-preview__label">{label}</span>
      </div>
    );
  })() : null;

  const caret = dragUi?.intent?.kind === "tab-merge" && dragUi.intent.caret ? (
    <div
      className="xv-dock-caret"
      style={{ left: dragUi.intent.caret.x, top: dragUi.intent.caret.barRect.y, height: dragUi.intent.caret.barRect.height }}
      data-dock-caret=""
    />
  ) : null;

  const ghost = dragUi
    ? createPortal(
      <div className="xv-dock-ghost" style={{ left: dragUi.pointer.x + 14, top: dragUi.pointer.y + 14 }} data-dock-ghost="">
        <span className="xv-dock-ghost__label">{dragUi.label}</span>
        {dragUi.count > 1 && <span className="xv-dock-ghost__count">{dragUi.count}</span>}
      </div>,
      document.body,
    )
    : null;

  const dockCtx = useMemo(() => ({
    mosaicActions: {
      remove: (path: MosaicPath) => {
        const next = removeAtPath(value, path);
        if (next !== value) onChange(next, { type: "remove", path });
      },
    },
  }), [onChange, value]);

  return (
    <DockContext.Provider value={dockCtx}>
      <div className={`xv-dock ${className ?? ""}`} ref={hostRef}>
        <div className="mosaic">
          <div className="mosaic-root">
            {tiles}
            {tabGroups}
            {handles}
            {preview}
            {caret}
            {!value && <div className="xv-dock-empty">{emptyHint}</div>}
          </div>
        </div>
        {ghost}
      </div>
    </DockContext.Provider>
  );
}

// ---------- DockWindow：窗口 chrome（标题栏拖拽手柄 + 工具条 + 内容） ----------

export function DockWindow({ path, title, className, toolbarControls, children }: {
  path: MosaicPath;
  title: ReactNode;
  className?: string;
  toolbarControls?: ReactNode;
  children?: ReactNode;
}) {
  const drag = useContext(DockDragCtx);
  return (
    <div className={`mosaic-window ${className ?? ""}`} data-dock-window-path={path.join(".")}>
      <div
        className="mosaic-window-toolbar draggable"
        data-dock-title-drag={drag?.inTabs ? "no" : "yes"}
        onPointerDown={drag?.inTabs ? undefined : (e) => {
          if ((e.target as HTMLElement).closest("button")) return; // 按钮照常点击
          drag?.startWindowDrag(e);
        }}
      >
        <div className="mosaic-window-title">{title}</div>
        <div className="mosaic-window-controls">{toolbarControls}</div>
      </div>
      <div className="mosaic-window-body">{children}</div>
    </div>
  );
}

/** 供 WindowControls / TabGroupControls 等取当前窗口路径（旧 MosaicWindowContext 等价物）。 */
export function useDockWindowPath(): MosaicPath {
  return useContext(DockWindowContext).path;
}
