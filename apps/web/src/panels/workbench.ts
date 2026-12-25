import {channelCandidates, collectIds, defaultOuter, isDeviceScene, isImageChannel, pickRawChannel, pickGpsChannel, pickSceneChannel, SINGLETON_LIVE,
  SINGLETON_SETTINGS, SINGLETON_TIMELINE, SINGLETON_TOPICS, SINGLETON_WORKSPACE,
  type ChannelLike, type PanelInstance, type PanelType, type WorkspaceLayoutV2} from "./registry";
import type {MosaicNode} from "../dock/types";
import {seedSeries} from "../plotSeed";

export type DeskMode = "engineering" | "focus";
type Tree = MosaicNode<string>;

function pair(direction: "row" | "column", a: Tree | undefined, b: Tree | undefined, share: number): Tree | undefined {
  if (!a || !b) return a ?? b;
  return {type:"split", direction, children:[a,b], splitPercentages:[share,100-share]};
}

/** Keep the transport global. A tool dock may take space from the canvas only. */
export function deskTree(mode: DeskMode, width: number, live: boolean, settings = false): Tree {
  let area: Tree = SINGLETON_WORKSPACE;
  if (settings) {
    area = mode === "focus" || width < 850
      ? pair("column", area, SINGLETON_SETTINGS, 64)!
      : pair("row", area, SINGLETON_SETTINGS, Math.max(65,100-Math.round(31500/width)))!;
  } else if (mode === "engineering" && width >= 1000) {
    area = pair("row", SINGLETON_TOPICS, area, Math.max(14,Math.round(22500/width)))!;
  }
  if (live) area = pair("row",area,SINGLETON_LIVE,76)!;
  return pair("column",area,SINGLETON_TIMELINE,85)!;
}

export function workbenchLayout(mode: DeskMode, current: WorkspaceLayoutV2, channels: ChannelLike[], tracks: number[], width: number): WorkspaceLayoutV2 {
  const windows: Record<string, PanelInstance> = {};
  const add = (type: PanelType, bindId: number | null = null, settings?: PanelInstance["settings"]) => {
    const id = mode+"-"+type;
    windows[id] = {id,type,bindId,settings};
    return id;
  };
  const focus = mode === "focus";
  const wall = tracks.length || channels.some(isImageChannel)
    ? add("wall", null, {arrangement:focus?"primary":"grid"}) : undefined;
  const gps = pickGpsChannel(channels);
  if (gps && !(focus && wall)) add("map",gps.id,{mapPrimary:{topic:gps.topic}});
  const scene = pickSceneChannel(channels.filter(c=>c.id!==gps?.id || isDeviceScene(c)));
  const cloud = channels.find(c=>c.id!==scene?.id && /PointCloud/.test(c.schemaName??""));
  if (scene) add("scene3d",scene.id,{sceneChannels:cloud?[scene.id,cloud.id]:[scene.id]});
  const pool = channels.filter(c=>!["video","image","pointcloud"].includes(c.kind??""));
  const series = seedSeries(pool);
  if (pool.length) add("plot",null,series?{series:[{...series,filter:""}]}:undefined);
  const raw = pickRawChannel(pool);
  const log = pool.find(c=>/log|event/i.test(c.topic));
  if (!focus || !wall) {
    if (log) add("log", log.id);
    if (raw) add("raw", raw.id);
    add("diagnostics");
  }
  const compact = width < 700;
  return {...current, ...defaultOuter(), desk:mode,
    outerTree:deskTree(mode,width,collectIds(current.outerTree).has(SINGLETON_LIVE)),
    autoTopics: compact && !focus,
    inner:{version:1,windows,tree:presetTree(mode, windows, compact) ?? null}};
}

function group(list: (string | undefined)[], active: Set<string>): Tree | undefined {
  const tabs = list.filter((id): id is string => !!id);
  return tabs.length < 2 ? tabs[0] : {type:"tabs", tabs, activeTabIndex:Math.max(0, tabs.findIndex(id => active.has(id)))};
}

function presetTree(mode: DeskMode, windows: Record<string,PanelInstance>, compact: boolean, active = new Set<string>()) {
  const id = (type: PanelType) => windows[mode+"-"+type]?.id;
  const wall = id("wall"), space = id("scene3d"), map = id("map"), plot = id("plot");
  const messages = [id("log"),id("raw"),id("diagnostics")];
  if (map && wall && space) messages.push(map);
  else if (map) {
    const detail = group([plot,...messages], active);
    return compact ? pair("column",group([map,wall,space],active),detail,58) :
      pair("row",pair("column",map,detail,69),pair("column",wall,space,53),57);
  }
  if (mode === "focus" && wall) {
    return compact ? pair("column", wall, group([space,plot],active), 58)
      : pair("row", wall, pair("column",space,plot,64), 59);
  }
  return compact ? pair("column",group([space,wall],active),group([plot,...messages],active),56)
    : pair("column",pair("row",space,wall,51),pair("row",plot,group(messages,active),51),58);
}

/** Only reflow untouched preset splits. Never overwrite an edited or imported tree. */
export function fitDesk(layout: WorkspaceLayoutV2, width: number): WorkspaceLayoutV2 {
  const {desk, inner} = layout;
  if (!desk || !inner.tree) return layout;
  const compact = width < 700;
  const active = new Set<string>();
  const visit = (tree: Tree) => {
    if (typeof tree === "string") return;
    if (tree.type === "split") tree.children.forEach(visit);
    else active.add(tree.tabs[tree.activeTabIndex]);
  };
  visit(inner.tree);
  const other = presetTree(desk, inner.windows, !compact, active);
  if (!other || JSON.stringify(other) !== JSON.stringify(inner.tree)) return layout;
  const tree = presetTree(desk, inner.windows, compact, active);
  if (!tree) return layout;
  const outer = collectIds(layout.outerTree);
  const hideTopics = compact && outer.has(SINGLETON_TOPICS);
  const restoreTopics = !compact && layout.autoTopics;
  const simple = desk === "engineering" && outer.has(SINGLETON_WORKSPACE) && outer.has(SINGLETON_TIMELINE) &&
    [...outer].every(id=>[SINGLETON_WORKSPACE,SINGLETON_TOPICS,SINGLETON_TIMELINE,SINGLETON_LIVE].includes(id));
  const adjust = simple && (hideTopics || restoreTopics);
  return {...layout, inner:{...inner,tree},
    outerTree:adjust ? deskTree(desk,width,outer.has(SINGLETON_LIVE)) : layout.outerTree,
    autoTopics:adjust ? hideTopics : layout.autoTopics};
}

/** Older trajectory windows stored null while auto-selecting a scene locally.
 * Migrate that choice once so the field, title and settings agree on reload. */
export function restoreBindings(layout: WorkspaceLayoutV2, channels: ChannelLike[]): WorkspaceLayoutV2 {
  const legacy = Object.values(layout.inner.windows).filter(win =>
    win.type === "trajectory" && win.bindId == null && win.settings?.unbound !== true);
  if (!legacy.length) return layout;
  const channel = channelCandidates("trajectory", channels).find(ch => ch.recommendedPanel === "scene3d");
  if (!channel) return layout;
  const windows = {...layout.inner.windows};
  for (const win of legacy) windows[win.id] = {...win, bindId:channel.id, title:undefined};
  return {...layout,inner:{...layout.inner,windows}};
}
