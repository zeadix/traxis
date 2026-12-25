import { listNamedLayouts, shareLayoutJson, type ChannelLike } from "../panels/registry";
import { t } from "../i18n";
import { portableLayout, resolveLayout, sharedScope, type SavedLayout } from "./portable";
import { seedSeries } from "../plotSeed";
import { safeLayout } from "./validate";

export const userId = (scope:string,name:string) => (scope===sharedScope?"global:":"local:")+name;

export function galleryTitle(id:string, fallback=id) {
  if(id==="drive-review") return t("gallery.driveReview");
  if(id==="minimal-drive") return t("gallery.minimalDrive");
  return fallback;
}

export function downloadLayout(layout:SavedLayout, name:string, channels:ChannelLike[]) {
  const bindingSources = layout.bindingSources ?? portableLayout(layout,channels).bindingSources;
  const portable = {...layout,bindingSources};
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([shareLayoutJson(portable,2)],{type:"application/json"}));
  a.download = name;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
export function valid(l:SavedLayout) {
  if (!safeLayout(l)) throw Error(t("layouts.badFormat"));
  return l;
}
export function unique(scope:string,name:string) {
  const names = new Set(listNamedLayouts(scope).map(e=>e.name));
  let next = name;
  for (let n=2; names.has(next); n++) next = name+" ("+n+")";
  return next;
}

// Establish the same initial Plot series as PlotPanel before the layout becomes
// active. Its first paint must not be mistaken for a user edit to a preset.
export function layoutBindings(saved:SavedLayout, channels:ChannelLike[], tracks:number[]) {
  const resolved = resolveLayout(saved,channels,tracks);
  const plots = Object.values(resolved.inner.windows).filter(w=>w.type==="plot" && !Array.isArray(w.settings?.series));
  if (!plots.length) return resolved;
  const seed = seedSeries(channels.filter(c=>c.kind!=="video" && c.kind!=="image"));
  if (!seed) return resolved;
  const windows = {...resolved.inner.windows};
  for (const win of plots) {
    const series = win.settings?.unbound ? [] : [{filter:"",...seed}];
    windows[win.id]={...win,settings:{...win.settings,series}};
  }
  return {...resolved, inner:{...resolved.inner,windows}};
}
