// Keep the per-recording keys used by existing installations.
export const layoutRevision = "traxis:layout-revision";
const pinKey = (url:string) => "traxis.layoutPins:"+url;
const recentKey = (url:string) => "traxis.layoutRecent:"+url;

function read(key:string): string[] {
  try {
    const ids:unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(ids) ? [...new Set(ids.filter(id=>typeof id==="string" && id))] : [];
  } catch { return []; }
}

export function layoutOrder(url:string) {
  return {pins:read(pinKey(url)), recent:read(recentKey(url))};
}

export function toggleLayoutPin(url:string,id:string) {
  const key=pinKey(url), ids=read(key);
  localStorage.setItem(key, JSON.stringify(ids.includes(id) ? ids.filter(v=>v!==id) : [id,...ids]));
}

export function recordLayoutUse(url:string,id:string) {
  if (!id) return;
  try {
    const key=recentKey(url);
    localStorage.setItem(key, JSON.stringify([id,...read(key).filter(v=>v!==id)].slice(0,6)));
    window.dispatchEvent(new Event(layoutRevision));
  } catch { /* History is optional when browser storage is disabled. */ }
}

export function updateLayoutRefs(url:string,id:string,next?:string) {
  for(const key of [pinKey(url),recentKey(url)]) {
    const ids=read(key);
    if(ids.includes(id))localStorage.setItem(key, JSON.stringify(ids.flatMap(v=>v!==id?[v]:next?[next]:[])));
  }
}
