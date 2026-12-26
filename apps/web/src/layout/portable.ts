import type {ChannelLike,PanelInstance,WorkspaceLayoutV2} from "../panels/registry";
type Descriptor=Pick<ChannelLike,"id"|"topic"|"schemaName"|"encoding"|"trackId">;
export type SavedLayout=WorkspaceLayoutV2 & {bindingSources?:Descriptor[]};
export const sharedScope="traxis://user-layouts";

// Portable layouts store only the referenced topic identities. Never carry samples,
// timing, or numeric channel IDs from one recording straight into another.
function mapPanel(win:PanelInstance,lookup:(id:number,video:boolean)=>number|null) {
  const remap=(id:number)=>lookup(id,false);
  const bindId=win.bindId==null?null:lookup(win.bindId,win.type==="video");
  const settings={...win.settings};
  if(win.bindId!=null && bindId===null) settings.unbound=true;
  for(const key of ["channel","overlayScene","overlay2D","calibChannel","jointChannel","goalChannel","commandChannel"]) {
    const id=settings[key];
    if(typeof id==="number" && id>=0) settings[key]=remap(id);
  }
  if(win.type==="signals"){
    for(const key of ["a","b"]){
      const id=settings[key];
      if(typeof id==="number" && id>=0) settings[key]=remap(id);
    }
  }
  if(Array.isArray(settings.sceneChannels))settings.sceneChannels=settings.sceneChannels.map(remap).filter(v=>v!==null);
  for(const [key,field] of [["series","channelId"],["mapExtra","channel"]]){
    const rows=settings[key];
    if(Array.isArray(rows))settings[key]=rows.flatMap(row=>{
      if(typeof row?.[field]!=="number")return [row];
      const id=remap(row[field]);
      return id===null?[]:[{...row,[field]:id}];
    });
  }
  return {...win,bindId,settings};
}

export function portableLayout(layout:WorkspaceLayoutV2,channels:ChannelLike[]):SavedLayout {
  const used=new Set<number>();
  for(const panel of Object.values(layout.inner.windows)){
    mapPanel(panel,(id,video)=>{
      const src=video?channels.find(c=>c.trackId===id):channels.find(c=>c.id===id);
      if(src)used.add(src.id);
      return id;
    });
  }
  const bindingSources=channels.filter(c=>used.has(c.id)).map(({id,topic,schemaName,encoding,trackId})=>
    ({id,topic,schemaName,encoding,trackId}));
  return {...layout,bindingSources,timeline:undefined,layoutEntry:undefined};
}

export function resolveLayout(layout:SavedLayout,channels:ChannelLike[],tracks:number[]){
  const missing=new Set<string>();
  const sources=layout.bindingSources;
  if(!sources)return {inner:layout.inner,missing:[] as string[]};
  const lookup=(id:number,video:boolean)=>{
    const src=sources.find(c=>(video?c.trackId:c.id)===id);
    const compatible=src?channels.filter(c=>c.topic.trim()===src.topic.trim() &&
      (!src.schemaName || c.schemaName===src.schemaName) && c.encoding===src.encoding &&
      (!video || c.trackId!=null && tracks.includes(c.trackId))):[];
    if(compatible.length===1)return video?compatible[0].trackId!:compatible[0].id;
    missing.add(src?.topic||"#"+id);
    return null;
  };
  const windows=Object.fromEntries(Object.entries(layout.inner.windows).map(([id,win])=>[id,mapPanel(win,lookup)]));
  return {inner:{...layout.inner,windows},missing:[...missing]};
}
