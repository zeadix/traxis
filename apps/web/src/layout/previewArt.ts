import type { MosaicNode, Rect } from "../dock/types";

export interface PreviewPanel extends Rect {
  id: string;
  tabs: string[];
  active: number;
}

// Preview the saved ratios rather than measuring a live workspace. The units are
// viewBox coordinates so the thumbnail follows the saved split proportions.
export function previewPanels(tree: MosaicNode<string> | null): PreviewPanel[] {
  const panels: PreviewPanel[] = [];
  function visit(node: MosaicNode<string>, x: number, y: number, width: number, height: number) {
    if (width <= 0 || height <= 0) return;
    if (typeof node === "string" || node.type === "tabs") {
      const tabs = typeof node === "string" ? [node] : node.tabs;
      const active = typeof node === "string" ? 0 : node.activeTabIndex;
      if (tabs[active]) panels.push({ id: tabs[active], tabs, active, x, y, width, height });
      return;
    }
    let start = 0;
    node.children.forEach((child, i) => {
      const fraction = (node.splitPercentages?.[i] ?? 100 / node.children.length) / 100;
      if (node.direction === "row") visit(child, x + width * start, y, width * fraction, height);
      else visit(child, x, y + height * start, width, height * fraction);
      start += fraction;
    });
  }
  if (tree) visit(tree, 0, 0, 300, 155);
  return panels;
}
