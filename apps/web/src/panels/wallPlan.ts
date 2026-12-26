import type { ChannelLike, PanelInstance } from "./registry";

export interface CameraSource {
  key: string;
  topic: string;
  track?: number;
  image?: ChannelLike;
  detected: boolean;
}
// Store topic names, since channel numbers can change on another recording.
// Undefined inherits a layer, an empty string explicitly disables it.
export interface WallLayers {
  enabled?: boolean;
  scene?: string;
  lanes?: string;
}
export interface CameraLayers extends WallLayers {
  calibration?: string;
  frame?: string;
}

function readLayers(value: CameraLayers | undefined): CameraLayers | undefined {
  if (!value || typeof value !== "object") return;
  const layers: CameraLayers = {};
  if (typeof value.enabled === "boolean") layers.enabled = value.enabled;
  for (const k of ["scene","lanes","calibration","frame"] as const) {
    if (typeof value[k] === "string") layers[k] = value[k];
  }
  return layers;
}

export interface WallRow {
  projection?: CameraLayers;
  id: string;
  key: string;
  topic: string;
  alias?: string;
  hidden?: boolean;
}
export interface WallPlan {
  projection?: WallLayers;
  auto: boolean;
  rows: WallRow[];
  primary: boolean;
  grid?: string;
  lead?: string;
  focus?: string;
  solo?: string;
}
export function cameraCatalog(tracks: number[], channels: ChannelLike[], isImage: (c: ChannelLike) => boolean) {
  const sources: CameraSource[] = [];
  const byTrack = new Map<number, ChannelLike>();
  for (const c of channels) {
    if (c.trackId != null && (!byTrack.has(c.trackId) || c.kind === "video")) byTrack.set(c.trackId, c);
  }
  for (const track of tracks) {
    sources.push({ key: "v"+track, topic: byTrack.get(track)?.topic ?? "", track, detected: true });
  }
  for (const image of channels) {
    if (image.kind === "video" || (image.trackId != null && tracks.includes(image.trackId))) continue;
    sources.push({ key: "i"+image.id, topic: image.topic, image, detected: isImage(image) });
  }
  const byKey = new Map(sources.map(c => [c.key,c]));
  const byTopic = new Map<string,CameraSource | null>();
  for (const source of sources) {
    if (source.topic) byTopic.set(source.topic, byTopic.has(source.topic) ? null : source);
  }
  return {sources,byKey,byTopic};
}
export type CameraCatalog = ReturnType<typeof cameraCatalog>;

export function sourceOf(row: WallRow, catalog: CameraCatalog) {
  const exact = catalog.byKey.get(row.key);
  // Track numbers may be reassigned on import. Never silently bind a different topic.
  return exact?.topic === row.topic ? exact : catalog.byTopic.get(row.topic) ?? undefined;
}

function newRow(source: CameraSource, ids: Set<string>): WallRow {
  let id = source.key;
  for (let n=1; ids.has(id); n++) id = source.key+"-"+n;
  ids.add(id);
  return { id, key:source.key, topic:source.topic };
}

export function readWall(win: PanelInstance, catalog: CameraCatalog): WallPlan {
  const settings = win.settings ?? {};
  const saved = settings.wallPlan as Partial<WallPlan> | undefined;
  const legacy = !Array.isArray(saved?.rows);
  const state = legacy ? settings : saved!;
  const rows: WallRow[] = [];
  const ids = new Set<string>(), used = new Set<string>();
  if (!legacy) {
    for (const row of saved!.rows!) {
      if (!row || typeof row.id !== "string" || typeof row.topic !== "string" ||
        typeof row.key !== "string" || ids.has(row.id)) continue;
      const source = sourceOf(row, catalog);
      if (source && used.has(source.key)) continue;
      if (source) used.add(source.key);
      ids.add(row.id);
      rows.push({ projection:readLayers(row.projection), id:row.id, key:source?.key ?? row.key, topic:row.topic,
        alias:typeof row.alias === "string" ? row.alias : undefined, hidden:row.hidden === true });
    }
  }
  const auto = legacy || saved?.auto !== false;
  if (auto) {
    for (const source of catalog.sources) {
      if (!source.detected || used.has(source.key)) continue;
      const row = newRow(source, ids);
      if (legacy && Array.isArray(settings.hidden)) row.hidden = settings.hidden.includes(row.key);
      rows.push(row);
    }
  }
  if (legacy && Array.isArray(settings.order)) {
    const order = settings.order;
    const rank = (r: WallRow) => order.includes(r.key) ? order.indexOf(r.key) : order.length;
    rows.sort((a,b) => rank(a)-rank(b));
  }
  const valid = (v: unknown) => typeof v === "string" && rows.some(r => r.id === v && !r.hidden) ? v : undefined;
  return { rows, auto, projection:readLayers(saved?.projection), grid:typeof state.grid === "string" ? state.grid : "auto", primary: legacy ? settings.arrangement === "primary" : saved?.primary === true,
    focus:valid(state.focus), lead:valid(state.lead), solo:valid(state.solo) };
}

export function visibleWall(plan: WallPlan) {
  const list = plan.rows.filter(r => !r.hidden && (!plan.solo || plan.solo === r.id));
  const focus = plan.primary ? list.find(r => r.id === plan.lead) ?? list[0] : list.find(r => r.id === plan.focus);
  if (focus) list.unshift(...list.splice(list.indexOf(focus),1));
  return { list, focus };
}

export function changeRow(plan: WallPlan, row: WallRow, patch: Partial<Pick<WallRow,"hidden"|"alias"|"projection">>) {
  return { ...plan, rows:plan.rows.map(r => r.id === row.id ? {...r,...patch} : r),
    ...(patch.hidden ? {
      focus:plan.focus === row.id ? undefined : plan.focus,
      solo:plan.solo === row.id ? undefined : plan.solo,
      lead:plan.lead === row.id ? undefined : plan.lead,
    } : {}) };
}

export function swapRows(plan: WallPlan, a: WallRow, b: WallRow) {
  if (a === b) return plan;
  const rows = plan.rows.map(r => r === a ? b : r === b ? a : r);
  const swap = (id?: string) => id === a.id ? b.id : id === b.id ? a.id : id;
  return {...plan,rows,lead:swap(plan.lead),focus:swap(plan.focus),solo:swap(plan.solo)};
}

// A source is decoded at most once per wall. A replacement takes the current position,
// including its visibility and focus. An already visible camera swaps places.
export function bindCamera(plan: WallPlan, source: CameraSource, row?: WallRow): WallPlan {
  const existing = plan.rows.find(r => r.key === source.key && r.topic === source.topic);
  if (row && existing === row) return plan;
  const next = existing ?? newRow(source, new Set(plan.rows.map(r => r.id)));
  if (!row) {
    const rows = plan.rows.filter(r => r !== existing);
    return {...plan, solo:undefined, rows:[...rows,{...next,hidden:false}]};
  }
  const swapped = swapRows(existing ? plan : {...plan,rows:[...plan.rows,next]},row,next);
  return {...swapped, rows:swapped.rows.flatMap(r => {
    if (r === next) return [{...r, hidden:row.hidden}];
    if (r !== row) return [r];
    if (!existing && !plan.auto) return [];
    return [{...r,hidden:existing ? !!existing.hidden : true}];
  })};
}

export function wallQuality(win: PanelInstance) {
  const q = win.settings?.quality;
  return q === "preview" || q === "original" || q === "auto" ? q : win.settings?.originalQuality ? "original" : "auto";
}
export function wallGrid(settings: PanelInstance["settings"], count: number, focused: boolean, primary: boolean) {
  const filmstrip = primary && count > 1 && count <= 7;
  const preset = settings?.grid;
  const fixed = !focused && (preset === "2x2" || preset === "3x2" || preset === "3x3" || preset === "custom");
  const dim = (v: unknown) => typeof v === "number" && Number.isInteger(v) ? Math.min(12,Math.max(1,v)) : 2;
  const cols = fixed ? (preset === "custom" ? dim(settings?.columns) : Number(preset[0])) :
    filmstrip ? count - 1 : focused ? Math.max(3,Math.ceil(Math.sqrt(count+3))) : Math.max(1,Math.ceil(Math.sqrt(count)));
  const rows = fixed ? (preset === "custom" ? dim(settings?.rows) : Number(preset[2])) :
    filmstrip ? 2 : Math.max(1,Math.ceil((count+(focused ? 3 : 0))/cols));
  return {cols,rows,filmstrip,overflow:fixed && count > cols * rows};
}

export function pixelScale(fit: string, w: number, h: number, sourceW: number, sourceH: number) {
  return fit === "none" ? 1 : (fit === "cover" ? Math.max : Math.min)(w/sourceW,h/sourceH);
}

export function cameraLayers(plan: WallPlan, row: WallRow): CameraLayers {
  return {
    enabled: row.projection?.enabled ?? plan.projection?.enabled ?? false,
    scene: row.projection?.scene ?? plan.projection?.scene,
    lanes: row.projection?.lanes ?? plan.projection?.lanes,
    calibration: row.projection?.calibration,
    frame: row.projection?.frame?.trim(),
  };
}

export function toggleWallLayers(plan: WallPlan, enabled: boolean): WallPlan {
  return {
    ...plan, projection: {...plan.projection, enabled},
    rows: plan.rows.map(row => row.projection ? {...row, projection:{...row.projection, enabled:undefined}} : row),
  };
}

export function calibrationChannel(c: ChannelLike) {
  return /camera[_/]?(info|param|calibration)/i.test(c.topic+" "+(c.schemaName ?? ""));
}

// Use the longest shared namespace, excluding transport/type suffixes.
// A tie is ambiguous. A frame ID is checked again on the actual image.
export function suggestCalibration(topic: string, channels: ChannelLike[]) {
  const derived = topic + "/traxis_camera_info";
  if (channels.some(c => c.topic === derived)) return uniqueTopic(channels,derived);
  const path = (s: string) => s.toLowerCase().split("/").filter(Boolean);
  const image = path(topic);
  let best = 0, match: ChannelLike | undefined;
  for (const c of channels) {
    if (c.topic.endsWith("/traxis_camera_info")) continue;
    const parts = path(c.topic);
    let n = 0;
    while (n < parts.length-1 && n < image.length-1 && parts[n] === image[n]) n++;
    if (n < parts.length-1 || !n) continue;
    if (n > best) { best = n; match = c; }
    else if (n === best) match = undefined;
  }
  return match;
}

export function uniqueTopic(channels: ChannelLike[], name?: string) {
  if (!name) return;
  const matches = channels.filter(c => c.topic === name);
  return matches.length === 1 ? matches[0] : undefined;
}
