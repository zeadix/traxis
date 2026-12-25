/**
 * 停靠布局纯函数树引擎。
 *
 * 设计不变量（与旧 react-mosaic 的根本差异）：
 *  - 拖拽过程**绝不修改树**（旧库在 dragstart 就把被拖节点隐藏成 0% 并持久化，
 *    异常路径下面板就此"消失"）；这里只在松手瞬间做一次原子变换。
 *  - `applyDrop` 出口统一走 `normalizeTree` + 叶子 id 集合守恒校验：
 *    变换前后叶子集合必须完全相等，任何非法/自放/找不到目标的操作原样返回原树。
 */
import { isWorkspaceId } from "./types.ts";
import type { DragSource, DropIntent, DropPosition, LayoutNode, MosaicNode, MosaicPath, SplitDirection, SplitNode, TabsNode } from "./types";
export type { MosaicNode, MosaicPath } from "./types";

export function isSplit<T>(n: LayoutNode<T> | null | undefined): n is SplitNode<T> {
  return !!n && typeof n === "object" && (n as SplitNode<T>).type === "split";
}
export function isTabs<T>(n: LayoutNode<T> | null | undefined): n is TabsNode<T> {
  return !!n && typeof n === "object" && (n as TabsNode<T>).type === "tabs";
}

/** 读取路径处节点；越界返回 null。 */
export function getNodeAtPath<T extends string>(node: LayoutNode<T> | null, path: MosaicPath): LayoutNode<T> | null {
  let cur = node;
  for (const i of path) {
    if (isSplit(cur)) {
      cur = cur.children[i] ?? null;
    } else if (isTabs(cur)) {
      cur = cur.tabs[i] ?? null;
    } else {
      return null;
    }
  }
  return cur;
}

/** 树中全部叶子 id。 */
export function idsOf<T extends string>(node: LayoutNode<T> | null, out: Set<T> = new Set()): Set<T> {
  if (!node) return out;
  if (!isSplit(node) && !isTabs(node)) {
    out.add(node);
  } else if (isSplit(node)) {
    for (const c of node.children) idsOf(c, out);
  } else {
    for (const t of node.tabs) idsOf(t, out);
  }
  return out;
}

/** 叶子 id → 路径（不在 tabs 内的叶子才有意义；tabs 内的叶子用 findTabsPathByTab）。 */
export function findLeafPath<T extends string>(node: LayoutNode<T> | null, id: T, path: MosaicPath = []): MosaicPath | null {
  if (!node) return null;
  if (!isSplit(node) && !isTabs(node)) return node === id ? path : null;
  if (isSplit(node)) {
    for (let i = 0; i < node.children.length; i++) {
      const hit = findLeafPath(node.children[i], id, [...path, i]);
      if (hit) return hit;
    }
  }
  return null; // tabs 容器不是 split 插入的目标（insertBesideId 已 climb 处理）
}

/** 包含 tabId 的 tabs 组路径与组内下标。 */
export function findTabsPathByTab<T extends string>(node: LayoutNode<T> | null, tabId: T, path: MosaicPath = []): { path: MosaicPath; index: number } | null {
  if (!node) return null;
  if (!isSplit(node) && !isTabs(node)) return null;
  if (isSplit(node)) {
    for (let i = 0; i < node.children.length; i++) {
      const hit = findTabsPathByTab(node.children[i], tabId, [...path, i]);
      if (hit) return hit;
    }
    return null;
  }
  const idx = node.tabs.indexOf(tabId);
  return idx >= 0 ? { path, index: idx } : null;
}

/**
 * 删除路径处节点并向上折叠：父 split 只剩一个孩子 → 由孩子顶替；
 * 父 tabs 只剩一个 tab → 还原成叶子。根被删返回 null。
 */
export function removeAtPath<T extends string>(node: LayoutNode<T> | null, path: MosaicPath): LayoutNode<T> | null {
  if (!node || path.length === 0) return null;
  const [i, ...rest] = path;
  if (isSplit(node)) {
    const children = node.children.slice();
    const child = children[i];
    if (child === undefined) return node;
    if (rest.length === 0) {
      children.splice(i, 1);
      if (children.length === 0) return null;
      if (children.length === 1) return children[0];
      return { ...node, children, splitPercentages: normalizeWeights(dropWeightAt(node.splitPercentages, i, children.length)) };
    }
    children[i] = removeAtPath(child, rest) as LayoutNode<T>;
    if (children[i] === null) return removeAtPath({ ...node, children }, [i]);
    return { ...node, children };
  }
  if (isTabs(node)) {
    const tabs = node.tabs.slice();
    const tab = tabs[i];
    if (tab === undefined) return node;
    if (rest.length === 0) {
      tabs.splice(i, 1);
      if (tabs.length === 0) return null;
      if (tabs.length === 1) return tabs[0];
      // 激活跟随：删的是活动页签 → 同位的下一个顶上；删的是活动页签之前的 → 活动页签左移一位
      const activeTabIndex = node.activeTabIndex > i ? node.activeTabIndex - 1 : Math.min(node.activeTabIndex, tabs.length - 1);
      return { type: "tabs", tabs, activeTabIndex };
    }
    return node; // tabs 的孩子是叶子，不会再深入
  }
  return node;
}

/** 从权重数组里删掉第 i 项并归一到 100；无权重时返回 undefined（渲染按均分）。 */
function dropWeightAt(weights: number[] | undefined, i: number, len: number): number[] | undefined {
  if (!weights || weights.length !== len + 1) return undefined;
  const w = weights.slice();
  w.splice(i, 1);
  return normalizeWeights(w);
}

/** 权重归一（和 = 100，保留 3 位小数）；空/非正返回 undefined。 */
export function normalizeWeights(weights: number[] | undefined): number[] | undefined {
  if (!weights || weights.length === 0) return undefined;
  const total = weights.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return undefined;
  return weights.map((w) => Math.round((w / total) * 100000) / 1000);
}

const equalWeights = (n: number): number[] | undefined => (n <= 1 ? undefined : Array.from({ length: n }, () => 100 / n));

/** 取 split 节点的权重；缺失或长度不符时按均分补齐。 */
function weightsOf(node: SplitNode<string>): number[] {
  const n = node.children.length;
  return node.splitPercentages && node.splitPercentages.length === n ? node.splitPercentages.slice() : Array.from({ length: n }, () => 100 / n);
}

/**
 * 归一化：压平同向嵌套 split、回收单孩子 split / 单 tab tabs、空节点、权重归一。
 * 这是从根上杜绝「0% 隐身面板」的一道闸。全程几何保持：被压平孩子的孙辈按
 * 「孩子在父节点的份额 × 孙辈在孩子的权重」折算，归一化不会让任何面板跳 size。
 */
export function normalizeTree<T extends string>(node: LayoutNode<T> | null): LayoutNode<T> | null {
  if (!node) return node;
  if (isTabs(node)) {
    if (node.tabs.length === 1) return normalizeTree(node.tabs[0]);
    return { type: "tabs", tabs: node.tabs.map((t) => normalizeTree(t) as T), activeTabIndex: Math.min(node.activeTabIndex, node.tabs.length - 1) };
  }
  if (!isSplit(node)) return node; // 叶子
  const ownRaw = node.splitPercentages;
  const own = ownRaw && ownRaw.length === node.children.length ? normalizeWeights(ownRaw) : undefined;
  const flat: LayoutNode<T>[] = [];
  const flatWeights: number[] = [];
  node.children.forEach((raw, i) => {
    const c = normalizeTree(raw);
    if (!c) return;
    const share = own ? own[i] : 100 / node.children.length;
    if (isSplit(c) && c.direction === node.direction) {
      const innerRaw = c.splitPercentages;
      const inner = innerRaw && innerRaw.length === c.children.length ? normalizeWeights(innerRaw) : undefined;
      c.children.forEach((g, j) => {
        flat.push(g);
        flatWeights.push((share * (inner ? inner[j] : 100 / c.children.length)) / 100);
      });
    } else {
      flat.push(c);
      flatWeights.push(share);
    }
  });
  if (flat.length === 0) return null;
  if (flat.length === 1) return flat[0];
  return { type: "split", direction: node.direction, children: flat, splitPercentages: normalizeWeights(flatWeights) };
}

/** 把 source 从树中摘除（窗口路径 / 组内单 tab / 整个 tabs 组）。外部新面板不在树中：原样返回。 */
function removeSource(tree: LayoutNode<string> | null, source: DragSource): LayoutNode<string> | null {
  const all = idsOf(tree);
  if (!source.ids.some((id) => all.has(id))) return tree; // 外部拖入的新面板：不删
  return removeAtPath(tree, source.originPath);
}

/** 在 destPath（叶子或 tabs 组）旁边插入：同向直接插入减半权重，异向 50/50 包裹；根叶子直接包裹。 */
function insertBesidePath(tree: LayoutNode<string> | null, destPath: MosaicPath, source: LayoutNode<string>, position: DropPosition): LayoutNode<string> | null {
  const direction: SplitDirection = position === "left" || position === "right" ? "row" : "column";
  const before = position === "left" || position === "top";
  if (destPath.length === 0) return wrapLeaf(tree as LayoutNode<string>, source, position); // 根叶子
  const parentPath = destPath.slice(0, -1);
  const parent = getNodeAtPath(tree, parentPath);
  if (!isSplit(parent)) return tree;
  const idx = destPath[destPath.length - 1];
  const children = parent.children.slice();
  const dest = children[idx];
  if (dest === undefined) return tree;
  if (parent.direction === direction) {
    // 同向：目标权重减半后插入相邻位
    const weights = parent.splitPercentages && parent.splitPercentages.length === children.length
      ? parent.splitPercentages.slice()
      : (equalWeights(children.length) ?? [100]);
    const half = (weights[idx] ?? 100 / children.length) / 2;
    weights[idx] = half;
    const at = before ? idx : idx + 1;
    weights.splice(at, 0, half);
    children.splice(at, 0, source);
    return replaceAtPath(tree, parentPath, { ...parent, children, splitPercentages: normalizeWeights(weights) });
  }
  children[idx] = wrapLeaf(dest, source, position);
  return replaceAtPath(tree, parentPath, { ...parent, children });
}

/** 在 destId 所在位置旁边插入；destId 身处 tabs 组内时爬升到组旁边插入。 */
export function insertBesideId(tree: LayoutNode<string> | null, destId: string, source: LayoutNode<string>, position: DropPosition): LayoutNode<string> | null {
  const tabsHit = findTabsPathByTab(tree, destId);
  const destPath = tabsHit ? tabsHit.path : findLeafPath(tree, destId);
  if (!destPath) return tree;
  return insertBesidePath(tree, destPath, source, position);
}

/** 树里第一个叶子（深度优先、靠前的分支优先）；tab 组取第一个 tab。 */
export function firstLeafId<T extends string>(node: LayoutNode<T> | null | undefined): T | null {
  if (node === null || node === undefined) return null;
  if (typeof node === "string") return node;
  const first = isTabs(node) ? node.tabs[0] : node.children[0];
  return first === undefined ? null : firstLeafId(first);
}

/**
 * 在 destId 旁边插入，并把目标原来的份额按 `share : 1 - share` 分给「新节点 : 目标」
 * （insertBesideId 固定对半；菜单开面板要 65/35 这种别的比例）。
 * 同向的父 split 里有多列时只动相邻的这一对，别人的份额不变；找不到目标原样返回。
 */
export function insertBesideShare(tree: LayoutNode<string> | null, destId: string, source: LayoutNode<string>, position: DropPosition, share: number): LayoutNode<string> | null {
  const out = insertBesideId(tree, destId, source, position);
  if (!out || out === tree) return out;
  const sourceId = typeof source === "string" ? source : isTabs(source) ? source.tabs[0] : firstLeafId(source);
  const path = sourceId === null ? null : findLeafPath(out, sourceId);
  if (!path || path.length === 0) return out;
  const parentPath = path.slice(0, -1);
  const parent = getNodeAtPath(out, parentPath);
  if (!isSplit(parent)) return out;
  const i = path[path.length - 1];
  const j = i + (position === "right" || position === "bottom" ? -1 : 1);
  if (j < 0 || j >= parent.children.length) return out;
  const n = parent.children.length;
  const weights = parent.splitPercentages && parent.splitPercentages.length === n ? (normalizeWeights(parent.splitPercentages) as number[]) : (equalWeights(n) as number[]);
  const total = weights[i] + weights[j];
  weights[i] = total * share;
  weights[j] = total * (1 - share);
  return replaceAtPath(out, parentPath, { ...parent, splitPercentages: normalizeWeights(weights) });
}

function containsId(node: LayoutNode<string> | null, id: string): boolean {
  return idsOf(node).has(id);
}

/** 用一个 50/50 split 包住叶子与 source（before = source 在前）。 */
function wrapLeaf(leaf: LayoutNode<string>, source: LayoutNode<string>, position: DropPosition): SplitNode<string> {
  const direction: SplitDirection = position === "left" || position === "right" ? "row" : "column";
  const before = position === "left" || position === "top";
  return { type: "split", direction, children: before ? [source, leaf] : [leaf, source], splitPercentages: [50, 50] };
}

/** 把 source 并入 anchorTabId 所在 Tab 组（index 缺省追加到末尾），并激活新 Tab。 */
export function mergeIntoTabsAt(tree: LayoutNode<string> | null, anchorTabId: string, sourceIds: string[], index?: number): LayoutNode<string> | null {
  const walk = (node: LayoutNode<string> | null): LayoutNode<string> | null => {
    if (!node) return null;
    if (!isSplit(node) && !isTabs(node)) return node;
    if (isTabs(node)) {
      const at = node.tabs.indexOf(anchorTabId);
      if (at < 0) return node;
      const tabs = node.tabs.slice();
      const at2 = index === undefined ? tabs.length : Math.max(0, Math.min(index, tabs.length));
      tabs.splice(at2, 0, ...sourceIds);
      return { type: "tabs", tabs, activeTabIndex: at2 };
    }
    return { ...node, children: node.children.map((c) => walk(c) as LayoutNode<string>) };
  };
  return walk(tree);
}

/** 把叶子升级为与 source 组成的新 Tab 组（激活新 Tab）。 */
export function mergeWithLeaf(tree: LayoutNode<string> | null, destId: string, sourceIds: string[]): LayoutNode<string> | null {
  const walk = (node: LayoutNode<string> | null): LayoutNode<string> | null => {
    if (!node) return null;
    if (!isSplit(node) && !isTabs(node)) return node === destId ? { type: "tabs", tabs: [node, ...sourceIds], activeTabIndex: 1 } : node;
    if (isTabs(node)) {
      const at = node.tabs.indexOf(destId);
      if (at < 0) return node;
      const tabs = node.tabs.slice();
      tabs.splice(at + 1, 0, ...sourceIds);
      return { type: "tabs", tabs, activeTabIndex: at + 1 };
    }
    return { ...node, children: node.children.map((c) => walk(c) as LayoutNode<string>) };
  };
  return walk(tree);
}

/** 组内 Tab 重排：纯数组移动，不解体组；返回 null 表示无需变化。 */
export function reorderTabInGroup(tree: LayoutNode<string> | null, tabsPath: MosaicPath, fromIndex: number, toIndex: number): LayoutNode<string> | null {
  const node = getNodeAtPath(tree, tabsPath);
  if (!isTabs(node)) return null;
  const n = node.tabs.length;
  if (fromIndex < 0 || fromIndex >= n) return null;
  const to = Math.max(0, Math.min(toIndex, n - 1));
  if (to === fromIndex || to === fromIndex + 1) return null; // 原位
  const tabs = node.tabs.slice();
  const [moved] = tabs.splice(fromIndex, 1);
  tabs.splice(to > fromIndex ? to - 1 : to, 0, moved);
  // 激活跟随被移动的 tab；其余 tab 的激活位平移
  let active = node.activeTabIndex;
  if (active === fromIndex) active = to > fromIndex ? to - 1 : to;
  else if (fromIndex < active && active <= to - (to > fromIndex ? 1 : 0)) active -= 1;
  else if (to <= active && active < fromIndex) active += 1;
  return replaceAtPath(tree, tabsPath, { type: "tabs", tabs, activeTabIndex: Math.max(0, Math.min(active, n - 1)) });
}

/** 供外部拖入（面板库 / Topics）按预览意图插入新面板；意图非法时返回 null（调用方走兜底）。 */
export function insertNodeAtIntent(tree: LayoutNode<string> | null, id: string, intent: DropIntent): LayoutNode<string> | null {
  const source: DragSource = { ids: [id], originPath: [], kind: "window", label: id };
  const next = applyDrop(tree, source, intent);
  return next === tree ? null : next;
}

/** 顶层边缘停靠：整棵树与 source 组成新的 split；同向则追加并均分。 */
export function rootEdgeWrap(tree: LayoutNode<string> | null, source: LayoutNode<string>, position: DropPosition): LayoutNode<string> {
  const direction: SplitDirection = position === "left" || position === "right" ? "row" : "column";
  const before = position === "left" || position === "top";
  if (!tree) return source;
  if (isSplit(tree) && tree.direction === direction) {
    const n = tree.children.length + 1;
    const children = before ? [source, ...tree.children] : [...tree.children, source];
    return { type: "split", direction, children, splitPercentages: normalizeWeights(Array.from({ length: n }, () => 100 / n)) };
  }
  return { type: "split", direction, children: before ? [source, tree] : [tree, source], splitPercentages: [50, 50] };
}

/** 源（窗口 / 整组）与目标是同一个 split 的直接孩子时，返回目标在父节点中的下标；否则 null。 */
function siblingTargetIndex(tree: LayoutNode<string> | null, source: DragSource, targetId: string): number | null {
  if (source.originPath.length === 0 || source.kind === "tab") return null;
  const parent = getNodeAtPath(tree, source.originPath.slice(0, -1));
  if (!isSplit(parent)) return null;
  const idx = parent.children.findIndex((c) => c === targetId || (isTabs(c) && c.tabs.includes(targetId)));
  return idx >= 0 && idx !== source.originPath[source.originPath.length - 1] ? idx : null;
}

/**
 * 源与目标是同一个 split 的直接孩子时的落位——不「摘除再插入」，直接在父节点内重排，
 * 松手后的矩形与拖拽时的预览严格相等（摘除会让兄弟重新配平：目标的矩形先变了再对半，
 * 预览与结果就对不上）：
 *  - 平行落位（方位沿父节点方向）：被拖孩子与目标平分「目标原矩形」，其余兄弟保持原尺寸；
 *    源腾出的空间由源原位朝目标一侧的紧邻孩子继承（紧邻恰好是目标时由目标继承）。
 *    源已经是目标在该侧的紧邻 → 无操作。
 *  - 垂直落位：目标与源包成新的子 split，子 split 保持目标原权重；腾出的空间给源一侧
 *    离源最近的兄弟（目标的矩形因此不动），没有这样的兄弟时由子 split 自己吞并。
 * 返回原树表示无操作。
 */
function dropInParent(tree: LayoutNode<string> | null, source: DragSource, sourceNode: LayoutNode<string>, targetIdx: number, position: DropPosition): LayoutNode<string> | null {
  const parentPath = source.originPath.slice(0, -1);
  const parent = getNodeAtPath(tree, parentPath);
  if (!isSplit(parent)) return tree;
  const s = source.originPath[source.originPath.length - 1];
  const t = targetIdx;
  const weights = weightsOf(parent);
  const horizontal = position === "left" || position === "right";
  const before = position === "left" || position === "top";
  const w = weights.slice();
  const nodes = parent.children.slice();
  const order = parent.children.map((_, i) => i).filter((i) => i !== s);
  if (horizontal === (parent.direction === "row")) {
    if (before ? s === t - 1 : s === t + 1) return tree;
    order.splice(order.indexOf(t) + (before ? 0 : 1), 0, s);
    w[s] = weights[t] / 2;
    w[t] = weights[t] / 2;
    w[s + (t > s ? 1 : -1)] += weights[s];
  } else {
    nodes[t] = { type: "split", direction: horizontal ? "row" : "column", children: before ? [sourceNode, nodes[t]] : [nodes[t], sourceNode], splitPercentages: [50, 50] };
    const heirs = order.filter((i) => i !== t && (s < t ? i < t : i > t));
    w[heirs.length ? (s < t ? Math.max(...heirs) : Math.min(...heirs)) : t] += weights[s];
  }
  return replaceAtPath(tree, parentPath, {
    type: "split",
    direction: parent.direction,
    children: order.map((i) => nodes[i]),
    splitPercentages: normalizeWeights(order.map((i) => w[i])),
  });
}

/**
 * 拖放落树：先摘除源，再按意图放置，出口 normalize + 叶子守恒校验。
 * 任何一步不成立（自放、目标随删除消失、找不到锚）都原样返回原树。
 */
export function applyDrop(tree: LayoutNode<string> | null, source: DragSource, intent: DropIntent): LayoutNode<string> | null {
  // 守恒目标 = 原树全部叶子 ∪ 拖拽源 id（外部新面板允许新增；原叶一个都不能少）
  const before = idsOf(tree);
  const expected = new Set([...before, ...source.ids]);
  const stripped = removeSource(tree, source);
  if (intent.kind === "root-edge") {
    const source_ = sourceToNode(source);
    if (!source_) return tree;
    const next = normalizeTree(rootEdgeWrap(stripped, source_, intent.position));
    return sameIds(expected, idsOf(next)) ? next : tree;
  }
  // 自放/目标随源删除的守卫
  if (intent.kind === "split") {
    if (source.ids.includes(intent.targetId)) return tree;
    const source_ = sourceToNode(source);
    if (!source_) return tree;
    // 源与目标是同一个 split 的直接孩子：在父节点内落位（松手矩形 = 预览矩形，见 dropInParent）
    const siblingIdx = siblingTargetIndex(tree, source, intent.targetId);
    const placed = siblingIdx === null
      ? insertBesideId(stripped, intent.targetId, source_, intent.position)
      : dropInParent(tree, source, source_, siblingIdx, intent.position);
    if (placed === tree) return tree;
    const next = normalizeTree(placed);
    return sameIds(expected, idsOf(next)) ? next : tree;
  }
  // tab-merge / reorder
  const destination = intent.targetId ?? intent.anchorTabId;
  if (destination && source.ids.some(id => isWorkspaceId(id)!==isWorkspaceId(destination))) return tree;
  if (intent.reorder) {
    // 组内重排：直接在原组内做数组移动（先摘除会让单 tab 组解体、锚点丢失）
    const tabsPath = source.originPath.slice(0, -1);
    const fromIndex = source.originPath[source.originPath.length - 1];
    const next = reorderTabInGroup(tree, tabsPath, fromIndex, intent.index ?? 0);
    return next ?? tree;
  }
  if (intent.anchorTabId !== undefined) {
    if (source.ids.includes(intent.anchorTabId)) return tree;
    // 组内 Tab 拖回自己组的内容区：它本来就在这个组里，无操作（原位/换位由 reorder 分支处理）
    if (!intent.reorder && intent.index === undefined && source.kind === "tab") {
      const own = findTabsPathByTab(tree, intent.anchorTabId);
      const group = source.originPath.slice(0, -1);
      if (own && own.path.length === group.length && own.path.every((v, i) => v === group[i])) return tree;
    }
    const source_ = sourceToNode(source);
    if (!source_) return tree;
    const merged = mergeIntoTabsAt(stripped, intent.anchorTabId, source.ids, intent.index);
    const next = normalizeTree(merged);
    return sameIds(expected, idsOf(next)) ? next : tree;
  }
  if (intent.targetId !== undefined) {
    if (source.ids.includes(intent.targetId)) return tree;
    const source_ = sourceToNode(source);
    if (!source_) return tree;
    // 目标叶子可能已随源删除而消失（极端自嵌套）：消失则放弃
    if (!containsId(stripped, intent.targetId)) return tree;
    const next = normalizeTree(mergeWithLeaf(stripped, intent.targetId, source.ids));
    return sameIds(expected, idsOf(next)) ? next : tree;
  }
  return tree;
}

/** 拖拽源还原成可插入的节点：单窗口 = 叶子；整组 = tabs 节点。 */
function sourceToNode(source: DragSource): LayoutNode<string> | null {
  if (source.ids.length === 0) return null;
  if (source.ids.length === 1) return source.ids[0];
  return { type: "tabs", tabs: source.ids, activeTabIndex: 0 };
}

function sameIds(a: Set<unknown>, b: Set<unknown>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

/** 分割线拖拽时每个孩子的最小占比（%），防止把邻居压没。 */
const MIN_SPLIT_PERCENT = 4;

/**
 * 分割线拖拽：把 path 处 split 的第 index 条边界移到 boundary——**边界在父区域中的百分比位置**
 * （= 前 index+1 个孩子的累计宽度），与调用方按指针位置算出的边界位置同一语义。
 * 这条边界只能在「前面兄弟之和 + 下限」与「100 − 后面兄弟之和 − 下限」之间移动，
 * 边界两侧之外的兄弟权重不动；位置没变时原样返回同一棵树（零位移的 move 不触发保存）。
 *
 * 回归背景：旧实现的参数是「第 index 个孩子自身的宽度」，且三子节点分支把可分配空间
 * 算成了「其它兄弟之和」。于是第 2 根及以后的分割线只要触发一次 move（哪怕位移为 0）
 * 就会跳成极端（实测 62.67% / 4%）——用户报告的「一拖就突然变成很大」。
 */
export function resizeSplit<T extends string>(tree: LayoutNode<T> | null, path: MosaicPath, index: number, boundary: number): LayoutNode<T> | null {
  const node = getNodeAtPath(tree, path);
  if (!isSplit(node)) return tree;
  const n = node.children.length;
  if (index < 0 || index >= n - 1) return tree;
  const raw = node.splitPercentages;
  const weights: number[] = raw && raw.length === n ? (normalizeWeights(raw) as number[]) : (equalWeights(n) as number[]);
  const original = weights.slice();
  const before = weights.slice(0, index).reduce((a, b) => a + b, 0);
  const after = weights.slice(index + 2).reduce((a, b) => a + b, 0);
  // 边界两侧的可分配空间（这两个孩子的权重之和）。连两个下限都放不下时这条边界不动——
  // 否则夹紧区间会反转，把邻居压成 0%（面板消失）。
  const room = 100 - before - after;
  if (room < 2 * MIN_SPLIT_PERCENT) return tree;
  const at = Math.min(Math.max(boundary, before + MIN_SPLIT_PERCENT), before + room - MIN_SPLIT_PERCENT);
  weights[index] = at - before;
  weights[index + 1] = 100 - after - at;
  const next = normalizeWeights(weights);
  if (!next || next.every((w, i) => Math.abs(w - original[i]) < 1e-9)) return tree; // 位移 0：原样返回，不触发保存
  return replaceAtPath(tree, path, { ...node, splitPercentages: next });
}

function replaceAtPath<T>(tree: LayoutNode<T> | null, path: MosaicPath, repl: LayoutNode<T>): LayoutNode<T> | null {
  if (path.length === 0) return repl;
  if (!isSplit(tree) && !isTabs(tree)) return tree;
  const [i, ...rest] = path;
  if (isSplit(tree)) {
    const children = tree.children.slice();
    const child = children[i];
    if (child === undefined) return tree;
    children[i] = replaceAtPath(child, rest, repl) as LayoutNode<T>;
    return { ...tree, children };
  }
  return tree;
}

/** 激活 tabs 组的某个 tab（点击切换，随布局持久化）。 */
export function setTabActive<T extends string>(tree: LayoutNode<T> | null, path: MosaicPath, index: number): LayoutNode<T> | null {
  const node = getNodeAtPath(tree, path);
  if (!isTabs(node)) return tree;
  const clamped = Math.max(0, Math.min(index, node.tabs.length - 1));
  if (node.activeTabIndex === clamped) return tree;
  return replaceAtPath(tree, path, { ...node, activeTabIndex: clamped });
}

/** 兼容旧 v6 二叉树（{first, second, direction}）→ n-ary。 */
export function convertLegacyToNary(node: unknown): MosaicNode<string> {
  if (!node || typeof node !== "object") return String(node ?? "");
  const n = node as { type?: string; first?: unknown; second?: unknown; direction?: string; children?: unknown[]; tabs?: unknown[]; splitPercentages?: number[]; activeTabIndex?: number };
  if (typeof n.first !== "undefined" && typeof n.second !== "undefined") {
    const direction = n.direction === "column" ? "column" : "row";
    return { type: "split", direction, children: [convertLegacyToNary(n.first), convertLegacyToNary(n.second)], splitPercentages: [50, 50] };
  }
  if (Array.isArray(n.children)) {
    return { type: "split", direction: n.direction === "column" ? "column" : "row", children: n.children.map(convertLegacyToNary), splitPercentages: n.splitPercentages };
  }
  if (Array.isArray(n.tabs)) {
    return { type: "tabs", tabs: n.tabs.map((x) => convertLegacyToNary(x) as string), activeTabIndex: n.activeTabIndex ?? 0 };
  }
  return String(node);
}

// ---- 菜单开面板的落点（Workspace.addPanel 用；规则见 placeNewPanel）----

/** 第一个叶子窄于这个宽度就不再往它旁边挤新面板（35% 不到 180px，画不出一张图） */
const MIN_ANCHOR_PX = 520;
/** 换地方贴时新面板想争取到的宽度；最多对半分 */
const WANT_PX = 300;

/**
 * 菜单开的新面板落在内层的什么位置（纯函数：窗格尺寸由调用方量好传进来）。
 *
 * 默认贴在第一个叶子右边、占它 35%——Foxglove 语义：与现有面板局部分裂，而不是根级追加
 * （根级 column 均分会把每一行挤扁，老面板内容全部被裁出可视区）。
 * 但第一个叶子已经不够宽时改贴当前最宽的窗格，新面板至少争取 300px（最多对半分）：
 * 否则连开几个面板会把它挤到几十像素，新旧面板都没法用（实时源下开 Plot 曾因此画不出图）。
 */
export function placeNewPanel(root: MosaicNode<string> | null | undefined, id: string, sizes: Map<string, { w: number; h: number }> | null): LayoutNode<string> | null {
  if (root === null || root === undefined) return id;
  const tree = root as LayoutNode<string>;
  if (typeof tree === "string") return { type: "split", direction: "row", children: [tree, id], splitPercentages: [65, 35] };
  const first = firstLeafId(tree);
  if (first === null) return tree;
  const place = (target: string, share: number) => {
    const beside = insertBesideShare(tree, target, id, "right", share);
    return beside && idsOf(beside).has(id) ? beside : null;
  };
  const firstW = sizes?.get(first)?.w;
  // 第一个叶子够宽（或量不到尺寸）：原规则
  if (firstW === undefined || firstW >= MIN_ANCHOR_PX) return place(first, 0.35);
  // 第一个叶子已经很窄：贴当前最宽的窗格（一样宽的取靠前的；最宽的就是它自己时对半分）
  let target = first;
  let widest = -1;
  for (const [key, s] of sizes ?? []) {
    if (s.w > widest) {
      widest = s.w;
      target = key;
    }
  }
  return place(target, Math.min(0.5, Math.max(0.35, WANT_PX / Math.max(1, widest)))) ?? place(first, 0.35) ?? tree;
}
