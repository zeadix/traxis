import { validateProfile, type Profile } from "../driving/profile.ts";

// All shell actions have local identifiers. Only the host resolves them into global ids.
export const points = ["icons","windows","dialogs","commands","menus","toolbars","contextMenus","statusBar",
  "keybindings","settings","languages","layouts","samples","fileHandlers","connections",
  "decoders","derivedTopics","imageOverlays","mapLayers","mapProviders","drivingProfiles","timelineTracks","analyzers","exporters","recorders"] as const;
export type Point = typeof points[number];
export interface Entry {
  id:string;
  title:string;
  icon?:string;
  command?:string;
  panel?:string;
  location?:string;
  key?:string;
  defaultDock?:string;
  locale?:string;
  strings?:Record<string,string>;
  path?:string;
  source?:string;
  suffix?:string;
  url?:string;
  topic?:string;
  field?:string;
  input?:string;
  initial?:string;
  panels?:string[];
  profile?:Profile;
}
export type Contributions = Partial<Record<Point,Entry[]>>;
const ident=/^[a-z0-9][a-z0-9-]{0,62}$/;
export const windowId=/^ext:[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/;
export function parseContributions(raw:Record<string,unknown>,panels:string[],sources:string[]):Contributions {
  const out:Contributions={};
  for(const kind of points){
    const rows=raw[kind];
    if(rows===undefined)continue;
    if(!Array.isArray(rows)||rows.length>96)throw Error("contributes."+kind);
    const seen=new Set<string>();
    out[kind]=rows.map((row,i)=>{
      if(!row||typeof row!=="object"||Array.isArray(row))throw Error(kind);
      const bad=()=>{throw Error("contributes."+kind+"["+i+"]");};
      const id=row.id??(kind==="languages"?row.locale?.toLowerCase():undefined)??kind.toLowerCase()+"-"+i;
      if(typeof id!=="string"||!ident.test(id)||seen.has(id))bad();
      seen.add(id);
      const item:Entry={id,title:row.title??row.command??id};
      if(typeof item.title!=="string"||!item.title.trim()||item.title.length>100)bad();
      for(const key of ["icon","command","panel","location","key","defaultDock","locale","path","source","suffix","url","topic","field","input","initial"] as const){
        if(row[key]===undefined)continue;
        if(typeof row[key]!=="string"||row[key].length>512)bad();
        item[key]=row[key];
      }
      // Only built-in adapters can contact a map service. A manifest never supplies a credential destination.
      if(kind==="mapProviders"&&(!["google","baidu","amap","tianditu"].includes(id)||
        Object.keys(row).some(k=>k!=="title"&&k!=="id")))bad();
      // A mapping only contributes a preset. It cannot execute code or
      // subscribe the extension to any of the mapped topics.
      if(kind==="drivingProfiles"){
        if(!row.id || Object.keys(row).some(k=>!["id","title","profile"].includes(k)))bad();
        try { item.profile=validateProfile(row.profile); }
        catch { bad(); }
      }
      if(kind==="icons"&&(!item.path||!/^M[MLHVCSQTAZ0-9., +\-]+$/i.test(item.path)))bad();
      if(kind==="languages"){
        if(!item.locale||!/^[a-z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(item.locale)||["zh","en"].includes(item.locale))bad();
        if(row.strings!==undefined){
          if(!row.strings||typeof row.strings!=="object"||Array.isArray(row.strings)||Object.values(row.strings).some(v=>typeof v!=="string"))bad();
          item.strings=row.strings;
        }else if(!item.path)bad();
      }
      if(kind==="layouts"){
        if(!Array.isArray(row.panels)||!row.panels.length||row.panels.length>12||row.panels.some((s:string)=>!panels.includes(s)))bad();
        item.panels=row.panels;
      }
      if(["windows","dialogs"].includes(kind)&&!panels.includes(row.panel))bad();
      if(["fileHandlers","connections"].includes(kind)&&!sources.includes(row.source))bad();
      if(kind==="fileHandlers"&&!/^\.[a-z0-9]{1,12}$/.test(row.suffix??""))bad();
      if(kind==="samples"&&(!item.url||!sources.some(s=>item.url!.startsWith(s+":"))))bad();
      if(kind==="settings"&&item.panel&&!panels.includes(item.panel))bad();
      if(["menus","toolbars","keybindings","contextMenus"].includes(kind)&&!item.command)bad();
      if(kind==="contextMenus"&&!["panel","timeline","topic"].includes(row.location))bad();
      if(kind==="menus"&&!["menubar.edit","menubar.tools","menubar.window","menubar.new"].includes(row.location))bad();
      if(kind==="settings"&&item.input&&!["text","number","checkbox"].includes(item.input))bad();
      if(kind==="keybindings"&&!/^Ctrl\+Alt\+[A-Z0-9]$/.test(item.key??""))bad();
      if(["derivedTopics","decoders"].includes(kind)&&!item.topic)bad();
      return item;
    });
  }
  // Overlay registrations and decoder registrations share keys in the sandbox.
  const overlays = new Set<string>();
  for (const list of [out.timelineTracks, out.imageOverlays, out.mapLayers]) {
    for (const entry of list ?? []) {
      if (overlays.has(entry.id)) throw Error("Duplicate overlay " + entry.id);
      overlays.add(entry.id);
    }
  }
  const ids=new Set<string>();
  for(const kind of ["windows","dialogs","commands","analyzers","exporters","recorders"] as const){
    for(const entry of out[kind]??[]){
      if(ids.has(entry.id))throw Error("Duplicate action "+entry.id);
      ids.add(entry.id);
    }
  }
  for(const kind of ["menus","toolbars","keybindings","contextMenus","statusBar"] as const)
    for(const item of out[kind]??[])if(item.command!==undefined&&!ids.has(item.command))throw Error("Unknown command "+item.command);
  return out;
}
