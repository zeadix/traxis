// This screen reads the resident XVP index only. Each block belongs to a
// track. Summing channel counts or splitting bytes between topics would
// double-count shared tracks or manufacture values the index doesn't have.
export interface IndexReader {
  tracks_json(): string;
  track_totals?(): BigUint64Array;
}

export interface TopicInfo {
  id: number;
  topic: string;
  encoding: string;
  schemaName?: string;
  kind?: string;
  trackId?: number;
}

interface Track {
  id: number;
  kind: string;
  blocks: number;
  codec?: string;
}
type Issue = "noBlocks" | "noMessages" | "noSpan" | "invalid" | "noRatio" | "noTopics";

export interface TrackStats extends Track {
  topics: TopicInfo[];
  messages?: number;
  blockBytes?: number;
  rawBytes?: number;
  storedBytes?: number;
  durationNs?: bigint;
  hz?: number;
  ratio?: number;
  issues: Issue[];
}

const safe = (n: bigint) => n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : undefined;

// A failed source, malformed index or unsupported implementation must not
// interrupt playback or report zero sizes.
export function trackAnalysis(source: IndexReader, channels: TopicInfo[]) {
  try {
    if (!source.track_totals) return;
    const meta: Track[] = JSON.parse(source.tracks_json());
    const totals = source.track_totals();
    if (!Array.isArray(meta) || totals.length !== meta.length * 7) return;
    const byId = new Map<number, TrackStats>();
    let bytes = 0n, raw = 0n, stored = 0n;
    let complete = true;
    for (const [i, track] of meta.entries()) {
      const offset = 7 * i;
      const {id, blocks} = track;
      if (byId.has(id) || !Number.isSafeInteger(id) || id < 0 || BigInt(id) !== totals[offset] ||
          !Number.isSafeInteger(blocks) || blocks < 0 || typeof track.kind !== "string") return;
      const messages = safe(totals[offset + 1]);
      const blockBytes = safe(totals[offset + 2]);
      const rawBytes = safe(totals[offset + 3]);
      const storedBytes = safe(totals[offset + 4]);
      const delta = totals[offset + 6] - totals[offset + 5];
      const durationNs = blocks && delta >= 0n ? delta : undefined;
      const issues: Issue[] = [];
      if (!blocks) issues.push("noBlocks");
      else if (messages === 0) issues.push("noMessages");
      if (messages === undefined || blockBytes === undefined || (blocks && !blockBytes) ||
          delta < 0n || (storedBytes !== undefined && blockBytes !== undefined && storedBytes > blockBytes))
        issues.push("invalid");
      else if (messages && messages > 1 && delta === 0n) issues.push("noSpan");
      const ratio = rawBytes && storedBytes && !issues.includes("invalid") ? rawBytes / storedBytes : undefined;
      if (blocks && ratio === undefined) {
        complete = false;
        if (!issues.includes("invalid")) issues.push("noRatio");
      }
      bytes += totals[offset + 2];
      raw += totals[offset + 3];
      stored += totals[offset + 4];
      byId.set(id, {
        ...track, topics: [], issues, messages, blockBytes, rawBytes, storedBytes, durationNs, ratio,
        hz: durationNs && messages && messages > 1 ? (messages - 1) * 1e9 / Number(durationNs) : undefined,
      });
    }
    const unassigned: TopicInfo[] = [];
    for (const ch of channels) {
      const track = ch.trackId != null ? byId.get(ch.trackId) : undefined;
      (track?.topics ?? unassigned).push(ch);
    }
    const tracks = [...byId.values()].sort((a,b) => (b.blockBytes ?? -1) - (a.blockBytes ?? -1) || a.id - b.id);
    for (const row of tracks) if (!row.topics.length) row.issues.push("noTopics");
    return {
      tracks, unassigned, bytes: safe(bytes),
      ratio: complete && safe(raw) && safe(stored) ? Number(raw) / Number(stored) : undefined,
    };
  } catch {
    return;
  }
}
