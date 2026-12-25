import { useLayoutEffect } from "react";
import type { DataSource } from "../datasource";
import type { ChannelLike, PanelInstance } from "../panels/registry";
import { parseUrdf, UrdfParseError, type UrdfModel } from "../ros/urdf";
import type { RobotMode } from "./kinematics";
import type { GltfMesh } from "../scene/gltf";

export type MeshResult = {meshes:Map<string,GltfMesh>; missing:string[]};
export type Result = { model: UrdfModel | null; error: string | UrdfParseError };
export const empty: Result = {model:null, error:""};
type Settings = {
  source: "auto" | "local" | "off" | number;
  mode: RobotMode;
  goalId: number | "auto" | "off";
  jointId: number | null;
  selectedJoint: string;
  local: Result;
  files: File[];
  prefix: string;
  trail: boolean;
  tip: string;
};
const defaults: Settings = {
  source: "auto", mode:"auto", goalId:"auto", jointId:null, selectedJoint:"",
  local:empty, files:[], prefix:"", trail:true, tip:"",
};
export const parse = (xml: string): Result => {
  try { return {model:parseUrdf(xml), error:""}; }
  catch (e) { return {model:null, error:e instanceof UrdfParseError ? e : String(e).replace(/^Error: /,"").slice(0,120)}; }
};

// UI selection and in-flight model requests are shared by all panels for the same
// recording. Dataset identity (not just the path) avoids stale local file handles.
export class Session {
  settings = defaults;
  sidecar?: Promise<Result>;
  description?: {xml:string; result:Result; id:number; ns:number};
  meshes?: {model:UrdfModel; files:File[]; prefix:string; loading:Promise<MeshResult>};
  listeners = new Set<() => void>();
  read = () => this.settings;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {this.listeners.delete(fn);};
  };
  set = (patch: Partial<Settings>) => {
    this.settings = { ...this.settings, ...patch };
    this.listeners.forEach(f => f());
  };
  selectJoint = (selectedJoint:string) => this.set({selectedJoint});
  fileEpoch = 0;
  open = async (files:File[]) => {
    const epoch = ++this.fileEpoch;
    const visuals = files.filter(f => /\.(stl|dae|glb)$/i.test(f.name));
    const file = files.find(f => /\.urdf$/i.test(f.name));
    if (!file) {
      if (visuals.length) this.set({files:visuals});
      return;
    }
    const local = await file.text().then(parse, () => ({model:null,error:file.name}));
    if (epoch === this.fileEpoch) this.set({source:"local", local, files:visuals, prefix:"", selectedJoint:"", tip:""});
  };
}
const sessions = new WeakMap<object,Session>();
export function robotIdentity(ds:DataSource) {
  return ds.recordingIdentity ?? ds.info ?? ds;
}
export function sessionFor(source: object) {
  let session = sessions.get(source);
  if (!session) {
    session = new Session();
    sessions.set(source,session);
  }
  return session;
}
// The first scene owns the shared motion preferences even when its tab is
// hidden. File handles, local model contents, paths and hovered links stay in memory.
type Choice = "auto" | "off" | {topic:string};
type Preference = {source:Choice; mode:RobotMode; goal:Choice; joint:Choice; tip:string; trail:boolean};
function encode(settings:Settings, channels:ChannelLike[]):Preference {
  const choice=(value:Settings["source"] | null):Choice => {
    if (typeof value==="number") return {topic:channels.find(c=>c.id===value)?.topic ?? ""};
    return value==="off" ? "off" : "auto";
  };
  const {source,mode,goalId,jointId,tip,trail}=settings;
  return {source:choice(source),mode,goal:choice(goalId),joint:choice(jointId),tip,trail};
}

function decode(value:unknown, channels:ChannelLike[]) {
  const prefs = value as Partial<Preference> | undefined;
  const choice=(c:Choice | undefined) => {
    if (c==="off") return "off";
    if (!c || typeof c!=="object" || typeof c.topic!=="string") return "auto";
    const matches=channels.filter(channel=>channel.topic===c.topic);
    return matches.length===1 ? matches[0].id : -1;
  };
  const joint=choice(prefs?.joint);
  return {
    source:choice(prefs?.source), mode:prefs?.mode==="tf" || prefs?.mode==="fk" ? prefs.mode : "auto",
    goalId:choice(prefs?.goal), jointId:typeof joint==="number" ? joint : null,
    tip:typeof prefs?.tip==="string" ? prefs.tip : "", trail:prefs?.trail!==false,
  } as const;
}

export function useRobotLayout(ds:DataSource | undefined | null, channels:ChannelLike[], owner:PanelInstance | undefined,
                               save:(id:string, key:string, value:unknown)=>void) {
  const identity=ds && robotIdentity(ds);
  const id=owner?.id, saved=owner?.settings?.robot;
  useLayoutEffect(()=>{
    if (!identity || !id) return;
    const session=sessionFor(identity);
    const restored=decode(saved,channels);
    if (session.settings.source!=="local" && Object.entries(restored).some(([k,v])=>session.settings[k as keyof Settings]!==v)) {
      session.set(restored);
    }
    let last=JSON.stringify(encode(session.settings,channels));
    return session.subscribe(()=>{
      if (session.settings.source==="local") return;
      const next=encode(session.settings,channels);
      const key=JSON.stringify(next);
      if (key===last) return;
      last=key;
      save(id,"robot",next);
    });
  },[identity,channels,id,saved,save]);
}
