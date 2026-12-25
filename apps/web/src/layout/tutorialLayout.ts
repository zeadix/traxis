import { idsOf, placeNewPanel } from "../dock/tree";
import { activeId, activateWorkspace, focusWindow, revealUtility, singleWorkspace, workspaceTree } from "../dock/workspaces";
import { applyTemplate, channelCandidates, TEMPLATE_DEFS, type ChannelLike, type WorkspaceLayoutV2 } from "../panels/registry";
import { seedSeries } from "../plotSeed";
import { visibleLeaves } from "../replaySession";
import { recommendedLayouts } from "../telemetry/layouts";
import type { DemoId } from "../telemetry/projects";
import { createPanel } from "./createPanel";
import { PROJECTS, withProjectLayout } from "./layouts";
import type { PanelItem } from "./panelLibrary";
import type { TutorialRequest } from "./tutorialLinks";

function preset(id: string, base: WorkspaceLayoutV2, project: DemoId | undefined, channels: ChannelLike[], tracks: number[]) {
  if (id.startsWith("demo:")) {
    return project && recommendedLayouts(project, channels, base).find(item => item.id === id)?.saved;
  }
  const current = singleWorkspace(base);
  const match = PROJECTS.find(key => "project:" + key === id);
  if (match) return { ...withProjectLayout(match, channels, tracks, current), layoutEntry: id };
  const template = TEMPLATE_DEFS.find(def => "template:" + def.id === id &&
    (def.id === "remote" || !PROJECTS.some(key => key === def.id)));
  if (template) return { ...current, inner: applyTemplate(template, channels, tracks).layout.inner, layoutEntry: id };
}

interface Preview {
  layout: WorkspaceLayoutV2;
  selected?: string;
  unavailable?: boolean;
}

/** Never look up user layouts, extensions or arbitrary window IDs from a URL.
 * Resolve before the first mount, outside edit history and example forking. */
export function tutorialLayout(
  request: TutorialRequest, base: WorkspaceLayoutV2, project: DemoId | undefined,
  channels: ChannelLike[], tracks: number[], library: PanelItem[],
): Preview {
  const layout = request.layout ? preset(request.layout, base, project, channels, tracks) : base;
  if (!layout) return { layout: base, unavailable: true };
  if (request.panel === null) return { layout };
  const item = library.find(p => !p.extension && (p.type === request.panel || p.tool === request.panel));
  if (item?.tool) {
    return { layout: { ...layout, outerTree: revealUtility(layout.outerTree, item.tool, window.innerWidth) } };
  }
  const type = item?.type;
  if (!type || type === "extension") return { layout, unavailable: true };
  for (const workspace of [activeId(layout), ...Object.keys(layout.extraWorkspaces ?? {})]) {
    const tree = workspaceTree(layout, workspace);
    if (!tree) continue;
    const id = [...visibleLeaves(tree), ...idsOf(tree)].find(id => layout.inner.windows[id]?.type === type);
    if (!id) continue;
    const current = activateWorkspace(layout, workspace);
    return {
      layout: { ...current, outerTree: focusWindow(current.outerTree, workspace),
        inner: { ...current.inner, tree: focusWindow(tree, id) } },
      selected: id,
    };
  }
  const panel = createPanel(type, layout.inner, project, channels, tracks);
  if (!panel) return { layout, unavailable: true };
  // A public demo opened from a signal view should show the chart's initial
  // signal. Only seed a newly added table with a decodable JSON channel.
  if (project && type === "table" && panel.bindId == null) {
    const candidates = channelCandidates(type, channels).filter(c => c.encoding === "json");
    panel.bindId = seedSeries(candidates)?.channelId ?? null;
  }
  const tree = placeNewPanel(layout.inner.tree, panel.id, null);
  if (!tree || !idsOf(tree).has(panel.id)) return { layout, unavailable: true };
  return {
    layout: { ...layout, layoutEntry: undefined, inner: {
      ...layout.inner, tree, windows: { ...layout.inner.windows, [panel.id]: panel },
    } },
    selected: panel.id,
  };
}
