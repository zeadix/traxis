import { catalogEvents, catalogVersion, parseCatalog, shareable, type Entry } from "./catalog";

export const limit = 2 * 1024 * 1024;
export interface TeamSnapshot {
  path: string;
  etag: string;
  entries: Entry[];
}

export async function readTeam(path: string): Promise<TeamSnapshot> {
  if (!shareable(path) || !path.startsWith("/") || !path.endsWith(".json")) throw Error("path");
  const response = await fetch(path, { cache: "no-store", redirect: "error", credentials: "same-origin" });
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
  const tag = response.headers.get("ETag") ?? "";
  return { path, etag: /^"[^"]*"$/.test(tag) ? tag : "", entries: parseCatalog(await new Blob(chunks).text()) };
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
export async function publishTeam(snapshot: TeamSnapshot, current: Entry) {
  if (!snapshot.etag) throw Error("readonly");
  const response = await fetch(snapshot.path, {
    method: "PUT",
    redirect: "error",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", "If-Match": snapshot.etag },
    body: contribution(snapshot, current),
  });
  if (response.status === 412 || response.status === 409) return false;
  if (!response.ok) throw Error("publish");
  return true;
}
