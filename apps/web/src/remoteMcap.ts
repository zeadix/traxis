import { mcapParts, SequenceError } from "./mcapSequence.ts";
// Indexed, chunked MCAP. All file positions are checked before converting to
// Number. Nanosecond times stay bigint until displayed as relative seconds.
const MiB = 1024 * 1024;
const LIMIT = 16 * MiB;
const LOCAL_CHUNK_LIMIT = 64 * MiB;
const MAGIC = [137, 77, 67, 65, 80, 48, 13, 10];
function valid(test: unknown, reason = "Invalid MCAP index"): asserts test {
  if (!test) throw new Error(reason);
}
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.length);
const u64 = (b: Uint8Array, p: number) => view(b).getBigUint64(p, true);
function size(b: Uint8Array, p: number) {
  const n = Number(u64(b, p));
  valid(Number.isSafeInteger(n));
  return n;
}
function join(parts: Uint8Array[]) {
  const result = new Uint8Array(parts.reduce((n, b) => n + b.length, 0));
  let pos = 0;
  for (const b of parts) {
    result.set(b, pos);
    pos += b.length;
  }
  return result;
}
type Chunk = { start: bigint; end: bigint; offset: number; length: number; raw: number; channels?: Uint16Array };
export type TfContext = { ids: number[]; chunks: Uint8Array<ArrayBuffer>[] };
export type TfSample = { id: number; time: bigint; bytes: Uint8Array<ArrayBuffer> };
export type McapWindow = {
  xvp?: boolean;
  originNs: number;
  endNs: number;
  fromNs: number;
  toNs: number;
  nextNs: number;
  schemas: Map<number, string>;
  counts: Map<number, number>;
  first: number;
  next: number;
  total: number;
  from: number;
  to: number;
  duration: number;
  sourceSize: number;
  received: number;
};
export type McapPosition = { index: number; backward?: boolean } | { seconds: number };
export type McapSource = string | File;
export type ReadProgress = (phase: "index" | "read" | "convert" | "open", bytes: number, total?: number) => void;
export class MissingIndex extends Error {}
export class OversizedChunk extends Error {}

// Read only the requested local slice. Cancellation stops an in-flight read,
// not just the subsequent conversion.
export async function readLocalBytes(blob: Blob, signal: AbortSignal, report?: (bytes: number) => void) {
  signal.throwIfAborted();
  const out = new Uint8Array(blob.size);
  const reader = blob.stream().getReader();
  const cancel = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", cancel, {once:true});
  try {
    let used = 0;
    while (true) {
      const {done, value} = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      out.set(value, used);
      used += value.length;
      report?.(used);
    }
    valid(used === blob.size);
    return out;
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

// Only reuse metadata when the server supplies a strong validator. The first
// 17-byte read of each navigation checks both the ETag and source length.
type Index = {
  url: McapSource;
  etag: string;
  sourceSize: number;
  metadata: Uint8Array[];
  localHeader?: [Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>];
  chunks: Chunk[];
  latestEnds: Float64Array;
  end: bigint;
  schemas: Map<number, string>;
  counts: Map<number, number>;
  tfChunks: Map<number, number[]>;
  recent: Map<Chunk, Uint8Array<ArrayBuffer>>;
  duration: number;
};
let cached: Index | undefined;
export function clearMcapIndex() {
  cached = undefined;
}

export async function readMcapWindow(url: McapSource, position: McapPosition, signal: AbortSignal, speculative = false, progress?: ReadProgress) {
  let phase: "index" | "read" = "index";
  const local = typeof url !== "string";
  let planned: number | undefined;
  let sourceSize = typeof url === "string" ? 0 : url.size,
    received = 0,
    etag = "";
  async function range(start: number, length: number) {
    signal.throwIfAborted();
    valid(length > 0 && length <= (local ? LOCAL_CHUNK_LIMIT : LIMIT) && Number.isSafeInteger(start + length));
    if (typeof url !== "string") {
      valid(start >= 0 && start + length <= sourceSize);
      const block = await readLocalBytes(url.slice(start, start + length), signal, n => progress?.(phase,received+n,planned));
      received += length;
      return block;
    }
    const headers = new Headers({ Range: "bytes=" + start + "-" + (start + length - 1) });
    if (etag) headers.set("If-Range", etag);
    const response = await fetch(url, { headers, signal });
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get("content-range") ?? "");
    const total = Number(match?.[3]);
    const tag = response.headers.get("etag") ?? "";
    if (
      !response.body ||
      response.status !== 206 ||
      !match ||
      !Number.isSafeInteger(total) ||
      (sourceSize && total !== sourceSize) ||
      (etag && tag !== etag) ||
      +match[1] !== start ||
      +match[2] !== +match[1] + length - 1 ||
      +match[2] >= total
    ) {
      await response.body?.cancel();
      throw new Error("MCAP requires stable HTTP 206 ranges and exposed Content-Range");
    }
    sourceSize = total;
    if (tag.startsWith('"')) etag = tag;
    const reader = response.body.getReader();
    const out = new Uint8Array(length);
    let used = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        valid(used + value.length <= length);
        out.set(value, used);
        used += value.length;
      }
      valid(used === length);
      received += used;
      return out;
    } finally {
      await reader.cancel();
    }
  }
  // A File is an immutable snapshot. During sequential prefetch avoid two
  // tiny filesystem reads before every data range. HTTP still checks ETag.
  signal.throwIfAborted();
  const prefix = speculative && local && cached?.url === url ? cached.localHeader : undefined;
  const header = prefix?.[0] ?? await range(0, 17);
  valid(sourceSize >= 54 && MAGIC.every((v, i) => header[i] === v) && header[8] === 1 && size(header, 9) <= 65536);
  // Cap cumulative object/array allocations for the composite index. A large
  // file with few chunks stays cheap. Segment bytes never count as index data.
  const segments = typeof url === "string" ? undefined : mcapParts(url);
  let sequenceBudget = 128 * MiB;
  function reserveIndex(n:number) {
    if (segments && (sequenceBudget -= n) < 0) throw new SequenceError("budget");
  }
  type ReadRange = typeof range;
  async function parseIndex(sourceSize: number, range: ReadRange): Promise<Index> {
    const tail = await range(sourceSize - 37, 37);
    valid(tail[0] === 2 && size(tail, 1) === 20 && MAGIC.every((v, i) => tail[29 + i] === v));
    const summaryAt = size(tail, 9),
      summaryEnd = size(tail, 17) || sourceSize - 37;
    if (!summaryAt) throw new MissingIndex("MCAP requires a summary");
    valid(summaryAt > 17 && summaryEnd <= sourceSize - 37 && summaryAt < summaryEnd, "Invalid MCAP summary");
    // Large local recordings may have a summary larger than a playback
    // window. Read one page at a time, skipping unrelated record bodies.
    const pageSize = local ? MiB : LIMIT;
    valid(local || summaryEnd - summaryAt <= LIMIT);
    let base = summaryAt, metadataBytes = 0;
    let summary = await range(base, Math.min(pageSize, summaryEnd - base));
    const counts = new Map<number, number>();
    const metadata: Uint8Array[] = [],
      chunks: Chunk[] = [];
    for (let cursor = summaryAt; cursor < summaryEnd;) {
      valid(cursor + 9 <= summaryEnd);
      if (cursor + 9 > base + summary.length) {
        base = cursor;
        summary = await range(base, Math.min(pageSize, summaryEnd - base));
      }
      let i = cursor - base;
      const op = summary[i], length = 9 + size(summary, i+1);
      valid(cursor + length <= summaryEnd);
      if ((op === 3 || op === 4 || op === 8 || op === 11) && i + length > summary.length) {
        valid(length <= LIMIT);
        base = cursor;
        summary = await range(base, Math.min(Math.max(length,pageSize),summaryEnd-base));
        i = 0;
      }
      const p = i + 9, end = i + length;
      if (op === 3 || op === 4) {
        reserveIndex(256);
        metadataBytes += length;
        valid(metadataBytes <= LIMIT);
        metadata.push(summary.slice(i, end));
      }
      if (op === 11 && length >= 55) {
        const countBytes = view(summary).getUint32(p + 42, true);
        valid(countBytes % 10 === 0 && p + 46 + countBytes <= end);
        for (let j = p + 46; j < p + 46 + countBytes; j += 10)
          counts.set(view(summary).getUint16(j, true), size(summary, j+2));
      }
      if (op === 8) {
        valid(end - p >= 64);
        const offsets = view(summary).getUint32(p + 32, true);
        valid(offsets % 10 === 0 && offsets <= end - p - 64);
        reserveIndex(256 + offsets * 2);
        const c: Chunk = {
          start: u64(summary, p),
          end: u64(summary, p + 8),
          offset: size(summary, p + 16),
          length: size(summary, p + 24),
          raw: size(summary, end - 8),
        };
        valid(c.start <= c.end && c.offset >= 17 && c.length >= 49 && c.offset + c.length <= summaryAt);
        if (offsets) {
          c.channels = new Uint16Array(offsets / 10);
          for (let j = 0; j < c.channels.length; j++)
            c.channels[j] = view(summary).getUint16(p + 36 + j * 10, true);
        }
        chunks.push(c);
      }
      cursor += length;
    }
    if (!chunks.length || !metadata.some(x => x[0] === 4))
      throw new MissingIndex("MCAP requires ChunkIndex and repeated channels");
    chunks.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.offset - b.offset));
    // Overlapping chunks can end out of order. The prefix maximum preserves
    // the first eligible chunk while allowing binary search on each seek.
    let end = chunks[0].end;
    const latestEnds = Float64Array.from(chunks, c => {
      if (c.end > end) end = c.end;
      return Number(end - chunks[0].start) / 1e9;
    });
    const duration = latestEnds[latestEnds.length - 1];
    // The summary is recording-wide. Per-window manifests only describe
    // channels that actually carried messages during that conversion.
    const text = new TextDecoder();
    const readString = (b: Uint8Array, p: number) => {
      const end = p + 4 + view(b).getUint32(p, true);
      valid(end <= b.length);
      return text.decode(b.subarray(p + 4, end));
    };
    const names = new Map<number, string>(), schemas = new Map<number, string>();
    const tfChunks = new Map<number, number[]>();
    for (const b of metadata) if (b[0] === 3)
      names.set(view(b).getUint16(9, true), readString(b, 11));
    for (const b of metadata) if (b[0] === 4) {
      const id = view(b).getUint16(9, true);
      const schema = names.get(view(b).getUint16(11, true)) ?? "";
      schemas.set(id, schema);
      const topic = readString(b, 13);
      if (/Frame_?Transforms?$|(^|\/)TFMessage$/i.test(schema) || /(^|\/)tf(_static)?(\/|$)|frame_?transform/i.test(topic))
        tfChunks.set(id, []);
    }
    for (const [i,chunk] of chunks.entries()) {
      if (chunk.channels) {
        for (const id of chunk.channels) tfChunks.get(id)?.push(i);
        delete chunk.channels;
      }
    }
    const data: Index = { url, etag, sourceSize, metadata, chunks, duration, latestEnds, end, schemas, counts, tfChunks, recent: new Map() };
    return data;
  }
  async function collectIndex(): Promise<Index> {
    const parts = segments;
    if (!parts) return parseIndex(sourceSize, range);
    // The selected order only determines physical byte offsets. Sort by
    // recorded time, never by filename, mtime or the picker selection order.
    let offset = 0;
    const indexes: Index[] = [];
    const same = (a: Uint8Array, b: Uint8Array) =>
      a.length === b.length && a.every((v, i) => v === b[i]);
    let profile: Uint8Array | undefined;
    for (const part of parts) {
      reserveIndex(4096);
      const physical = (pos: number, n: number) => {
        valid(pos >= 0 && pos + n <= part.size);
        return range(offset + pos, n);
      };
      valid(part.size >= 54);
      const prefix = offset ? await physical(0, 17) : header;
      valid(MAGIC.every((v, i) => prefix[i] === v) && prefix[8] === 1 &&
        size(prefix, 9) >= 8 && size(prefix, 9) <= 65536);
      const body = await physical(17, size(prefix, 9));
      const profileLen = view(body).getUint32(0, true);
      valid(profileLen <= body.length - 8);
      const name = body.subarray(4, 4 + profileLen);
      if (profile && !same(profile, name)) throw new SequenceError("incompatible");
      profile ??= name;
      const segment = await parseIndex(part.size, physical);
      const expected = indexes[0]?.metadata;
      if (expected) {
        // Schema and channel IDs are referenced from inside compressed chunks.
        // Refuse to remap, reinterpret or silently drop differing definitions.
        if (expected.length !== segment.metadata.length ||
            !expected.every((m, i) => same(m, segment.metadata[i]))) throw new SequenceError("incompatible");
        segment.metadata = expected;
        segment.schemas = indexes[0].schemas;
      }
      for (const c of segment.chunks) c.offset += offset;
      indexes.push(segment);
      offset += part.size;
    }
    indexes.sort((a,b) => a.chunks[0].start < b.chunks[0].start ? -1 : 1);
    const first = indexes[0];
    const origin = first.chunks[0].start;
    const chunks: Chunk[] = [];
    const counts = new Map<number, number>();
    const tfChunks = new Map<number, number[]>();
    const counted = indexes.every(s => s.counts.size);
    let end = -1n;
    for (const segment of indexes) {
      if (segment.chunks[0].start <= end) throw new SequenceError("overlap");
      if (counted) for (const [id,n] of segment.counts) {
        const count = (counts.get(id) ?? 0) + n;
        valid(Number.isSafeInteger(count));
        counts.set(id, count);
      }
      for (const [id,indices] of segment.tfChunks) {
        const row = tfChunks.get(id) ?? [];
        for (const i of indices) row.push(i + chunks.length);
        tfChunks.set(id, row);
      }
      for (const chunk of segment.chunks) chunks.push(chunk);
      end = segment.end;
    }
    let lastEnd = origin;
    const latestEnds = Float64Array.from(chunks, c => {
      if (c.end > lastEnd) lastEnd = c.end;
      return Number(lastEnd - origin) / 1e9;
    });
    return {...first, sourceSize, counts, chunks, end, tfChunks, latestEnds, duration: Number(end - origin) / 1e9};
  }
  async function readIndex(): Promise<Index> {
    const reusable = typeof url !== "string" || !!etag;
    if (reusable && cached?.url === url && cached.etag === etag && cached.sourceSize === sourceSize) return cached;
    cached = undefined;
    const data = await collectIndex();
    if (reusable && !signal.aborted) cached = data;
    return data;
  }
  const catalog = await readIndex();
  const { chunks, duration, metadata, latestEnds, end: recordingEnd, schemas, counts, tfChunks, recent } = catalog;
  const seconds = (ts: bigint) => Number(ts - chunks[0].start) / 1e9;

  const backwards = "backward" in position && position.backward;
  let index = "index" in position ? position.index : 0;
  if ("seconds" in position) {
    valid(Number.isFinite(position.seconds));
    let upper = chunks.length - 1;
    while (index < upper) {
      const mid = Math.floor((index + upper) / 2);
      if (latestEnds[mid] >= position.seconds) upper = mid;
      else index = mid + 1;
    }
  }
  valid(Number.isInteger(index) && index >= 0 && index < chunks.length);
  let bytes = 0,
    raw = 0;
  const selected: Chunk[] = [];
  // Some recorders write one chunk per message. Sixty-four of those
  // may cover just milliseconds. Coalesce dense local runs up to one
  // second without increasing the byte limits or the HTTP request count.
  const maxChunks = local ? 2048 : 64;
  let start = chunks[index].start, endTime = chunks[index].end;
  for (let i = index; i >= 0 && i < chunks.length && selected.length < maxChunks; i += backwards ? -1 : 1) {
    if (selected.length >= 64 && endTime - start >= 1_000_000_000n) break;
    const c = chunks[i];
    const budget = local && !selected.length ? LOCAL_CHUNK_LIMIT : LIMIT;
    if (bytes + c.length > budget || raw + c.raw > budget) break;
    selected.push(c);
    if (c.start < start) start = c.start;
    if (c.end > endTime) endTime = c.end;
    bytes += c.length;
    raw += c.raw;
  }
  if (!selected.length) throw new OversizedChunk("MCAP chunk exceeds window budget");
  // Limit overlap with a playing window. Never shorten a page just because it was prefetched.
  if (speculative) valid(Math.max(bytes, raw) <= (local ? LIMIT : 4 * MiB), "Skip large speculative window");
  if (backwards) selected.reverse();
  const first = backwards ? index - selected.length + 1 : index;

  // For each TF stream, look up the last preceding chunk by channel,
  // including sparse /tf_static on a distant seek. Retain only TF-bearing
  // chunks from the previous read, within a separate bounded context budget.
  const prior = new Set<Chunk>(), keep = new Set<Chunk>();
  let contextBytes = 0, keepBytes = 0;
  const limit = 8 * MiB;
  for (const indices of tfChunks.values()) {
    const findBefore = (at: number) => {
      if (!indices.length) return at - 1;
      let lo = 0, hi = indices.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (indices[mid] < at) lo = mid + 1;
        else hi = mid;
      }
      return lo ? indices[lo - 1] : -1;
    };
    const before = chunks[findBefore(first)];
    if (before && !prior.has(before) && prior.size < 8 && contextBytes + Math.max(before.raw,before.length) <= limit) {
      contextBytes += Math.max(before.raw,before.length);
      prior.add(before);
    }
    const latest = chunks[findBefore(first + selected.length)];
    if (latest && !keep.has(latest) && keep.size < 8 && keepBytes + latest.length <= limit) {
      keepBytes += latest.length;
      keep.add(latest);
    }
  }
  phase = "read";
  const runs: {begin:number; end:number; chunks:Chunk[]}[] = [];
  // Merge adjacent requests (typically separated only by message indexes).
  // Chunk timestamps need not follow disk order. Read in file order,
  // then assemble the segment in timestamp order. Cap gap bytes as well.
  const blocks = new Map<Chunk, typeof header>();
  const ordered = [...selected];
  for (const chunk of prior) {
    const hit = recent.get(chunk);
    if (hit) blocks.set(chunk, hit);
    else ordered.push(chunk);
  }
  if (local || prior.size) ordered.sort((a,b) => a.offset-b.offset);
  let gapBudget = 4 * MiB;
  for (let i = 0; i < ordered.length; ) {
    const begin = ordered[i].offset;
    let end = begin + ordered[i].length,
      j = i + 1;
    while (j < ordered.length) {
      const c = ordered[j];
      const gap = c.offset - end;
      if (gap < 0 || gap > Math.min(65536, gapBudget) || c.offset + c.length - begin > LIMIT) break;
      gapBudget -= gap;
      end = c.offset + c.length;
      j++;
    }
    runs.push({begin,end,chunks:ordered.slice(i,j)});
    i = j;
  }
  planned = received + (prefix ? 0 : size(header,9)) + runs.reduce((n,run)=>n+run.end-run.begin,0);
  const library = prefix?.[1] ?? await range(17, size(header, 9));
  if (local && !prefix) catalog.localHeader = [header, library];
  const parts = [header, library];
  for (const {begin,end,chunks:group} of runs) {
    const block = await range(begin, end - begin);
    for (const c of group) {
      const chunk = block.subarray(c.offset - begin, c.offset - begin + c.length);
      valid(
        chunk[0] === 6 &&
          size(chunk, 1) === chunk.length - 9 &&
          size(chunk, 25) === c.raw &&
          u64(chunk, 9) === c.start &&
          u64(chunk, 17) === c.end,
      );
      blocks.set(c, chunk);
    }
  }
  for (const c of selected) parts.push(blocks.get(c)!);
  const dataEnd = new Uint8Array(13);
  dataEnd.set([15, 4]);
  parts.push(dataEnd);
  const offset = parts.reduce((v, b) => v + b.length, 0);
  const footer = new Uint8Array(37);
  footer.set([2, 20]);
  footer.set(MAGIC, 29);
  view(footer).setBigUint64(9, BigInt(offset), true);
  view(footer).setBigUint64(17, BigInt(offset + metadata.reduce((v, b) => v + b.length, 0)), true);
  view(footer).setUint32(25, 0, true);
  const context: TfContext = {
    ids: [...tfChunks.keys()],
    chunks: [...prior].map(c => blocks.get(c)!.slice(9)),
  };
  if (!signal.aborted) {
    recent.clear();
    for (const c of keep) {
      const block = blocks.get(c);
      if (block) recent.set(c, block.slice());
    }
  }
  const info: McapWindow = {
    originNs: Number(chunks[0].start),
    endNs: Number(recordingEnd),
    nextNs: Number(chunks[first + selected.length]?.start ?? recordingEnd),
    fromNs: Number(selected[0].start),
    toNs: Number(endTime),
    schemas, counts,
    first,
    next: first + selected.length,
    total: chunks.length,
    from: seconds(selected[0].start),
    to: selected.reduce((v, c) => Math.max(v, seconds(c.end)), 0),
    duration,
    sourceSize,
    received,
  };
  return { bytes: join([...parts, ...metadata, footer]), info, context };
}
