import { catalogEvents, catalogVersion, parseCatalog, shareable, type Entry } from "./catalog";

export const limit = 2 * 1024 * 1024;
export interface TeamSnapshot {
  path: string;
  etag: string;
  entries: Entry[];
  role?:string;
}

async function get(path: string, query = "") {
  if (!shareable(path) || !path.startsWith("/") || !path.endsWith(".json")) throw Error("path");
  const response = await fetch(path+query, { cache: "no-store", redirect: "error", credentials: "same-origin" });
  if (!response.ok || !response.body || Number(response.headers.get("Content-Length")) > limit) throw Error("read");
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw Error("size");
    }
    chunks.push(value as Uint8Array<ArrayBuffer>);
  }
  return {response,text:await new Blob(chunks).text()};
}

export async function readTeam(path:string):Promise<TeamSnapshot> {
  const {response,text}=await get(path);
  const role=response.headers.get("X-Traxis-Role")??undefined;
  const tag = response.headers.get("ETag") ?? "";
  return { path, role, etag: role!=="reader" && /^"[^"]*"$/.test(tag) ? tag : "", entries: parseCatalog(text) };
}

// Only the selected recording is contributed. Retain teammates' annotations
// and labels, even when the local snapshot predates them.
export function contribution(snapshot: TeamSnapshot, current: Entry) {
  const entries = new Map(snapshot.entries.map((e) => [e.url, e]));
  const prior = entries.get(current.url);
  if (prior && (prior.start !== current.start || prior.end !== current.end)) throw Error("timeline");
  entries.set(
    current.url,
    prior ? { ...prior, tag: prior.tag || current.tag, events: catalogEvents(prior.events, current.events) } : current,
  );
  const body = JSON.stringify({ format: catalogVersion, recordings: [...entries.values()] });
  if (new Blob([body]).size > limit) throw Error("size");
  parseCatalog(body);
  return body;
}
export interface Revision {id:number; saved:string}
export async function revisions(snapshot:TeamSnapshot):Promise<Revision[]> {
  if(snapshot.role!=="admin")throw Error("readonly");
  const data=JSON.parse((await get(snapshot.path,"?history")).text);
  if(!Array.isArray(data)||data.length>32||data.some(r=>!Number.isSafeInteger(r.id)||r.id<=0||
      typeof r.saved!=="string"||r.saved.length>32))throw Error("revision");
  return data;
}

export async function historical(snapshot:TeamSnapshot,id:number) {
  if(snapshot.role!=="admin"||!Number.isSafeInteger(id)||id<=0)throw Error("revision");
  return parseCatalog((await get(snapshot.path,"?revision="+id)).text);
}

export function replaceTeam(snapshot:TeamSnapshot,entries:Entry[]) {
  if(snapshot.role!=="admin")throw Error("readonly");
  return write(snapshot,JSON.stringify({format:catalogVersion,recordings:entries}));
}

export function publishTeam(snapshot: TeamSnapshot, current: Entry) {
  return write(snapshot,contribution(snapshot,current));
}

async function write(snapshot:TeamSnapshot,body:string) {
  if(new Blob([body]).size>limit)throw Error("size");
  parseCatalog(body);
  if (!snapshot.etag) throw Error("readonly");
  const response = await fetch(snapshot.path, {
    method: "PUT",
    redirect: "error",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", "If-Match": snapshot.etag },
    body,
  });
  if (response.status === 412 || response.status === 409) return false;
  if (!response.ok) throw Error("publish");
  return true;
}
