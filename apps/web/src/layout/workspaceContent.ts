import { type MosaicNode, isWorkspaceId } from "../dock/types.ts";
import { normalizeWeights } from "../dock/tree.ts";
import { activeId, singleWorkspace, workspaceIds, workspaceTree } from "../dock/workspaces.ts";
import type { WorkspaceLayoutV2 } from "../panels/registry";

type Tree = MosaicNode<string>;

// Filter out utility docks. Opening settings or hiding the transport is a viewing
// preference, while splitting two workspaces is a change to the layout itself.
export function workspaceGeometry(node: Tree): Tree | null {
  if (typeof node === "string") return isWorkspaceId(node) ? node : null;
  if (node.type === "tabs") {
    const tabs = node.tabs.filter(isWorkspaceId);
    return tabs.length > 1 ? {type:"tabs", tabs, activeTabIndex: Math.max(0, tabs.indexOf(node.tabs[node.activeTabIndex]))}
      : tabs[0] ?? null;
  }
  const children: Tree[] = [], weights: number[] = [];
  node.children.forEach((child, i) => {
    const subtree = workspaceGeometry(child);
    if (!subtree) return;
    children.push(subtree);
    weights.push(node.splitPercentages?.[i] ?? 1);
  });
  if (children.length < 2) return children[0] ?? null;
  return {type:"split",direction:node.direction,children,splitPercentages:normalizeWeights(weights)};
}

export function fingerprint(layout: WorkspaceLayoutV2) {
  const geometry = layout.extraWorkspaces ? workspaceGeometry(layout.outerTree) : "workspace";
  const workspaces = workspaceIds(geometry).map(id => workspaceTree(layout,id));
  return JSON.stringify([geometry, workspaces, layout.inner.windows],
    (key, value) => key === "activeTabIndex" ? undefined : value);
}

// Restore panel geometry, including inactive tabs, without closing the user's
// source connection, moving utility windows, or importing another playback clock.
export function restoreWorkspaces(current: WorkspaceLayoutV2, saved: WorkspaceLayoutV2): WorkspaceLayoutV2 {
  const base = singleWorkspace(current);
  if (!saved.extraWorkspaces) return {...base, inner:saved.inner};
  const geometry = workspaceGeometry(saved.outerTree) ?? "workspace";
  function replace(tree:Tree): Tree {
    if (typeof tree === "string") return isWorkspaceId(tree) ? geometry : tree;
    if (tree.type === "tabs") return tree.tabs.includes("workspace") ? geometry : tree;
    return {...tree, children:tree.children.map(replace)};
  }
  return {...base, inner:saved.inner, outerTree:replace(base.outerTree),
    activeWorkspace:activeId(saved), extraWorkspaces:saved.extraWorkspaces};
}
