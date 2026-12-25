/**
 * 落点求解器：resolveDropTarget 回答「落在谁旁边 / 哪一侧 / 插到哪个位置」，意图同时驱动
 * 虚线预览、Tab 插入指示线与松手后的 applyDrop 树变换。
 * 它给出的 rect 只是即时的几何估计（目标当前矩形的一半），用作兜底；显示前由
 * DockLayout.simulateDropRect 换成「真做这次落子」后源面板的实际矩形——落子之后目标
 * 的矩形可能已经变了（同父重排、源摘除后兄弟子树撑满、固定高度适配）。
 *
 * 命中优先级（同一面板内自上而下）：
 *   1. Tab 组的 Tab 栏 → tab-merge/reorder（带精确插入指示线）
 *   2. 单窗口标题栏    → tab-merge（合并为标签页）
 *   3. 内容区中心 36%×36% → tab-merge（降低瞄准门槛）
 *   4. 内容区四边就近分区 → split
 * 沟槽（面板间缝隙）12px 吸附最近面板边缘；容器最外缘 18px 带顶层停靠。
 * 拖到自己身上 → null（无预览、无副作用）。
 */
import { isWorkspaceId, CENTER_ZONE, GUTTER_ABSORB_PX, ROOT_EDGE_PX, type DockSnapshot, type DropIntent, type Rect } from "./types.ts";

interface Point {
  x: number;
  y: number;
}

const inset = (r: Rect, px: number): Rect => ({ x: r.x + px, y: r.y + px, width: r.width - px * 2, height: r.height - px * 2 });

function contains(r: Rect, p: Point): boolean {
  return p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
}

function distToRect(r: Rect, p: Point): number {
  const dx = Math.max(r.x - p.x, 0, p.x - (r.x + r.width));
  const dy = Math.max(r.y - p.y, 0, p.y - (r.y + r.height));
  return Math.hypot(dx, dy);
}

/** Tab 栏插入位：按各页签中点划分；caretX = 相邻页签间隙中线（视口坐标）。 */
function tabBarIndex(group: DockSnapshot["tabGroups"][number], p: Point): { index: number; caretX: number | null } {
  const tabs = group.tabs;
  if (tabs.length === 0) return { index: 0, caretX: null };
  let index = tabs.length;
  for (let i = 0; i < tabs.length; i++) {
    if (p.x < tabs[i].rect.x + tabs[i].rect.width / 2) {
      index = i;
      break;
    }
  }
  let caretX: number | null;
  if (index === 0) {
    caretX = tabs[0].rect.x - 2;
  } else if (index === tabs.length) {
    caretX = tabs[tabs.length - 1].rect.x + tabs[tabs.length - 1].rect.width - 2;
  } else {
    caretX = (tabs[index - 1].rect.x + tabs[index - 1].rect.width + tabs[index].rect.x) / 2 - 1;
  }
  return { index, caretX };
}

export interface ResolveOptions {
  /** 被拖拽的窗口 id 集合（自放过滤） */
  draggedIds: Set<string>;
  /** 源 tabs 组路径（拖整组 / 组内 tab 时用于识别「拖回自己组」） */
  originTabsPath?: number[] | null;
  /** 源是组内单 tab 时：它在组内的下标（用于抑制原位重排预览） */
  draggedTabIndex?: number | null;
}

export function resolveDropTarget(snap: DockSnapshot, pointer: Point, opts: ResolveOptions): DropIntent | null {
  const { draggedIds, originTabsPath, draggedTabIndex } = opts;
  const canMerge = (target: string) => [...draggedIds].every(id=>isWorkspaceId(id)===isWorkspaceId(target));
  const host = snap.hostRect;
  // 允许出界 8px 的余量（吸附语义）
  const margin = { x: host.x - 8, y: host.y - 8, width: host.width + 16, height: host.height + 16 };
  if (!contains(margin, pointer)) return null;

  // ---- 1. Tab 组命中 ----
  for (const group of snap.tabGroups) {
    if (!contains(group.rect, pointer)) continue;
    const isOwnGroup = !!originTabsPath && originTabsPath.length === group.path.length && originTabsPath.every((v, i) => v === group.path[i]);
    const anchorTabId = group.tabs.find((t) => !draggedIds.has(t.id))?.id;
    if (anchorTabId === undefined) return null; // 组里全是被拖的 tab
    // 1a. Tab 栏：插入 / 原组重排
    if (contains(group.barRect, pointer)) {
      if (!canMerge(anchorTabId)) return null;
      const { index, caretX } = tabBarIndex(group, pointer);
      const caret = caretX === null ? null : { x: caretX - host.x, barRect: hostToLocal(group.barRect, host) };
      if (isOwnGroup) {
        if (draggedTabIndex !== null && draggedTabIndex !== undefined && (index === draggedTabIndex || index === draggedTabIndex + 1)) {
          return null; // 原位重排：无预览、无副作用
        }
        return { kind: "tab-merge", anchorTabId, index, reorder: true, rect: hostToLocal(group.rect, host), caret };
      }
      return { kind: "tab-merge", anchorTabId, index, rect: hostToLocal(group.rect, host), caret };
    }
    if (isOwnGroup) return null;
    // 1b. 组内容区：中心合并 / 四边旁拆（目标身份 = 组内第一个非拖拽 tab）
    const content = inset(group.rect, 2);
    if (!contains(content, pointer)) return null; // 组边缘缝隙 → 不解析
    const nx = (pointer.x - content.x) / content.width;
    const ny = (pointer.y - content.y) / content.height;
    const dl = nx, dr = 1 - nx, dt = ny, db = 1 - ny;
    if (dl > CENTER_ZONE && dr > CENTER_ZONE && dt > CENTER_ZONE && db > CENTER_ZONE) {
      if (!canMerge(anchorTabId)) return null;
      return { kind: "tab-merge", anchorTabId, rect: hostToLocal(group.rect, host) };
    }
    const side = Math.min(dl, dr, dt, db);
    const position: "left" | "right" | "top" | "bottom" = side === dl ? "left" : side === dr ? "right" : side === dt ? "top" : "bottom";
    return { kind: "split", targetId: anchorTabId, position, rect: splitRect(group.rect, position, host) };
  }

  // ---- 2. 单窗口叶子命中 ----
  for (const leaf of snap.leaves) {
    if (!contains(leaf.rect, pointer)) continue;
    if (draggedIds.has(leaf.id)) return null; // 自放
    // 2a. 标题栏 → 合并 Tab
    if (contains(leaf.toolbarRect, pointer)) {
      if (!canMerge(leaf.id)) return null;
      return { kind: "tab-merge", targetId: leaf.id, rect: hostToLocal(leaf.rect, host) };
    }
    // 2b. 内容区：中心合并 / 四边梯形分割
    const content = leaf.contentRect;
    if (contains(content, pointer)) {
      const nx = (pointer.x - content.x) / content.width;
      const ny = (pointer.y - content.y) / content.height;
      const dl = nx, dr = 1 - nx, dt = ny, db = 1 - ny;
      if (dl > CENTER_ZONE && dr > CENTER_ZONE && dt > CENTER_ZONE && db > CENTER_ZONE) {
        if (!canMerge(leaf.id)) return null;
        return { kind: "tab-merge", targetId: leaf.id, rect: hostToLocal(leaf.rect, host) };
      }
      const side = Math.min(dl, dr, dt, db);
      const position: "left" | "right" | "top" | "bottom" = side === dl ? "left" : side === dr ? "right" : side === dt ? "top" : "bottom";
      return { kind: "split", targetId: leaf.id, position, rect: splitRect(leaf.rect, position, host) };
    }
    // 2c. tile 内非内容区（边框带）：按内容区最近边解析为分割（保留边缘落点容差）
    const side2 = nearestSide(leaf.contentRect, pointer);
    return { kind: "split", targetId: leaf.id, position: side2, rect: splitRect(leaf.rect, side2, host) };
  }

  // ---- 3. 沟槽吸附：12px 内最近面板边缘（保留旧「越界 5px 仍落旁边」的容差语义） ----
  let best: { leaf: DockSnapshot["leaves"][number]; dist: number } | null = null;
  for (const leaf of snap.leaves) {
    const d = distToRect(leaf.rect, pointer);
    if (d <= GUTTER_ABSORB_PX && (best === null || d < best.dist)) best = { leaf, dist: d };
  }
  if (best) {
    const side = nearestSide(best.leaf.rect, pointer);
    return { kind: "split", targetId: best.leaf.id, position: side, rect: splitRect(best.leaf.rect, side, host) };
  }

  // ---- 4. 容器外缘停靠带 ----
  const clamped = clampToHost(host, pointer);
  const band = Math.min(ROOT_EDGE_PX, Math.max(host.width, host.height) * 0.08);
  const dl = clamped.x - host.x, dr = host.x + host.width - clamped.x;
  const dt = clamped.y - host.y, db = host.y + host.height - clamped.y;
  const m = Math.min(dl, dr, dt, db);
  if (m <= band) {
    const position = m === dl ? "left" : m === dr ? "right" : m === dt ? "top" : "bottom";
    return { kind: "root-edge", position, rect: rootRect(host, position) };
  }
  return null;
}

function nearestSide(r: Rect, p: Point): "top" | "bottom" | "left" | "right" {
  const dl = Math.abs(p.x - r.x);
  const dr = Math.abs(r.x + r.width - p.x);
  const dt = Math.abs(p.y - r.y);
  const db = Math.abs(r.y + r.height - p.y);
  const m = Math.min(dl, dr, dt, db);
  return m === dl ? "left" : m === dr ? "right" : m === dt ? "top" : "bottom";
}

function clampToHost(host: Rect, p: Point): Point {
  return {
    x: Math.max(host.x, Math.min(host.x + host.width, p.x)),
    y: Math.max(host.y, Math.min(host.y + host.height, p.y)),
  };
}

/** 分割的几何估计：目标当前矩形的一半（宿主坐标）。仅作兜底，显示前被模拟结果替换。 */
function splitRect(leafRect: Rect, position: "top" | "bottom" | "left" | "right", host: Rect): Rect {
  const local = hostToLocal(leafRect, host);
  return position === "left" ? { ...local, width: local.width / 2 }
    : position === "right" ? { ...local, x: local.x + local.width / 2, width: local.width / 2 }
      : position === "top" ? { ...local, height: local.height / 2 }
        : { ...local, y: local.y + local.height / 2, height: local.height / 2 };
}

/** 边缘停靠的几何估计：宿主的半区（宿主坐标）。仅作兜底。 */
function rootRect(host: Rect, position: "top" | "bottom" | "left" | "right"): Rect {
  if (position === "left") return { x: 0, y: 0, width: host.width / 2, height: host.height };
  if (position === "right") return { x: host.width / 2, y: 0, width: host.width / 2, height: host.height };
  if (position === "top") return { x: 0, y: 0, width: host.width, height: host.height / 2 };
  return { x: 0, y: host.height / 2, width: host.width, height: host.height / 2 };
}

function hostToLocal(r: Rect, host: Rect): Rect {
  return { x: r.x - host.x, y: r.y - host.y, width: r.width, height: r.height };
}
