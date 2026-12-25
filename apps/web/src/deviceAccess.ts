// Credentials are session-only. Do not put them in package URLs, recent files or CacheStorage.
const sessions = new Map<string,string>();
export function clearRecording(){ sessions.clear(); }
export function authorizeRecording(url:string, token:string){
  sessions.clear();
  sessions.set(url+"/",token);
}
export function deviceToken(url:string){
  for (const [prefix,token] of sessions) {
    if (url.startsWith(prefix) && /^(manifest\.json|index\.bin|tracks\/track-\d+-pack-\d+\.bin|\.build-complete)$/.test(url.slice(prefix.length))) return token;
  }
}
export function deviceBase(value:string){
  const u=new URL(value);
  if(u.username||u.password||u.search||u.hash||!(u.protocol==="https:" ||
    (u.protocol==="http:" && ["localhost","127.0.0.1","[::1]"].includes(u.hostname)))) throw Error("HTTPS / localhost");
  return u.href.replace(/\/+$/,"");
}
