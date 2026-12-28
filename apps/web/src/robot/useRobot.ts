import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { DataSource } from "../datasource";
import type { ChannelLike } from "../panels/registry";
import { message } from "../review";
import { ensurePacksForChannels } from "../loader";
import { readSidecar } from "../sparsePack";
import { sampleHost } from "../xfetch";
import { urdfToEntities, type UrdfModel } from "../ros/urdf";
import { t } from "../i18n";
import { word } from "./robotRead";
import {jointValues, obj, pose, sampleCursor, type Pose} from "./robotData";
import type { GltfMesh } from "../scene/gltf";

import {isRobotDescription as isDescription, robotMatch} from "./robotSignals";
export {isJointFeedback as isJoint, isRobotDescription as isDescription, isRobotSource as isRobotInput} from "./robotSignals";
import { Session, empty, parse, robotIdentity, sessionFor, type Result, type MeshResult } from "./robotSession";

async function sidecar(url: string): Promise<Result> {
  if (!url || url === "mem:blank" || url === "mem:live") return empty;
  const bytes = await readSidecar(url, "robot.urdf");
  let text = bytes && new TextDecoder().decode(bytes);
  if (!text && /\.(xvp|zip)$/i.test(url) && /^(https?:\/\/|\/|\.\/)/i.test(url)) {
    // A reviewed sample is self-contained. Its parent folder may contain
    // unrelated projects and is never part of the verified offline copy.
    if (url.startsWith(sampleHost) && (await import("../start/offline")).isSampleRoot(url)) return empty;
    const response = await fetch(url.replace(/\/[^/]*$/, "/robot.urdf"));
    if (response.ok) text = await response.text();
  }
  // Dev servers sometimes answer a missing sidecar with the SPA HTML shell.
  return text && !/^\s*(?:<!doctype html|<html)/i.test(text) ? parse(text) : empty;
}

function stamp(ds:DataSource | null, channel: ChannelLike | undefined, time:number, latched=false) {
  if (!ds || !channel) return;
  try {
    const sample = sampleCursor(ds,channel.id,time);
    if (sample || !latched) return sample;
    // The decoder's one-block lookup can miss a latched declaration in the first block.
    // Respect its real log time and never apply a future description to earlier samples.
    const cursor = ds.info.startNs;
    if (cursor > time) return;
    const ns = ds.latest_log_time?.(channel.id,cursor);
    if (ns != null && ns >= cursor && ns <= time) return {ns, cursor};
  } catch { /* sparse data may need another pass */ }
}

export function useRobot(ds:DataSource|null, channels:ChannelLike[], timeNs:number, scene=false) {
  const session = useMemo(() => ds ? sessionFor(robotIdentity(ds)) : new Session(), [ds]);
  const settings = useSyncExternalStore(session.subscribe, session.read);
  const { source } = settings;
  const [probe, setProbe] = useState<{session:Session; result:Result}>();
  const url = ds?.baseUrl ?? "";
  const sidecarAllowed = ds?.kind!=="ext" && ds?.kind!=="live";
  useEffect(() => {
    if (!sidecarAllowed || !url || source !== "auto") return;
    let stop=false;
    session.sidecar ??= sidecar(url).catch(()=>empty);
    session.sidecar.then(result=>{if (!stop) setProbe({session,result});});
    return () => {stop=true;};
  }, [session, url, source, sidecarAllowed]);
  const side = probe?.session === session ? probe.result : empty;
  const selected = settings.jointId;
  const specified=selected!=null ? channels.find(c=>c.id===selected):undefined;
  const sameRoot=(a:ChannelLike,b:ChannelLike)=>a.topic.slice(0,a.topic.lastIndexOf("/")+1)===b.topic.slice(0,b.topic.lastIndexOf("/")+1);
  const candidates=channels.filter(c=>isDescription(c) && (!specified||sameRoot(c,specified)));
  const desc = typeof source === "number" ? channels.find(c=>c.id===source)
    : source === "auto" && !side.model && candidates.length===1 ? candidates[0] : undefined;
  // Only a scene needs its own joint samples. Table and pose panels already
  // read their configured channels and share just the model and selection.
  const joint = !scene ? undefined : selected != null ? specified
    : robotMatch("joints",desc?channels.filter(c=>sameRoot(c,desc)):channels);
  const [epoch, reload] = useState(0);
  const active = source !== "off" && (!!side.model || !!desc || source === "local" || selected != null);
  useEffect(() => {
    if (!ds || !active) return;
    const ids = [joint?.id,desc?.id].filter((id): id is number => id != null);
    let cancelled = false;
    void ensurePacksForChannels(ds,url,ids).then(result=>{
      if (!cancelled && result.loadedPacks.length) reload(e=>e+1);
    });
    return () => { cancelled = true; };
  }, [ds, active, url, joint?.id, desc?.id]);

  const descTime = stamp(ds,desc,timeNs,true);
  // An indexed MCAP page can contain no declaration. Carry only the same
  // topic's last observed model, never across recordings or into its past.
  const cached = session.description;
  const latched = ds?.recordingIdentity && cached && cached.id === desc?.id && cached.ns <= timeNs
    ? cached.result : empty;
  const sourceResult = useMemo((): Result => {
    if (source === "off") return empty;
    if (source === "local") return settings.local;
    if (!desc) return side;
    if (!ds || descTime == null) return latched;
    try {
      const value = message(ds,desc,descTime.cursor) as {data?:string;robot_description?:string;urdf?:string}|string;
      const xml = typeof value === "string" ? value : value?.data ?? value?.robot_description ?? value?.urdf;
      if (typeof xml !== "string") return {model:null,error:desc.topic};
      const result=session.description?.xml===xml ? session.description.result : parse(xml);
      session.description={xml,result,id:desc.id,ns:descTime.ns};
      return result;
    } catch { return {model:null,error:desc.topic}; }
  }, [session, ds, desc?.id, descTime?.ns, latched, epoch, source, side, settings.local]);

  const {model, error:issue} = sourceResult;
  const error = typeof issue === "string" ? issue : word(issue.code) + (issue.detail ? " · "+issue.detail : "");
  const jointTime = active && model ? stamp(ds,joint,timeNs) : undefined;
  const positions = useMemo(() => {
    const positions = new Map<string,number>();
    if (!ds || !joint || jointTime == null) return positions;
    try {
      const data = obj(message(ds,joint,jointTime.cursor));
      // Only the observed state drives geometry. A desired-only sample has no feedback.
      const actual = obj(data.actual ?? data);
      for (const [name,j] of jointValues({name:data.name ?? data.joint_names,position:actual.position ?? actual.positions})) {
        if (j.position != null) positions.set(name,j.position);
      }
    } catch { /* unresolved joints stay hidden until the data source notifies readers */ }
    return positions;
  }, [ds, joint?.id, jointTime?.ns, epoch]);
  const entities = useMemo(() => scene && model ? urdfToEntities(model) : [], [scene,model]);
  return {
    session, settings, model, entities, error, positions, root:model?.root ?? "",
    jointId:joint?.id ?? null, jointTime:jointTime?.ns, selectedJoint:settings.selectedJoint, selectJoint:session.selectJoint,
  };
}

export type Robot = ReturnType<typeof useRobot>;
const blankMeshes: MeshResult = {meshes:new Map(), missing:[]};
async function loadMeshes(url:string, model:UrdfModel, files:File[], prefix:string, local:boolean) {
  const urls = new Set(model.links.flatMap(link=>link.visuals.map(v=>v.meshUrl).filter((v): v is string=>!!v)));
  if (!urls.size) return blankMeshes;
  const meshes = new Map<string,GltfMesh>();
  const missing:string[] = [];
  let decodedBytes = 96 * 1024 * 1024;
  let remainingBytes = 96 * 1024 * 1024;
  for (const name of urls) {
    try {
      const {meshPath,parseMesh} = await import("./mesh");
      const path = meshPath(name,prefix);
      const matches = files.filter(f=>f.webkitRelativePath === path || f.webkitRelativePath.endsWith("/"+path));
      const candidates = matches.length ? matches : files.filter(f=>f.name===path.split("/").pop());
      if (candidates.length > 1) throw new Error("Ambiguous mesh");
      const file = candidates[0];
      if (file && (file.size > remainingBytes || file.size > 32*1024*1024)) throw new Error("Oversized mesh");
      const bytes = file ? new Uint8Array(await file.arrayBuffer())
        : local || !url ? null : await readSidecar(url,path);
      if (!bytes || bytes.byteLength > remainingBytes) throw new Error("Missing mesh");
      remainingBytes -= bytes.byteLength;
      const mesh = parseMesh(name,bytes);
      const size = mesh.positions.byteLength + mesh.indices.byteLength +
        (mesh.colors?.byteLength ?? 0) + (mesh.normals?.byteLength ?? 0);
      if (size > decodedBytes) throw Error("Expanded mesh budget exceeded");
      decodedBytes -= size;
      meshes.set(name, mesh);
    } catch { missing.push(name); }
  }
  return {meshes,missing};
}
export function useRobotMeshes(robot:Robot, url:string) {
  const {session, model, settings:{files,prefix,source}}=robot;
  const [loaded, setLoaded]=useState<{model:UrdfModel;result:MeshResult}>();
  useEffect(()=>{
    if (!model) return;
    let stop=false;
    const prev=session.meshes;
    if (!prev || prev.model!==model || prev.files!==files || prev.prefix!==prefix) {
      session.meshes={model,files,prefix,loading:loadMeshes(url,model,files,prefix,source==="local")};
    }
    void session.meshes!.loading.then(result=>{ if (!stop) setLoaded({model,result}); });
    return ()=>{stop=true;};
  },[session,model,url,files,prefix,source]);
  const result=loaded && loaded.model===model ? loaded.result : blankMeshes;
  const warning=result.missing.length ? t("scene3d.robotMeshMissing",{name:result.missing.join(", ")}) : "";
  return {...result, warning};
}

/** Targets are independent of the selected motion source. Only stamped poses
 * with a known reference frame are eligible to be drawn. */
export function useRobotGoals(ds:DataSource|null, robot:Robot, channels:ChannelLike[], timeNs:number) {
  const selection=robot.settings.goalId;
  const targets=useMemo(()=>!robot.model || selection==="off" ? [] :
    channels.filter(c=>selection==="auto" ? /(^|\/)(target|goal|desired)_pose$/i.test(c.topic) : c.id===selection),
    [channels,robot.model,selection]);
  const key=targets.map(c=>c.id).join(",");
  const [epoch,refresh]=useState(0);
  useEffect(()=>{
    if (!ds || !key) return;
    let stop=false;
    void ensurePacksForChannels(ds,ds.baseUrl,targets.map(c=>c.id)).then(result=>{
      if (!stop && result.loadedPacks.length) refresh(n=>n+1);
    });
    return ()=>{stop=true;};
  },[ds,key]);
  const samples=targets.map(c=>stamp(ds,c,timeNs));
  const sig=key+"|"+samples.map(s=>s?.ns).join(",")+"|"+epoch;
  const goals=useMemo(()=>{
    const points:Pose[]=[];
    if (ds) targets.forEach((c,i)=>{
      const sample=samples[i];
      if (!sample) return;
      try {
        const point=pose(obj(message(ds,c,sample.cursor)));
        if (point.frame && point.p && point.q) points.push(point);
      } catch { /* retry after sparse load */ }
    });
    return points;
  },[ds,sig]);
  return {goals,sig};
}
