import { t, type StringKey } from "../i18n";
import { extPanelEntries } from "../extensions/manager";
import {
  type ChannelLike, type PanelType, PANEL_LIBRARY, PANEL_LABEL, VIEW_SINGLETONS, SINGLETON_ANNOTATIONS,
  SINGLETON_VARIABLES, SINGLETON_TF, SINGLETON_DATASOURCE, SINGLETON_COMPARE,
} from "../panels/registry";
import { proLibrary } from "../pro/catalog";
import { availableType, devices } from "../pro/signals";
import { instruments, supportsInstrument, type DemoId } from "../telemetry/projects";
import {resolveIcon, type IconName} from "../ui/Icon";
import { catalogEntry, categories, groupPanels, searchNames, type CatalogRow, type Category } from "./panelCatalog";

const tools: [string, IconName, Category, StringKey?][] = [
  [SINGLETON_ANNOTATIONS, "plan", "review"],
  [SINGLETON_VARIABLES, "braces", "signal"],
  [SINGLETON_TF, "frames", "space", "ux.tfAlias"],
  [SINGLETON_DATASOURCE, "info", "message"],
  [SINGLETON_COMPARE, "compare", "review"],
];

export function guideTitle(id: string) {
  if (id !== "extension" && Object.hasOwn(PANEL_LABEL, id)) return PANEL_LABEL[id as PanelType];
  if (tools.some(([tool]) => tool === id)) return VIEW_SINGLETONS[id].title;
}

export interface PanelItem extends CatalogRow {
  icon: IconName;
  type?: PanelType;
  tool?: string;
  extension?: string;
  detail?: string;
}

// One localized list for the dock and command palette. Recommendations only reorder peers.
export function buildPanelLibrary(project: DemoId | undefined, channels: ChannelLike[]): PanelItem[] {
  const preferred = new Set(devices(channels).flatMap(g => g.types));
  const available = instruments.filter(p => {
    if (supportsInstrument(project, p.type)) {
      preferred.add(p.type);
      return true;
    }
    return availableType(p.type);
  });
  const items: PanelItem[] = [...available, ...PANEL_LIBRARY, ...proLibrary]
    .sort((a, b) => Number(preferred.has(b.type)) - Number(preferred.has(a.type)))
    .map(panel => {
      const entry = catalogEntry(panel, PANEL_LABEL[panel.type]);
      return { ...entry, key: panel.type, label: t(entry.title) };
    });
  for (const [tool, icon, group, alias] of tools) {
    const title = VIEW_SINGLETONS[tool].title;
    items.push({key: "tool:" + tool, tool, label: t(title), icon, group,
      keywords: searchNames(title, categories[group], alias)});
  }
  for (const entry of extPanelEntries()) {
    const detail = entry.description ?? entry.ext;
    const group=entry.category&&entry.category!=="pinned"&&Object.hasOwn(categories,entry.category)?entry.category as Category:"extensions";
    items.push({key:"ext:"+entry.type, extension:entry.type, label:entry.title,
      icon:resolveIcon(entry.ext,entry.icon), group,section:group==="robot"?"motion":undefined, detail, keywords:[entry.title,entry.type,detail,searchNames(categories.extensions)].join(" ")});
  }
  // Ctrl+K iterates this flat list directly. Match the unfiltered, unpinned dock.
  return groupPanels(items, [], "").flatMap(({ sections, rows }) =>
    sections.length ? sections.flatMap(section => section.rows) : rows);
}
