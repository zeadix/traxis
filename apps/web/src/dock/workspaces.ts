import type { WorkspaceLayoutV2 as Layout, PanelInstance } from "../panels/registry";
import type { MosaicNode } from "./types";
import { isWorkspaceId } from "./types.ts";
import { findLeafPath, findTabsPathByTab, idsOf, mergeWithLeaf, removeAtPath, setTabActive } from "./tree.ts";

type Tree = MosaicNode<string>;

// Keep the work area intact, including a comparison window or TF inspector.
// Only initial arrangements go through here. Restored docks are user-owned.
export function startDock(mode:"source"|"blank",width:number,area:Tree="workspace"):Tree {
  const panels:Tree={type:"tabs",tabs:["panels","topics"],activeTabIndex:0};
  const pct=width<700 ? 20 : Math.max(15,Math.min(30,Math.round(26400/width)));
  if(mode==="blank"){
    // Leave both libraries open while building the first workspace.
    const wide=width>=1080;
    const sidebar:Tree={type:"split",direction:wide?"row":"column",children:[panels,"layouts"],splitPercentages:[50,50]};
    const share=wide?Math.min(48,pct*2):pct;
    return {type:"split",direction:"row",children:[sidebar,area],splitPercentages:[share,100-share]};
  }
  panels.tabs.push("layouts");
  const row:Tree={type:"split",direction:"row",children:[panels,area],splitPercentages:[pct,100-pct]};
  return {type:"split",direction:"column",children:[row,"timeline"],splitPercentages:[82,18]};
}

// A direct example link reopens the default group on Panels. Do not undo a
// manual split, reorder or closure, or change the selection for a recording.
export function upgradeStartDock(tree:Tree,example=false):Tree {
  if(typeof tree==="string"||tree.type!=="split"||tree.direction!=="column"||
     tree.children.length!==2||tree.children[1]!=="timeline")return tree;
  const row=tree.children[0];
  if(typeof row==="string"||row.type!=="split"||row.direction!=="row"||
     row.children.length!==2||row.children[1]!=="workspace")return tree;
  const tabs=row.children[0];
  if(typeof tabs==="string"||tabs.type!=="tabs"||(!example && tabs.activeTabIndex!==0))return tree;
  const order=tabs.tabs.join(",");
  if(order!=="layouts,panels,topics" && !(example && order==="panels,topics,layouts" && tabs.activeTabIndex!==0))return tree;
  const group:Tree={type:"tabs",tabs:["panels","topics","layouts"],activeTabIndex:0};
  return {...tree,children:[{...row,children:[group,"workspace"]},"timeline"]};
}
export const activeId = (layout:Layout) => layout.activeWorkspace ?? "workspace";
export const workspaceIds = (tree:Tree|null) => [...idsOf(tree)].filter(isWorkspaceId);
export const workspaceTree = (layout:Layout,id:string) =>
  activeId(layout) === id ? layout.inner.tree : layout.extraWorkspaces?.[id] ?? null;

export function removeWindow(tree: Tree, id: string) {
  const tab = findTabsPathByTab(tree,id);
  const path = tab ? [...tab.path,tab.index] : findLeafPath(tree,id);
  return path ? removeAtPath(tree,path) : tree;
}

export function focusWindow(tree:Tree,id:string):Tree {
  const tab = findTabsPathByTab(tree,id);
  return tab ? setTabActive(tree,tab.path,tab.index) ?? tree : tree;
}

// Keep the active tree in inner.tree for existing panel operations and exports.
// All panel ids across workspaces are unique and share one settings dictionary.
export function activateWorkspace(layout:Layout, id:string): Layout {
  const old = activeId(layout);
  if (old===id || !layout.extraWorkspaces || !Object.hasOwn(layout.extraWorkspaces,id)) return layout;
  const extra = {...layout.extraWorkspaces,[old]:layout.inner.tree};
  const tree = extra[id];
  delete extra[id];
  return {...layout,activeWorkspace:id, extraWorkspaces:extra,outerTree:focusWindow(layout.outerTree,id),
    inner:{...layout.inner,tree}};
}

function remap(node:Tree, lookup:(key:string)=>string):Tree {
  if (typeof node === "string") return lookup(node);
  if (node.type === "tabs") return {...node,tabs:node.tabs.map(lookup)};
  return {...node,children:node.children.map(c=>remap(c,lookup))};
}

export function newWorkspace(layout:Layout, anchor:string, duplicate:boolean):Layout {
  const ids = idsOf(layout.outerTree);
  if (!ids.has(anchor) || !isWorkspaceId(anchor)) return layout;
  let n=2;
  while(ids.has("workspace-"+n)) n++;
  const id="workspace-"+n;
  const previous = activeId(layout);
  const windows = {...layout.inner.windows};
  const source = workspaceTree(layout,anchor);
  const tree = duplicate && source ? remap(source,key=>{
    let name = id+"-"+key.replace(/^workspace-\d+-/,"");
    while(Object.hasOwn(windows,name)) name+="-2";
    windows[name] = {...structuredClone(windows[key]),id:name};
    return name;
  }) : null;
  return {...layout,activeWorkspace:id,extraWorkspaces:{...layout.extraWorkspaces,[previous]:layout.inner.tree},
    outerTree:mergeWithLeaf(layout.outerTree,anchor,[id])!,inner:{...layout.inner,tree,windows}};
}

export function updateWorkspace(layout:Layout,id:string,tree:Tree|null):Layout {
  const previous = workspaceTree(layout,id);
  const next = idsOf(tree);
  const windows={...layout.inner.windows};
  for(const k of idsOf(previous)) if(!next.has(k)) delete windows[k];
  return id===activeId(layout)
    ? {...layout,inner:{...layout.inner,windows,tree}}
    : {...layout,inner:{...layout.inner,windows},extraWorkspaces:{...layout.extraWorkspaces,[id]:tree}};
}

// After tab activation or a drag, the active workspace must still be visible.
export function reconcileOuter(layout:Layout, outerTree:Tree, target?:string):Layout {
  const visible:string[]=[];
  const visit=(tree:Tree)=>{
    if(typeof tree==="string"){if(isWorkspaceId(tree))visible.push(tree);}
    else if(tree.type==="tabs")visit(tree.tabs[tree.activeTabIndex]);
    else tree.children.forEach(visit);
  };
  visit(outerTree);
  if(!visible.length)return layout;
  const next= target && visible.includes(target) ? target : visible.includes(activeId(layout)) ? activeId(layout) : visible[0];
  return activateWorkspace({...layout,outerTree},next);
}

export function closeWorkspace(layout:Layout,id:string):Layout {
  const tree=removeWindow(layout.outerTree,id);
  if(!tree || !isWorkspaceId(id) || !workspaceIds(tree).length || tree===layout.outerTree)return layout;
  const next=reconcileOuter(updateWorkspace(layout,id,null),tree);
  const extra={...next.extraWorkspaces};
  delete extra[id];
  if(id==="workspace"){
    const replacement=activeId(next);
    return {...next,activeWorkspace:undefined,extraWorkspaces:Object.keys(extra).length?extra:undefined,
      outerTree:remap(tree,k=>k===replacement?"workspace":k)};
  }
  return {...next,extraWorkspaces:Object.keys(extra).length?extra:undefined};
}

export function singleWorkspace(layout:Layout):Layout {
  if(!layout.extraWorkspaces && activeId(layout)==="workspace") return layout;
  let tree=layout.outerTree;
  for(const key of workspaceIds(tree)) if(key!==activeId(layout)) tree=removeWindow(tree,key) ?? tree;
  const windows:Record<string,PanelInstance>={};
  for(const id of idsOf(layout.inner.tree)) windows[id]=layout.inner.windows[id];
  return {...layout,activeWorkspace:undefined,extraWorkspaces:undefined,inner:{...layout.inner,windows},
    outerTree:remap(tree,k=>k===activeId(layout)?"workspace":k)};
}

// Reopen a utility next to its peers. Never merge a utility with a workspace.
export function revealUtility(tree:Tree,id:string,viewport:number):Tree {
  const ids=idsOf(tree);
  if(ids.has(id))return focusWindow(tree,id);
  if(id==="timeline")return {type:"split",direction:"column",children:[tree,id],splitPercentages:[82,18]};
  const peers=["panels","topics","layouts","settings"];
  if(!peers.includes(id))return {type:"split",direction:"row",children:[tree,id],splitPercentages:[72,28]};
  const peer=peers.find(key=>ids.has(key));
  if(peer)return mergeWithLeaf(tree,peer,[id])!;
  const width=Math.min(55,Math.max(16,Math.round(25800/viewport)));
  const beside=(node:Tree):Tree=>({type:"split",direction:"row",children:[id,node],splitPercentages:[width,100-width]});
  if(typeof tree!=="string" && tree.type==="split" && tree.direction==="column" && tree.children.includes("timeline")){
    const index=tree.children.findIndex(child=>workspaceIds(child).length);
    if(index>=0)return {...tree,children:tree.children.map((child,i)=>i===index?beside(child):child)};
  }
  return beside(tree);
}

// An older viewer allowed the workspace and utility tabs to share a group.
// Preserve its ordering and the surrounding splits, separating only mixed groups.
export function separateWorkspaceTabs(tree:Tree):Tree {
  if(typeof tree==="string")return tree;
  if(tree.type==="split") {
    const children=tree.children.map(separateWorkspaceTabs);
    return children.every((child,i)=>child===tree.children[i])?tree:{...tree,children};
  }
  const spaces=tree.tabs.filter(isWorkspaceId),tools=tree.tabs.filter(id=>!isWorkspaceId(id));
  if(!spaces.length||!tools.length)return tree;
  const part=(tabs:string[]):Tree=>tabs.length===1?tabs[0]:
    {type:"tabs",tabs,activeTabIndex:Math.max(0,tabs.indexOf(tree.tabs[tree.activeTabIndex]))};
  return {type:"split",direction:"row",children:[part(tools),part(spaces)],splitPercentages:[24,76]};
}

// Clamp only for display. Restoring the desktop viewport restores saved ratios.
export function fitSidebarWidth(node:Tree,width:number):Tree {
  if (width<=0 || width>=860 || typeof node==="string" || node.type!=="split") return node;
  if (node.direction==="column") {
    const children=node.children.map(child=>fitSidebarWidth(child,width));
    return children.every((child,i)=>child===node.children[i])?node:{...node,children};
  }
  if (node.children.length!==2) return node;
  const tool=node.children.findIndex(child=>{
    const keys=idsOf(child);
    return [...keys].every(key=>["topics","layouts","panels","settings"].includes(key));
  });
  if(tool<0 || !workspaceIds(node.children[1-tool]).length) return node;
  const pct = node.splitPercentages?.[tool]??50;
  const side=node.children[tool];
  // The panel list has a compact rendering. Reserve room for both a scene
  // and its instrument when a phone switches to landscape.
  const compact=typeof side!=="string" && side.type==="tabs" && side.tabs[side.activeTabIndex]==="panels";
  const minPx=compact ? Math.min(190,Math.max(88,width*.23)) : 190;
  const min = Math.min(56,100*minPx/width);
  if(pct>=min) return node;
  return {...node,splitPercentages:tool===0?[min,100-min]:[100-min,min]};
}
