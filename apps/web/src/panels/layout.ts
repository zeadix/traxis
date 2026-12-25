import { getNodeAtPath, removeAtPath, type MosaicNode, type MosaicPath } from "../dock/tree";

/** Resolve the destination by identity after removal: collapsing a source row changes its path.
 *  拖拽落点现在由 dock 引擎的 applyDrop 统一处理；这里保留给外部落点兜底使用。 */
export function moveBeside(root: MosaicNode<string>, sourcePath: MosaicPath, destinationPath: MosaicPath, position: "top" | "bottom" | "left" | "right"): MosaicNode<string> | null {
  const source = getNodeAtPath(root, sourcePath);
  const destination = getNodeAtPath(root, destinationPath);
  if (!source || !destination || sourcePath.length === 0 || source === destination) return null;
  // 非根的组目标不由本函数处理（组的合并/重排由 dock 引擎承担）
  if (typeof destination !== "string" && destinationPath.length > 0) return null;
  const remaining = removeAtPath(root, sourcePath);
  if (!remaining) return null;
  const target: MosaicNode<string> = destinationPath.length === 0 ? remaining : destination;
  const direction = position === "left" || position === "right" ? "row" : "column";
  const before = position === "left" || position === "top";
  const insert = (node: MosaicNode<string>): MosaicNode<string> => {
    if (node === target) return { type: "split", direction, children: before ? [source, node] : [node, source], splitPercentages: [50, 50] };
    if (typeof node === "string" || node.type === "tabs") return node;
    const at = node.children.indexOf(target);
    if (node.direction === direction && at >= 0) {
      const children = [...node.children];
      const weights = node.splitPercentages ? [...node.splitPercentages] : node.children.map(() => 100 / node.children.length);
      weights[at] /= 2;
      weights.splice(at + (before ? 0 : 1), 0, weights[at]);
      children.splice(at + (before ? 0 : 1), 0, source);
      return { ...node, children, splitPercentages: weights };
    }
    return { ...node, children: node.children.map((child: MosaicNode<string>) => insert(child)) };
  };
  return insert(remaining);
}

export function fixedHeightOf(node: MosaicNode<string>, heights: Record<string, number>): number | null {
  if (typeof node === "string") return heights[node] ?? null;
  if (node.type === "tabs") return heights[node.tabs[node.activeTabIndex]] ?? null;
  const childHeights = node.children.map((child) => fixedHeightOf(child, heights));
  if (node.direction === "row") {
    const fixed = childHeights.filter((height): height is number => height !== null);
    return fixed.length ? Math.max(...fixed) : null;
  }
  if (childHeights.some((height) => height === null)) return null;
  const values = childHeights as number[];
  return values.reduce((sum, height) => sum + height, 0);
}

/** Pixel constraints affect presentation, not the user's saved split ratios. */
export function fitFixedHeights(node: MosaicNode<string>, availableHeight: number, heights: Record<string, number>): MosaicNode<string> {
  if (typeof node === "string" || node.type === "tabs") return node;
  let weights = node.splitPercentages ?? node.children.map(() => 100 / node.children.length);
  if (node.direction === "column" && availableHeight > 0) {
    const locked = node.children.map((child) => fixedHeightOf(child, heights));
    const fixedTotal = locked.reduce<number>((sum, height) => sum + (height ?? 0), 0);
    const flexibleTotal = weights.reduce((sum, weight, index) => sum + (locked[index] === null ? weight : 0), 0);
    const flexibleCount = locked.filter((height) => height === null).length;
    weights = locked.map((height, index) => height !== null ? height / availableHeight * 100
      : Math.max(0, availableHeight - fixedTotal) / availableHeight * 100 * (flexibleTotal > 0 ? weights[index] / flexibleTotal : 1 / flexibleCount));
  }
  return { ...node, splitPercentages: weights, children: node.children.map((child, index) =>
    fitFixedHeights(child, node.direction === "column" ? availableHeight * weights[index] / 100 : availableHeight, heights)) };
}

/** Same depth-first order as MosaicRoot's divider elements. */
export function fixedHeightDividers(node: MosaicNode<string>, heights: Record<string, number>): boolean[] {
  if (typeof node === "string" || node.type === "tabs") return [];
  return node.children.flatMap((child, index) => [
    ...fixedHeightDividers(child, heights),
    ...(index < node.children.length - 1 ? [node.direction === "column" &&
      (fixedHeightOf(child, heights) !== null || fixedHeightOf(node.children[index + 1], heights) !== null)] : []),
  ]);
}
