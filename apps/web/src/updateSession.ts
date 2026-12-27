export interface RecentSource {url:string;ts:number;local?:boolean}
export interface UpdateWorkspace {
  recent?:RecentSource[];
  source?:string;
  elapsed?:()=>number;
  restore?:(url:string,seconds:number)=>void;
}

export interface InstallMarker {
  from:string;
  target:string;
  at:number;
  recentTs?:number;
  seconds?:number;
}

const key="traxis.installPending";
const localPath=(path:string)=>/^(?:\/(?!\/)|[a-z]:[\\/])/i.test(path)&&!/[\0\r\n]/.test(path);
const version=(s:unknown)=>typeof s==="string"&&/^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(s);

export function installMarker(from:string,target:string,workspace:UpdateWorkspace,at=Date.now()):InstallMarker{
  const entry=workspace.recent?.find(r=>!r.local&&r.url===workspace.source&&localPath(r.url));
  const seconds=workspace.elapsed?.();
  const marker={from,target,at};
  // Refer to an existing desktop history entry. Never store paths, URLs, tokens
  // or recorded payloads in update state, even when a remote source is active.
  return entry&&seconds!=null&&Number.isFinite(seconds)&&seconds>=0
    ? {...marker,recentTs:entry.ts,seconds}:marker;
}

export function readMarker(raw:string,now=Date.now()):InstallMarker|undefined{
  try{
    const m:InstallMarker=JSON.parse(raw);
    if(!version(m.from)||!version(m.target)||m.from===m.target||!Number.isSafeInteger(m.at)||
      m.at>now||now-m.at>7*86400000)return;
    return m;
  }catch{return;}
}

export function resumeSource(marker:InstallMarker,recent:RecentSource[],running:string){
  if(marker.target!==running||!Number.isSafeInteger(marker.recentTs)||
    marker.seconds==null||!Number.isFinite(marker.seconds)||marker.seconds<0)return;
  const matches=recent.filter(r=>r.ts===marker.recentTs&&!r.local&&localPath(r.url));
  if(matches.length===1)return {url:matches[0].url,seconds:marker.seconds};
}

export function pendingInstall(){
  try{return readMarker(localStorage.getItem(key)??"");}
  catch{return;}
}

export function saveInstall(marker?:InstallMarker){
  try{
    if(marker)localStorage.setItem(key,JSON.stringify(marker));
    else localStorage.removeItem(key);
  }catch{ /* Private browsing can disable restart hints. */ }
}

export function downloadProgress(received:number,total:number){
  if(!Number.isFinite(received)||received<0||!Number.isFinite(total)||total<=0)return;
  return Math.min(100,Math.floor(received/total*100));
}
