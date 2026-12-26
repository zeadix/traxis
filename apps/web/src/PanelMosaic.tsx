/**
 * PanelMosaic：DockLayout 的薄封装——只保留三件面板层特有的事：
 *  1. 固定高度磁贴（时间轴）的内容量测 + fitFixedHeights 权重适配 + 锁定分割线；
 *  2. 最大化聚焦（纯 CSS 隐藏兄弟磁贴，面板保持挂载，WebGPU/解码状态不丢）；
 *  3. 皮肤切换 / 布局键变化时的量测重建。
 * 拖拽、落点预览、Tab 组全部由 dock/DockLayout 引擎承担。
 */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import type { MutableRefObject } from "react";
import { fitSidebarWidth } from "./dock/workspaces";
import { DockLayout } from "./dock/DockLayout";
import { convertLegacyToNary, setTabActive } from "./dock/tree";
import type { DockChangeMeta, DropIntent, MosaicNode, MosaicPath } from "./dock/types";
import { Button } from "./ui/Button";
import { t } from "./i18n";
import { fitFixedHeights, fixedHeightDividers, fixedHeightOf } from "./panels/layout";
import { useElementSize } from "./useElementSize";

const PanelFocus = createContext<{ path: MosaicPath | null; toggle: (path: MosaicPath) => void }>({ path: null, toggle() {} });

export interface PanelMosaicProps {
  value: MosaicNode<string> | null;
  onChange: (tree: MosaicNode<string> | null, meta?: DockChangeMeta) => void;
  renderTile: (id: string, path: MosaicPath) => ReactNode;
  className?: string;
  renderTabTitle?: (args: { tabKey: string }) => ReactNode;
  renderTabToolbarControls?: (args: { path: MosaicPath; activeId: string }) => ReactNode;
  /** 外部原生拖拽（面板库 / Topics）的落点意图 ref（仅内层工作区传） */
  externalDragRef?: MutableRefObject<DropIntent | null>;
  fixedHeightIds?: string[];
  revealKey?: number;
}

/** Focus is transient presentation state. The saved layout and mounted panels stay intact. */
export function PanelMosaic({ fixedHeightIds = [], revealKey = 0, ...props }: PanelMosaicProps) {
  const [path, setPath] = useState<MosaicPath | null>(null);
  const host = useElementSize<HTMLDivElement>();
  const [heights, setHeights] = useState<Record<string, number>>({});
  const root = useMemo<MosaicNode<string> | null>(() => (props.value ? convertLegacyToNary(props.value) : null), [props.value]);
  // The outer dock owns the fixed transport and responsive utility sidebars.
  // Use the same display geometry for drag previews and committed positions.
  const outer = fixedHeightIds.length > 0;
  const fitLayout = useCallback((tree: MosaicNode<string>) => {
    const sized = outer ? fitSidebarWidth(tree, host.width) : tree;
    // The dock fills its host. The fixed tile measurement already includes
    // its margins and borders, so use the full height for percentage splits.
    return fitFixedHeights(sized, host.height, heights);
  }, [outer,host.width,host.height,heights]);
  const fitted = useMemo(() => root ? fitLayout(root) : null,[root,fitLayout]);
  const treeKey = JSON.stringify(props.value);
  const fixedKey = fixedHeightIds.join(",");
  const lockedDividers = useMemo(() => (fitted ? fixedHeightDividers(fitted, heights) : []), [fitted, heights]);
  useLayoutEffect(() => {
    const element = host.ref.current;
    if (!element || !fixedKey) return;
    const measure = () => {
      const next: Record<string, number> = {};
      for (const frame of element.querySelectorAll<HTMLElement>(":scope > .xv-dock > .mosaic > .mosaic-root .xv-tile-frame[data-fixed-height]")) {
        if (frame.closest(".xv-panel-mosaic") !== element) continue;
        const content = frame.querySelector<HTMLElement>("[data-fixed-height-content]");
        const toolbar = frame.querySelector<HTMLElement>(".mosaic-window-toolbar");
        const tile = frame.closest<HTMLElement>(".mosaic-tile");
        if (!content || !toolbar || !tile || !content.offsetHeight) continue;
        const style = getComputedStyle(tile);
        const group = tile.closest<HTMLElement>(".mosaic-tabs-container");
        const tabBar = group?.querySelector<HTMLElement>(":scope > .mosaic-tab-bar");
        next[frame.dataset.panelKey!] = content.offsetHeight + toolbar.offsetHeight + (tabBar?.offsetHeight ?? 0) +
          parseFloat(style.marginTop) + parseFloat(style.marginBottom) + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
      }
      setHeights((old) => {
        const updated = { ...old, ...next };
        return JSON.stringify(old) === JSON.stringify(updated) ? old : updated;
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const content of element.querySelectorAll("[data-fixed-height-content]")) observer.observe(content);
    const themeObserver = new MutationObserver(measure);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-skin", "data-theme"] });
    return () => { observer.disconnect(); themeObserver.disconnect(); };
  }, [treeKey, fixedKey, host.ref]);
  useLayoutEffect(() => {
    const element = host.ref.current;
    if (!element || !fitted) return;
    const locked = fixedHeightDividers(fitted, heights);
    element.querySelectorAll<HTMLElement>(".xv-fixed-height-tile").forEach((tile) => {
      if (tile.closest(".xv-panel-mosaic") === element) tile.classList.remove("xv-fixed-height-tile");
    });
    element.querySelectorAll<HTMLElement>(":scope > .xv-dock > .mosaic > .mosaic-root > .mosaic-split").forEach((divider, index) => {
      divider.classList.toggle("xv-height-locked", locked[index]);
    });
    for (const frame of element.querySelectorAll<HTMLElement>(":scope > .xv-dock > .mosaic > .mosaic-root .xv-tile-frame[data-fixed-height]")) {
      if (frame.closest(".xv-panel-mosaic") !== element) continue;
      const tile = frame.closest<HTMLElement>(".mosaic-tabs-container") ?? frame.closest<HTMLElement>(".mosaic-tile");
      const allocation = heights[frame.dataset.panelKey!];
      if (tile && allocation) {
        const style = getComputedStyle(tile);
        tile.style.setProperty("--xv-fixed-tile-h", `${allocation - parseFloat(style.marginTop) - parseFloat(style.marginBottom)}px`);
        tile.classList.add("xv-fixed-height-tile");
      }
    }
  }, [fitted, heights, path, host.ref]);
  // A View-menu action must also be able to reveal a tile that was hidden by
  // the temporary maximize state of this Mosaic.
  useEffect(() => setPath(null), [treeKey, revealKey]);
  const toggle = useCallback((next: MosaicPath) => setPath((current) =>
    JSON.stringify(current) === JSON.stringify(next) ? null : next), []);
  useEffect(() => {
    if (path === null) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPath(null);
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [path]);
  return (
    <PanelFocus.Provider value={{ path, toggle }}>
      <div ref={host.ref} className="xv-panel-mosaic">
        <DockLayout
          value={fitted}
          onChange={(tree, meta) => {
            setPath(null);
            if (meta?.type === "tab-active") {
              // 切 tab 只改激活项：按存下来的树算。DockLayout 手里是适配过固定高度的树，
              // 直接提交它会把「落子后还没写回去的比例适配」夹带进这一次提交，撤销历史就多出一条假的拖分栏。
              const next = setTabActive(root, meta.path, meta.index);
              if (next !== root) props.onChange?.(next, meta);
              return;
            }
            if (meta?.type === "resize" && fitted) {
              // 锁定的固定高度分割线不允许被拖宽（几何由 fitFixedHeights 每次重算）
              const splitNode = descendSplit(fitted, meta.path);
              if (splitNode && splitNode.direction === "column") {
                const changed = meta.splitPercentages.map((weight, index) => Math.abs(weight - (splitNode.splitPercentages?.[index] ?? 0)) > 0.001);
                if (changed.some((change, index) => change && fixedHeightOf(splitNode.children[index], heights) !== null)) return;
              }
            }
            props.onChange?.(tree, meta);
          }}
          className={`${props.className ?? ""}${path !== null ? " xv-mosaic-focused" : ""}`}
          lockedDividers={lockedDividers}
          fitLayout={fitLayout}
          externalDragRef={props.externalDragRef}
          renderTabTitle={props.renderTabTitle}
          renderTabToolbarControls={props.renderTabToolbarControls}
          renderTile={(id, tilePath) => (
            <div className="xv-tile-frame" data-panel-key={id} data-panel-path={JSON.stringify(tilePath)} data-fixed-height={fixedHeightIds.includes(id) ? "true" : undefined}
              data-focused={path !== null && path.every((part, index) => tilePath[index] === part)}>
              {props.renderTile(id, tilePath)}
            </div>
          )}
        />
      </div>
    </PanelFocus.Provider>
  );
}

/** 按 path 深入取 split 节点（仅结构路径，全部为 split 分支时有效）。 */
function descendSplit(node: MosaicNode<string> | null, path: MosaicPath): { type: "split"; direction: "row" | "column"; children: MosaicNode<string>[]; splitPercentages?: number[] } | null {
  let cur = node;
  for (const i of path) {
    if (cur && typeof cur === "object" && cur.type === "split") cur = cur.children[i];
    else return null;
  }
  return cur && typeof cur === "object" && cur.type === "split" ? cur : null;
}

export function MaximizePanelButton({ path }: { path: MosaicPath }) {
  const focus = useContext(PanelFocus);
  const active = focus.path !== null && JSON.stringify(focus.path) === JSON.stringify(path);
  return (
    <Button
      variant="ghost" size="sm" icon={active ? "restore" : "maximize"}
      title={t(active ? "win.restore" : "win.maximize")}
      aria-label={t(active ? "win.restore" : "win.maximizeAria")}
      aria-pressed={active}
      onClick={() => focus.toggle(path)}
    >
      {t(active ? "win.restoreShort" : "win.maxShort")}
    </Button>
  );
}
