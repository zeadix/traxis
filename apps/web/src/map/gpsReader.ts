import type { DataSource } from "../datasource";
import type { LiveDataSource } from "../liveDataSource";
import type { PlotPanelProps } from "../PlotPanel";
import type { ChannelLike } from "../panels/registry";
import { gpsFields, gpsTrack, gpsWindowNs, isProto, type GpsBinding, type GpsPoint, type GpsTrack } from "./gps.ts";
import { blankPage, decodeGpsMessage, gpsPage, readGpsPoint, type GpsPage, type GpsRequest } from "./gpsDecode.ts";

type Worker = PlotPanelProps["worker"];
type Update = (track: GpsTrack) => void;
interface Subscription {
  track: GpsTrack;
  listeners: Set<Update>;
  dispose?: () => void;
}
const subscriptions = new WeakMap<object, Map<string, Subscription>>();
const pageNs = gpsWindowNs / 5;

// Extension sources own their buffers and may expose info as a computed getter.
// Using that transient object as a key would restart the subscription on every paint.
export const gpsOwner = (ds: DataSource | null) =>
  ds?.kind === "live" || ds?.kind === "ext" ? ds : ds?.info ?? ds;

export function gpsRange(t0: number, t1: number, head: number, overview?: boolean) {
  if (overview || t1 - t0 <= gpsWindowNs) return [t0, t1];
  const offset = Math.floor((head - t0) / pageNs) - 2;
  const first = Math.min(t1 - gpsWindowNs, t0 + Math.max(0, offset) * pageNs);
  return [first, first + gpsWindowNs];
}

export function gpsRequest(channel: ChannelLike, binding: GpsBinding, first: number, last: number): GpsRequest {
  const fields = gpsFields(channel);
  for (const [key, path] of Object.entries(binding.fields ?? {})) {
    if (typeof path === "string") fields[key as keyof typeof fields] = path.trim();
  }
  // The worker never needs channel summaries, scene metadata or unrelated paths.
  const { id, topic, encoding, schemaName } = channel;
  const paths = fields.lat && channel.paths?.includes(fields.lat) ? [fields.lat] : undefined;
  return { channel: { id, topic, encoding, schemaName, paths }, fields, crs: binding.crs ?? "wgs84", first, last, limit: 1024 };
}

function liveTrack(source: LiveDataSource, req: GpsRequest, publish: Update) {
  const id = req.channel.id;
  const parsed = new WeakMap<object, GpsPoint | undefined>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => {
    timer = undefined;
    const page = blankPage();
    for (const m of source.history(id, source.end_time_ns(), 2000)) {
      if (!parsed.has(m)) {
        try {
          const v = !isProto(req.channel) && m.value != null ? m.value : decodeGpsMessage(m.bytes, req);
          parsed.set(m, readGpsPoint(req, v, m.tNs));
        } catch {
          parsed.set(m, undefined);
        }
      }
      const p = parsed.get(m);
      if (p) page.points.push(p);
      else page.invalidTimes.push(m.tNs);
    }
    publish(gpsTrack(page.points, page.invalidTimes));
  };
  refresh();
  const unsubscribe = source.observe(id, m => {
    if (!m) { clearTimeout(timer); refresh(); }
    else timer ??= setTimeout(refresh, 80);
  });
  return () => { clearTimeout(timer); unsubscribe(); };
}

type PageReader = (request: GpsRequest) => Promise<GpsPage>;

// A package has a single resume cursor for sparse queries. Interleave sources
// at page boundaries, never while one of them is waiting on a missing block.
const pendingReads = new WeakMap<object, Promise<void>>();
const decodedPages = new WeakMap<object, Map<string, GpsPage>>();

function queuePage(owner: object, read: PageReader, active: () => boolean): PageReader {
  const cache = decodedPages.get(owner) ?? new Map<string, GpsPage>();
  decodedPages.set(owner, cache);
  return request => {
    const result = (pendingReads.get(owner) ?? Promise.resolve()).then(async () => {
      if (!active()) throw Error();
      const { channel, fields, crs, first, last, limit } = request;
      const key = JSON.stringify([channel.id, fields, crs, first, last, limit]);
      const hit = cache.get(key);
      const page = hit ?? await read(request);
      // The next minute of playback normally shares four of the five pages.
      // Keep only compact decoded GPS data (at most 32 x 1024 observations).
      if (active() && limit <= 1024) {
        cache.delete(key);
        if (cache.size >= 32) cache.delete(cache.keys().next().value!);
        cache.set(key, page);
      }
      return page;
    });
    pendingReads.set(owner, result.then(() => { }, () => { }));
    return result;
  };
}

async function pageReader(ds: DataSource, worker: Worker, channelId: number, active: () => boolean): Promise<PageReader> {
  if (worker && ds.kind === "xvp") {
    const { missing } = await worker.rpc("prep_series", { channelId }) as { missing: string[] };
    for (const path of missing) {
      if (!active()) throw Error();
      await ds.ensurePack?.(path);
      if (!active()) throw Error();
      const bytes = await ds.packBytes?.(path);
      if (!bytes || !active()) throw Error();
      await worker.syncPack(path, bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice());
    }
    return async request => await worker.rpc("gps_page", { request }) as GpsPage;
  }
  // Sparse packages must stay sparse; queryReady handles their missing pages.
  if (ds.ensurePack && ds.pack_paths_for_channels && !ds.block_lazy) {
    const paths: string[] = JSON.parse(ds.pack_paths_for_channels(Uint16Array.of(channelId)));
    for (const path of paths) {
      if (!active()) throw Error();
      if (!ds.has_pack(path)) await ds.ensurePack(path);
    }
  }
  return req => gpsPage(req, async (method, args) => {
    if (!active()) throw Error();
    if (ds.queryReady) return String(await ds.queryReady(method, args));
    const [id, lo, hi, path, arg] = args;
    return method === "query_messages"
      ? ds.query_messages!(id, lo, hi, path, Number(arg))
      : ds.numeric_series(id, lo, hi, path, String(arg));
  }, !ds.query_messages ? "columns" : ds.kind === "ext" ? "objects" : "auto");
}

/** A query exposes endpoints as binary64 but compares them against integer
 * nanoseconds in WASM. Pad both sides, then give each sample exactly one
 * half-open page, including duplicate timestamps and the recording's end. */
export async function readGpsRange(req: GpsRequest, read: PageReader, active: () => boolean, head: number, preview: Update) {
  const { first, last } = req;
  if (!Number.isFinite(first) || !Number.isFinite(last) || last < first) throw Error();
  const pad = Math.max(1, Math.ceil(Math.max(Math.abs(first), Math.abs(last)) * Number.EPSILON));
  const pages = new Map<number, GpsPage>();
  let deadline = performance.now() + 8;
  const segment = async (lo: number, hi: number, limit: number): Promise<void> => {
    if (!active()) throw Error();
    const page = await read({ ...req, first: Math.max(0, lo - pad), last: Math.min(hi, last) + pad, limit });
    if (!active()) throw Error();
    if (performance.now() >= deadline) {
      await new Promise(resolve => setTimeout(resolve, 0));
      deadline = performance.now() + 8;
      if (!active()) throw Error();
    }
    if (page.overflow) {
      if (hi - lo > 8 * pad) {
        const mid = lo + Math.floor((hi - lo) / 2);
        await segment(lo, mid, limit);
        await segment(mid, hi, limit);
      } else {
        if (limit >= 32768) throw Error();
        await segment(lo, hi, limit * 2);
      }
      return;
    }
    const inside = (t: number) => t >= lo && t < hi && t <= last;
    pages.set(lo, { points: page.points.filter(p => inside(p.t)), invalidTimes: page.invalidTimes.filter(inside) });
  };
  const result = (loading: boolean) => {
    const ordered = [...pages.keys()].sort((a, b) => a - b).map(k => pages.get(k)!);
    return gpsTrack(ordered.flatMap(p => p.points), ordered.flatMap(p => p.invalidTimes), loading);
  };
  const count = Math.max(1, Math.ceil((last - first) / pageNs));
  const current = Math.min(count - 1, Math.max(0, Math.floor((head - first) / pageNs)));
  const load = (i: number) => segment(first + i * pageNs, i === count - 1 ? last + pad : first + (i + 1) * pageNs, req.limit);
  await load(current);
  if (count > 1) preview(result(true));
  for (let i = 0; i < count; i++) if (i !== current) await load(i);
  return result(false);
}

/** Keep one request and one live observer per active binding and source.
 * A disposed subscription can finish its current I/O but cannot publish or
 * enqueue the next read, even after a seek back to the same range. */
export function subscribeGps(ds: DataSource, worker: Worker, request: GpsRequest, head: number, update: Update) {
  const owner = gpsOwner(ds)!;
  let entries = subscriptions.get(owner);
  if (!entries) subscriptions.set(owner, entries = new Map());
  const { channel, fields, crs, first, last } = request;
  const key = JSON.stringify([channel.id, fields, crs, first, last]);
  const existing = entries.get(key);
  const entry: Subscription = existing ?? { track: gpsTrack([], [], true), listeners: new Set() };
  if (!existing) {
    entries.set(key, entry);
    const active = () => entries.get(key) === entry;
    const publish = (track: GpsTrack) => {
      if (!active()) return;
      entry.track = track;
      for (const listener of entry.listeners) listener(track);
    };
    const fail = () => publish({ ...entry.track, loading: false, error: "read" });
    if (!fields.lat || !fields.lon) publish({ ...entry.track, loading: false, error: "fields" });
    else if (ds.kind === "live") {
      try { entry.dispose = liveTrack(ds as unknown as LiveDataSource, request, publish); }
      catch { fail(); }
    } else {
      const load = async (backend: Worker) => {
        let reader: PageReader | undefined;
        const read = queuePage(owner, async req => {
          reader ??= await pageReader(ds, backend, channel.id, active);
          if (!active()) throw Error();
          return reader(req);
        }, active);
        return readGpsRange(request, read, active, head, publish);
      };
      void load(worker).catch(err => {
        if (!worker || !active() || ds.kind !== "xvp") throw err;
        return load(null);
      }).then(publish, fail);
    }
  }
  entry.listeners.add(update);
  update(entry.track);
  return () => {
    entry.listeners.delete(update);
    if (entry.listeners.size || entries.get(key) !== entry) return;
    entries.delete(key);
    entry.dispose?.();
  };
}

/** Preserve actual observations only across adjacent indexed MCAP slices.
 * Never retain a handle to the previous package or reader. */
export function joinGpsTrack(previous: GpsTrack, current: GpsTrack): GpsTrack {
  if (current.error === "read" || current.error === "fields") return current;
  const first = Math.min(current.points[0]?.t ?? Infinity, current.invalidTimes[0] ?? Infinity);
  const carry = <T>(items: T[], time: (item: T) => number, next: T[]) => {
    const keep = Math.max(0, 32768 - next.length);
    return keep ? items.filter(item => time(item) < first).slice(-keep).concat(next) : next;
  };
  return gpsTrack(carry(previous.points, p => p.t, current.points),
    carry(previous.invalidTimes, t => t, current.invalidTimes), current.loading);
}
