import type { MosaicNode } from "../dock/types";
import { isWorkspaceId } from "../dock/types";
import { VIEW_SINGLETONS, PANEL_LABEL } from "../panels/registry";
import type { SavedLayout } from "./portable";

// Validate imported files and saved entries before drawing or applying them.
export function safeLayout(l:SavedLayout) {
  if(l?.version!==2 || !l.inner?.windows || typeof l.inner.windows!=="object" || Array.isArray(l.inner.windows) ||
     !l.outerWindows || typeof l.outerWindows!=="object" || Array.isArray(l.outerWindows) || !l.outerTree)return false;
  const {tree,windows}=l.inner;
  const seen=new Set<string>();
  function leaf(id:string) {
    if(typeof id!=="string"||!Object.hasOwn(windows,id)||seen.has(id))return false;
    seen.add(id);
    return true;
  }
  function check(node:MosaicNode<string>,depth:number):boolean {
    if(typeof node==="string")return leaf(node);
    if(!node||depth>64)return false;
    if(node.type==="tabs")return Array.isArray(node.tabs)&&node.tabs.every(leaf)&&
      Number.isInteger(node.activeTabIndex)&&node.activeTabIndex>=0&&node.activeTabIndex<node.tabs.length;
    const pct=node.splitPercentages;
    return node.type==="split"&&(node.direction==="row"||node.direction==="column")&&
      Array.isArray(node.children)&&node.children.length>0&&node.children.every(c=>check(c,depth+1))&&
      (pct===undefined||Array.isArray(pct)&&pct.length===node.children.length&&pct.every(v=>Number.isFinite(v)&&v>=0));
  }
  {
    const active=l.activeWorkspace??"workspace";
    const extra=l.extraWorkspaces??{};
    if(typeof extra!=="object"||Array.isArray(extra)||!isWorkspaceId(active)||Object.hasOwn(extra,active))return false;
    const expected=new Set([active,...Object.keys(extra)]);
    if(!expected.has("workspace"))return false;
    for(const [id,node] of Object.entries(extra)){
      if(!isWorkspaceId(id) || (node!==null && !check(node,0)))return false;
    }
    const visited=new Set<string>();
    function outer(node:MosaicNode<string>,depth:number,visible:boolean):boolean {
      if(typeof node==="string"){
        if(visited.has(node))return false;
        visited.add(node);
        if(isWorkspaceId(node))return expected.delete(node)&&(node!==active||visible);
        return Object.hasOwn(VIEW_SINGLETONS,node)||/^ext:[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/.test(node);
      }
      if(!node||depth>64)return false;
      if(node.type==="tabs")return Array.isArray(node.tabs)&&Number.isInteger(node.activeTabIndex)&&
        node.activeTabIndex>=0&&node.activeTabIndex<node.tabs.length&&node.tabs.every((id,i)=>
          typeof id==="string"&&isWorkspaceId(id)===isWorkspaceId(node.tabs[0])&&outer(id,depth+1,i===node.activeTabIndex));
      const pct=node.splitPercentages;
      return node.type==="split"&&(node.direction==="row"||node.direction==="column")&&Array.isArray(node.children)&&
        node.children.length>0&&node.children.every(c=>outer(c,depth+1,true))&&
        (pct===undefined||Array.isArray(pct)&&pct.length===node.children.length&&pct.every(v=>Number.isFinite(v)&&v>=0));
    }
    if(!outer(l.outerTree,0,true)||expected.size)return false;
  }
  const sources=l.bindingSources;
  return (tree===null||check(tree,0))&&Object.entries(windows).every(([id,w])=>
    w?.id===id&&(w.settings==null||typeof w.settings==="object"&&!Array.isArray(w.settings))&&Object.hasOwn(PANEL_LABEL,w.type)&&(w.bindId==null||Number.isInteger(w.bindId))&&
    (w.title==null||typeof w.title==="string"))&&
    (sources===undefined||Array.isArray(sources)&&sources.every(c=>Number.isInteger(c?.id)&&typeof c.topic==="string"));
}
