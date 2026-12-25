import {deviceTitle} from "../pro/recommend";
import { t } from "../i18n";
import { toast } from "../ui/Toast";
import { defaultOuter, getNamedLayout, listNamedLayouts, putNamedLayout, SINGLETON_LAYOUTS,
  SINGLETON_PANELS, SINGLETON_TIMELINE, TEMPLATE_DEFS, SINGLETON_TOPICS, SINGLETON_WORKSPACE, type ChannelLike,
  type WorkspaceLayoutV2 } from "../panels/registry";
import { singleWorkspace } from "../dock/workspaces";
import { projects } from "../layout/projects";
import { galleryTitle, layoutBindings } from "../layout/layoutFiles";
import { fingerprint } from "../layout/workspaceContent";
import { sharedScope } from "../layout/portable";
import { safeLayout } from "../layout/validate";
import { copyName, demoArrangement, demoEntry, demoInner, demoId, demos, type DemoId } from "./projects";

const arrangement = () => demoArrangement(window.innerWidth, window.innerHeight);

export function initialDemoLayout(project: DemoId, channels: ChannelLike[]): WorkspaceLayoutV2 {
  const compact = arrangement();
  const sidebar = window.innerWidth >= 860;
  const width = Math.max(17, Math.min(28, Math.round(26000 / window.innerWidth)));
  return {
    version: 2, ...defaultOuter(), layoutEntry: demoEntry(project, 0),
    inner: demoInner(project, 0, channels, compact),
    outerTree: {
      type: "split", direction: "column", splitPercentages: [82,18],
      children: [
        sidebar ? {
          type: "split", direction: "row", splitPercentages: [width,100-width],
          children: [{ type: "tabs", tabs:[SINGLETON_LAYOUTS,SINGLETON_PANELS,SINGLETON_TOPICS], activeTabIndex:0 }, SINGLETON_WORKSPACE],
        } : SINGLETON_WORKSPACE,
        SINGLETON_TIMELINE,
      ],
    },
  };
}

/** Only untouched presets reflow. User layouts keep their exact splits on another screen. */
export function fitDemo(project: DemoId, channels: ChannelLike[], current: WorkspaceLayoutV2) {
  const index = demos[project].layouts.findIndex((_, i) => current.layoutEntry === demoEntry(project,i));
  if (current.desk || Object.keys(current.extraWorkspaces ?? {}).length || index < 0) return current;
  const base = initialDemoLayout(project,channels);
  const inner = demoInner(project,index,channels,arrangement());
  const sameShape = (a: unknown, b: unknown) => {
    const key = (x:unknown) => JSON.stringify(x, (k,v) => k === "activeTabIndex" || k === "splitPercentages" ? undefined : v);
    return key(a) === key(b);
  };
  // A user closing, splitting or moving a dock must survive a reload. Only
  // switch between the original wide and compact arrangements at a breakpoint.
  const compact = {type:"split",direction:"column",children:[SINGLETON_WORKSPACE,SINGLETON_TIMELINE]};
  const wide = {type:"split",direction:"column",children:[
    {type:"split",direction:"row",children:[{type:"tabs",tabs:[SINGLETON_LAYOUTS,SINGLETON_PANELS,SINGLETON_TOPICS]},SINGLETON_WORKSPACE]},
    SINGLETON_TIMELINE,
  ]};
  const original = sameShape(window.innerWidth < 860 ? wide : compact, current.outerTree);
  return {
    ...current,
    outerTree: original ? base.outerTree : current.outerTree,
    inner: sameShape(inner.tree,current.inner.tree) ? current.inner : inner,
  };
}

export function recommendedLayouts(project: DemoId, channels: ChannelLike[], current: WorkspaceLayoutV2) {
  const base = singleWorkspace(current);
  return demos[project].layouts.map(({title}, index) => {
    const id = demoEntry(project, index);
    const inner = demoInner(project, index, channels, arrangement());
    return { id, name:t(title), saved:{...base, inner, layoutEntry:id} };
  });
}

export function unsavedName(url: string, layout: WorkspaceLayoutV2, channels: ChannelLike[] = [], tracks: number[] = []) {
  if (!layout.layoutEntry?.startsWith("local:")) return;
  const name = layout.layoutEntry.slice(6);
  const original = getNamedLayout(url, name);
  if (original && safeLayout(original)) {
    const {inner} = layoutBindings(original,channels,tracks);
    if (fingerprint(layout) !== fingerprint({...original,inner})) return name;
  }
}

/** Before the first edit in a gallery preview, keep any unique previous work
 * in My layouts. Never replace a named baseline with an unsaved draft. */
export function preserveDraft(url: string, previous: WorkspaceLayoutV2, preview: WorkspaceLayoutV2) {
  if (!safeLayout(previous)) return true;
  const content = fingerprint(previous);
  if (content === fingerprint(preview)) return true;
  const stored = listNamedLayouts(url);
  if (stored.some(item => safeLayout(item.layout) && fingerprint(item.layout) === content)) return true;
  const label = previous.layoutEntry?.startsWith("local:") ? previous.layoutEntry.slice(6) : "";
  const name = copyName([label,t("demo.previous")].filter(Boolean).join(" · "),
    [...stored, ...listNamedLayouts(sharedScope)].map(item => item.name));
  return saveCopy(url, name, {...previous,layoutEntry:"local:"+name});
}

export function exampleName(url: string, entry: string): string | undefined {
  if (entry.startsWith("device:")) {
    const [,profile,...ns]=entry.split(":");
    return deviceTitle(profile)+" · "+ns.join(":");
  }
  if (entry.startsWith("demo:")) {
    const project = demoId(url);
    const preset = project && demos[project].layouts.find((_, i) => demoEntry(project, i) === entry);
    return preset && t(preset.title);
  }
  if (entry.startsWith("project:")) {
    const key = entry.slice(8) as keyof typeof projects;
    if (Object.hasOwn(projects,key)) return t(projects[key].title);
  }
  if (entry.startsWith("template:")) {
    const preset = TEMPLATE_DEFS.find(t=>t.id===entry.slice(9));
    if (preset) return t(preset.nameKey)+(preset.id==="remote"?" · "+t("panel.raw"):"");
  }
  if (entry.startsWith("global:")) return entry.slice(7);
  if (entry.startsWith("gallery:")) return galleryTitle(entry.slice(8));
  if (entry === "auto") return t("demo.autotitle");
}

export function forkExample(url: string, previous: WorkspaceLayoutV2, changed: WorkspaceLayoutV2) {
  const entry = previous.layoutEntry;
  if (!entry || entry !== changed.layoutEntry || previous.desk !== changed.desk) return changed;
  const title = exampleName(url,entry);
  if (!title || fingerprint(previous) === fingerprint(changed)) return changed;
  const existing = [...listNamedLayouts(url), ...listNamedLayouts(sharedScope)].map(item => item.name);
  const name = copyName(title, existing);
  const layoutEntry = "local:" + name;
  // The original is the saved baseline. The workspace autosave holds the editable draft.
  try {
    putNamedLayout(url, name, {...previous, layoutEntry});
    toast(t("demo.created", {name}), "info");
    return {...changed, layoutEntry};
  } catch {
    toast(t("library.storage"), "danger");
    return changed;
  }
}

export function saveCopy(url: string, name: string, layout: WorkspaceLayoutV2) {
  try {
    putNamedLayout(url, name, layout);
    toast(t("demo.saved", {name}), "ok");
    return true;
  } catch {
    toast(t("library.storage"), "danger");
    return false;
  }
}
