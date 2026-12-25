// A portable index contains metadata and event snapshots only. It cannot
// supply layouts, credentials or executable commands to the player.
export type CatalogEvent = { timeNs: number; t1Ns?: number; note: string };
export type Entry = { url: string; tag: string; topics: string[]; start: number; end: number; events?: CatalogEvent[] };
export const catalogVersion = "xvdata-recordings/1";
export function shareable(url: string) {
  if (typeof url !== "string" || !/^(https?:\/\/|\/[^/])/.test(url) || /[\\?#\x00-\x20\x7f]/.test(url)) return false;
  try {
    const u = new URL(url, "https://example.invalid");
    return !u.username && !u.password;
  } catch {
    return false;
  }
}
export function catalogEvents(...groups: (CatalogEvent[] | undefined)[]) {
  const seen = new Map<string, CatalogEvent>();
  for (const items of groups)
    for (const { timeNs, t1Ns, note } of items ?? []) {
      const evt = { timeNs, t1Ns, note };
      seen.set(JSON.stringify(evt), evt);
    }
  return [...seen.values()].sort((a, b) => a.timeNs - b.timeNs);
}
export function parseCatalog(text: string): Entry[] {
  const value = JSON.parse(text);
  const validText = (s: unknown) => typeof s === "string" && s.length <= 16384;
  const validTime = (t: number) => Number.isInteger(t) && t >= 0 && t <= 2 ** 64;
  if (value?.format !== catalogVersion || !Array.isArray(value.recordings) || value.recordings.length > 1000)
    throw Error("format");
  const seen = new Set<string>();
  return value.recordings.map(({ url, tag, topics, start, end, events = [] }: Entry) => {
    if (
      !validText(url) ||
      !shareable(url) ||
      seen.has(url) ||
      !validText(tag) ||
      !Array.isArray(topics) ||
      !topics.every(validText) ||
      !validTime(start) ||
      !validTime(end) ||
      start > end ||
      !Array.isArray(events) ||
      !events.every(
        (e) =>
          validText(e.note) &&
          validTime(e.timeNs) &&
          e.timeNs >= start &&
          e.timeNs <= end &&
          (e.t1Ns === undefined || (validTime(e.t1Ns) && e.t1Ns >= e.timeNs && e.t1Ns <= end)),
      )
    )
      throw Error("recording");
    seen.add(url);
    return { url, tag, topics, start, end, events: catalogEvents(events) };
  });
}
