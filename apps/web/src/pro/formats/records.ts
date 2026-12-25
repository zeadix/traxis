/** Keep absolute timestamps as integers. The UI receives exact offsets from
 * this recording's first sample; the raw inspector retains original times. */
export type Fields = Record<string, unknown>;
export interface Sample {
  topic: string;
  schema: string;
  t: number;
  size: number;
  value: Fields;
}
export interface Report {
  skipped: number;
  unsupported: number;
  clock: string;
  unclocked: number;
}
export type Reason = "invalid" | "empty" | "limit" | "dictionary" | "unsupported" | "time";

export function reject(reason: Reason = "invalid"): never {
  throw new Error(reason);
}

const encoder = new TextEncoder();
export const text = new TextDecoder();
export const deg = 180 / Math.PI;
export const knots = 1852 / 3600;
export const wrap = (angle: number) => ((angle % 360) + 360) % 360;
export const fileLimit = 64 * 1024 * 1024;
const decodedLimit = 64 * 1024 * 1024;
const maxSamples = 250_000;
const ordinalStep = 100_000_000n;

export class Records {
  report: Report = { skipped: 0, unsupported: 0, clock: "", unclocked: 0 };
  private rows: { ns?: bigint; sample: Sample }[] = [];
  private topics = new Set<string>();
  private bytes = 0;

  add(topic: string, schema: string, ns: bigint | undefined, clock: string, fields: Fields) {
    if (ns !== undefined) {
      if (this.report.clock && this.report.clock !== clock) reject("time");
      this.report.clock = clock;
    } else this.report.unclocked++;
    this.topics.add(topic);
    if (this.rows.length >= maxSamples || this.topics.size > 1024) reject("limit");
    // The professional-panel merger treats duplicate keys as ambiguous. Keep
    // absent attributes absent and serialize IEEE non-finite values as null.
    const json = JSON.stringify({ ...fields, source_ns: ns?.toString(), source_clock: ns === undefined ? "sequence" : clock });
    const size = encoder.encode(json).byteLength;
    this.bytes += size;
    if (size > 512 * 1024 || this.bytes > decodedLimit) reject("limit");
    this.rows.push({ ns, sample: { topic, schema, value:JSON.parse(json), size, t: 0 } });
  }

  finish() {
    if (!this.rows.length) reject(this.report.unsupported ? "unsupported" : "empty");
    // Logs without a capture clock (e.g. plain AIS streams) use an explicitly
    // marked index timeline. Never subtract boot times from Unix timestamps.
    const first = this.rows.find(r => r.ns !== undefined)?.ns;
    if (first === undefined) this.report.clock = "sequence";
    let previous = first ?? 0n;
    let origin = previous;
    for (const [i, r] of this.rows.entries()) {
      if (r.ns===undefined && first!==undefined) r.sample.value.source_clock="adjacent";
      r.ns ??= first === undefined ? BigInt(i) * ordinalStep : previous;
      previous = r.ns;
      if (previous < origin) origin = previous;
    }
    const samples = this.rows.map(r => {
      r.sample.t = Number(r.ns! - origin);
      if (!Number.isSafeInteger(r.sample.t)) reject("time");
      return r.sample;
    }).sort((a,b) => a.t - b.t);
    return { samples, report: this.report };
  }
}

export function number(s?: string) {
  if (s && /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(s)) {
    const v = Number(s);
    if (Number.isFinite(v)) return v;
  }
}

/** Both candump decimal seconds and CANboat ISO timestamps. */
export function stamp(s: string): bigint | undefined {
  const decimal = /^(\d{1,12})(?:\.(\d{1,9}))?$/.exec(s);
  if (decimal) return BigInt(decimal[1]) * 1_000_000_000n + BigInt((decimal[2] ?? "").padEnd(9, "0"));
  const iso = /^(\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(Z|[+-]\d\d:\d\d)?$/.exec(s);
  if (iso) {
    const ms = Date.parse(iso[1] + (iso[3] ?? "Z"));
    if (Number.isFinite(ms)) return BigInt(ms) * 1_000_000n + BigInt((iso[2] ?? "").padEnd(9, "0"));
  }
}

export function *lines(data: Uint8Array) {
  let start = 0;
  for (let i = 0; i <= data.length; i++) {
    if (i - start > 65536) reject("limit");
    if (i === data.length || data[i] === 10) {
      const line = text.decode(data.subarray(start, i)).trim();
      if (line) yield line;
      start = i + 1;
    }
  }
}
