import type { DataSource } from "../datasource";
import type { StringKey } from "../i18n";
import { tfChannelIds, type ChannelLike } from "../panels/registry";
import { calibrationChannel, suggestCalibration } from "../panels/wallPlan";
import { parseCameraCalibration, projectBox, projectPoint, type CameraCalib } from "./camera";
import { INSTANCE_STRIDE, parseSceneUpdate } from "./parse";

type Entity = NonNullable<Parameters<typeof parseSceneUpdate>[0]["entities"]>[number];
type FrameTree = Record<string, { parent: string; mat4: number[] }>;
type Scene = ReturnType<typeof parseSceneUpdate>;
type Groups = Map<string, Pick<Scene, "meshes" | "lines">>;
interface Cache {
  scenes: Map<string, Groups>;
  calibrations: Map<string, CameraCalib>;
  transforms: Map<string, FrameTree>;
}
const sources = new WeakMap<DataSource, Cache>();

// Evict successful reads by insertion order. Never cache a missing lazy block.
function cached<T>(map: Map<string,T>, key: string, limit: number, read: () => T): T {
  const previous = map.get(key);
  if (previous) return previous;
  const value = read();
  if (map.size >= limit) map.delete(map.keys().next().value!);
  map.set(key,value);
  return value;
}

function message<T>(ds:DataSource, id:number, ns:number, map:Map<string,T>, limit:number, decode:(bytes:Uint8Array)=>T) {
  const stamp = ds.latest_log_time?.(id,ns) ?? ns;
  if (stamp > ns || stamp < 0) throw Error();
  return cached(map,id+"@"+stamp,limit,()=>{
    const bytes = ds.raw_message_bytes?.(id,ns) ??
      Uint8Array.from(atob(JSON.parse(ds.raw_message(id,ns)).base64), c=>c.charCodeAt(0));
    return decode(bytes);
  });
}

function decodeScene(bytes: Uint8Array): Groups {
  const update = JSON.parse(new TextDecoder().decode(bytes));
  if (!Array.isArray(update.entities)) throw Error();
  const frames = new Map<string,Entity[]>();
  for (const entity of update.entities as Entity[]) {
    const extra = entity.id && (entity.spheres?.length || entity.cylinders?.length || entity.arrows?.length);
    if (!entity.cubes?.length && !entity.lines?.length && !extra) continue;
    const id = entity.frame_id ?? "";
    const group = frames.get(id) ?? [];
    group.push({id:entity.id, cubes:entity.cubes, lines:entity.lines,
      ...extra && {spheres:entity.spheres,cylinders:entity.cylinders,arrows:entity.arrows}});
    frames.set(id,group);
  }
  const groups: Groups = new Map();
  for (const [frame,entities] of frames) {
    const {meshes,lines} = parseSceneUpdate({entities});
    groups.set(frame,{meshes,lines});
  }
  return groups;
}

// A snapshot can contain a disconnected forest. Sharing the same numeric
// origin in the snapshot is insufficient to establish a transform.
function root(tree: FrameTree, frame:string) {
  const seen = new Set<string>();
  while (frame && !seen.has(frame)) {
    seen.add(frame);
    const node = tree[frame];
    if (!node || node.mat4?.length!==16 || !node.mat4.every(Number.isFinite)) break;
    if (node.parent === "") return frame;
    frame = node.parent;
  }
  throw Error();
}

// Both input poses are column-major frame -> fixed. Compose inverse(camera)
// with source once per frame group and pass row-major extrinsics to projectPoint.
function relativePose(tree:FrameTree, source:string, camera:string) {
  if (root(tree,source)!==root(tree,camera)) throw Error();
  const a=tree[source].mat4, b=tree[camera].mat4;
  const out=[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1];
  for(let row=0;row<3;row++) for(let col=0;col<4;col++) {
    for(let k=0;k<3;k++) out[row*4+col]+=b[row*4+k]*(a[col*4+k]-(col===3?b[12+k]:0));
  }
  return out;
}

interface Line { x1:number; y1:number; x2:number; y2:number; c:string }
interface Box { x:number; y:number; w:number; h:number; c:string; channel:number; id?:string }
export interface Projection {
  boxes: Box[];
  lines: Line[];
  calib: CameraCalib | null;
  topic?: string;
  warning?: StringKey;
}

function color(data:Float32Array,i:number) {
  return "rgb("+[data[i],data[i+1],data[i+2]].map(v=>Math.round(v*255)).join(",")+")";
}

function append(out:Projection, calib:CameraCalib, {meshes,lines}:Pick<Scene,"meshes"|"lines">, channel:number, lanesOnly:boolean) {
  if (!lanesOnly) for (const shape of ["cube","sphere","cylinder","cone"] as const) {
    const mesh = meshes[shape];
    for (const set of [mesh.opaque,mesh.transparent]) {
      for (let i=0; i<set.count; i++) {
        const offset = i*INSTANCE_STRIDE;
        const box = projectBox(calib,set.vertexData,offset,shape);
        if (!box) continue;
        const {edges,...rect} = box;
        const c = color(set.vertexData,offset+15);
        out.boxes.push({...rect,c,channel,id:set.entityIds?.[i]});
        for (const edge of edges) out.lines.push({...edge,c});
      }
    }
  }
  const ln = lines.vertexData;
  for (let i=0; i+1<lines.vertexCount; i+=2) {
    const o = i*7;
    const a = projectPoint(calib,[ln[o],ln[o+1],ln[o+2]]);
    const b = projectPoint(calib,[ln[o+7],ln[o+8],ln[o+9]]);
    // SVG clips crossing segments at the image boundary.
    if (![a.u,a.v,b.u,b.v].every(Number.isFinite)) continue;
    out.lines.push({x1:a.u,y1:a.v,x2:b.u,y2:b.v,c:color(ln,o+3)});
  }
}

export interface ProjectionRequest {
  ds: DataSource;
  channels: ChannelLike[];
  ns: number;
  imageTopic: string;
  imageFrame?: string;
  frame?: string;
  calibration?: number;
  scene?: number;
  lanes?: number;
}

export function projectScene({ds,channels,ns,imageTopic,imageFrame,frame,calibration,scene,lanes}: ProjectionRequest):Projection {
  const out:Projection = {boxes:[],lines:[],calib:null};
  const cache: Cache = sources.get(ds) ?? {scenes:new Map(),calibrations:new Map(),transforms:new Map()};
  sources.set(ds,cache);
  // Translate at render time so a language change needs no new projection.
  const fail = (warning:StringKey) => ({...out,warning});
  if (frame && imageFrame && frame!==imageFrame) return fail("wall.mismatch");
  const expected = frame || imageFrame;
  const read = (ch:ChannelLike) => {
    try {
      const calib=message(ds,ch.id,ns,cache.calibrations,48,bytes=>{
        const parsed=parseCameraCalibration(bytes);
        if (!parsed || !parsed.width || !parsed.height || !(parsed.k[0]>0 && parsed.k[4]>0)) throw Error();
        return parsed;
      });
      return {topic:ch.topic,calib};
    } catch { return; }
  };
  const candidates = channels.filter(calibrationChannel);
  const preferred = calibration!=null ? channels.find(c=>c.id===calibration) : suggestCalibration(imageTopic,candidates);
  let match = preferred && read(preferred);
  // A resized stream can share the original frame_id, but never its intrinsics.
  const derived = candidates.some(c=>c.topic===imageTopic+"/traxis_camera_info");
  if (calibration==null && !derived && expected && match?.calib.frameId!==expected) {
    const exact = candidates.filter(c=>!c.topic.endsWith("/traxis_camera_info")).map(read).filter(c=>c?.calib.frameId===expected);
    if (exact.length===1) match=exact[0];
    else if (exact.length>1) return fail("wall.noCalib");
  }
  if (!match) return fail("wall.noCalib");
  const {calib,topic}=match;
  if (expected && calib.frameId && expected!==calib.frameId) return fail("wall.mismatch");
  const camera=calib.frameId || frame;
  if (calib.source!=="corpus" && (!camera ||
      !["plumb_bob","rational_polynomial","equidistant","fisheye",""].includes(calib.model ?? "") ||
      (!calib.model && calib.d.some(x=>x!==0)))) return fail("image.invalidTransform");
  out.calib=calib;
  out.topic=topic;
  const layers=new Set([scene,lanes]);
  for (const channel of layers) {
    if (channel==null) continue;
    let groups: Groups;
    try { groups=message(ds,channel,ns,cache.scenes,12,decodeScene); }
    catch { out.warning="wall.noScene"; continue; }
    for (const [source,geometry] of groups) {
      let view=calib;
      if (calib.source!=="corpus" && source!==camera) {
        try {
          if (!source || !camera) throw Error();
          const ids=tfChannelIds(channels);
          const tree=cached(cache.transforms,ns+"@"+ids.join(","),6,()=>{
            if (!ids.length || !ds.tf_snapshot_multi) throw Error();
            const {frames} = JSON.parse(ds.tf_snapshot_multi(Uint16Array.from(ids),ns,"",4));
            if (!frames || !Object.keys(frames).length) throw Error();
            return frames as FrameTree;
          });
          view={...calib,t:relativePose(tree,source,camera)};
        } catch { out.warning="image.invalidTransform"; continue; }
      }
      append(out,view,geometry,channel,channel!==scene);
    }
  }
  return out;
}
