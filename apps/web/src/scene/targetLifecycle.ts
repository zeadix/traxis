import { readDetections, detectionLimit } from "./detectionPairs.ts";

export type LifecycleMode = "scene" | "snapshot";
export interface LifecycleInput {
  mode: LifecycleMode;
  id: string;
  list: string;
  key: string;
  gapNs: bigint;
  trustHeaderClock: boolean;
}

export type LifecycleEnd = "deleted" | "expired" | "absent" | "gap" | "invalid" | "end" | "limit";
export interface LifecycleSpan {
  fromNs: string;
  lastSeenNs: string;
  untilNs: string;
  reason: LifecycleEnd;
  observations: number;
  frameId?: string;
  headerNs?: string;
  deadlineNs?: string;
  deadlineClock?: "log" | "header";
}
type Active = Omit<LifecycleSpan, "reason" | "untilNs">;
type Dictionary = Record<string, unknown>;
type SceneObservation = { frameId?: string; header?: bigint; lifetime?: bigint };
export type TargetObservation =
  | { kind: "scene"; deleted: boolean; entity?: SceneObservation }
  | { kind: "snapshot"; present: boolean }
  | { kind: "invalid" }
  | { kind: "limit" };

const billion = 1_000_000_000n;
const deletionTypes = new Set<unknown>([0, 1, "0", "1", "MATCHING_ID", "ALL"]);
const ownRecord = (value: unknown): value is Dictionary =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function unsigned(value: unknown): bigint | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === "string" && /^\d{1,20}$/.test(value)) return BigInt(value);
}

function stamp(value: unknown): bigint | undefined {
  if (!ownRecord(value)) return;
  // Default-valued components can be absent from a decoded SceneUpdate.
  const seconds = unsigned(value.sec ?? value.seconds ?? 0);
  const nanos = unsigned(value.nsec ?? value.nanosec ?? value.nanos ?? 0);
  if (seconds !== undefined && nanos !== undefined && nanos < billion) return seconds * billion + nanos;
}

function sceneMessage(value: unknown, id: string) {
  if (!ownRecord(value)) throw new Error("scene");
  const entities = value.entities ?? [];
  const removals = value.deletions ?? [];
  if (!Array.isArray(entities) || !Array.isArray(removals)) throw new Error("scene");
  if (entities.length + removals.length > detectionLimit) throw new LifecycleLimit();
  const matches = entities.filter((item): item is Dictionary => ownRecord(item) && item.id === id);
  if (matches.length > 1 ||
      !removals.every(item => ownRecord(item) && deletionTypes.has(item.type ?? 0)))
    throw new Error("ambiguous");
  const entity = matches[0];
  const deleted = removals.some(item => [1, "1", "ALL"].includes(item.type) || item.id === id);
  if (!entity) return { deleted };
  const header = stamp(entity.timestamp), lifetime = stamp(entity.lifetime);
  if ((entity.timestamp != null && header === undefined) || (entity.lifetime != null && lifetime === undefined))
    throw new Error("clock");
  return { deleted, entity: { header, lifetime, frameId:typeof entity.frame_id === "string" ? entity.frame_id : undefined } };
}

export class LifecycleLimit extends Error {}

// A binary worker sends just the target observation back to the UI; unrelated
// objects, geometry and byte fields do not cross the worker boundary.
export function inspectTargetValue(input: LifecycleInput, value: unknown): TargetObservation {
  try {
    if (input.mode === "scene") return { kind:"scene", ...sceneMessage(value, input.id) };
    const result = readDetections(value, { list:input.list, key:input.key, renderId:"" });
    const hits = result.detections.filter(item => item.key === input.id).length;
    if (hits > 1 || (!hits && result.unidentified)) throw new Error("ambiguous");
    return { kind:"snapshot", present:hits === 1 };
  } catch (error) {
    if (error instanceof LifecycleLimit || (error instanceof Error && error.message === "limit")) return { kind:"limit" };
    return { kind:"invalid" };
  }
}

export class TargetLifecycle {
  private input: LifecycleInput;
  private active?: Active;
  private seen?: bigint;
  private finished = false;
  private afterGap = false;
  readonly spans: LifecycleSpan[] = [];
  invalid = 0;
  gaps = 0;
  observations = 0;

  constructor(input: LifecycleInput) {
    this.input = input;
  }

  get lastMessageNs() { return this.seen?.toString(); }

  private close(at: bigint, reason: LifecycleEnd) {
    if (!this.active) return;
    const start = BigInt(this.active.fromNs);
    this.spans.push({ ...this.active, untilNs:(at < start ? start : at).toString(), reason });
    this.active = undefined;
  }

  private expire(at: bigint) {
    const span = this.active;
    if (!span?.deadlineNs || span.deadlineClock !== "log") return;
    const deadline = BigInt(span.deadlineNs);
    if (at > deadline) this.close(deadline, "expired");
  }

  private observe(at: bigint, entity?: SceneObservation) {
    const previous = this.active;
    const { header, lifetime, frameId } = entity ?? {};
    const knownHeader = header !== undefined && header > 0n ? header : undefined;
    // An explicitly different clock cannot be combined with the log clock
    // without confirmation. Retain its declared deadline in the report.
    const sharedClock = knownHeader === undefined || knownHeader === at || this.input.trustHeaderClock;
    const deadline = lifetime !== undefined && lifetime > 0n ? (knownHeader ?? at) + lifetime : undefined;
    this.active = {
      fromNs:previous?.fromNs ?? at.toString(), lastSeenNs:at.toString(),
      observations:(previous?.observations ?? 0) + 1,
      frameId,
      headerNs:knownHeader?.toString(), deadlineNs:deadline?.toString(),
      deadlineClock:deadline === undefined ? undefined : sharedClock ? "log" : "header",
    };
    this.observations++;
  }

  append(ns: string, value?: unknown) {
    this.appendObservation(ns, inspectTargetValue(this.input, value));
  }

  appendObservation(ns: string, observation: TargetObservation) {
    if (this.finished) throw new Error("finished");
    const at = BigInt(ns);
    const previous = this.seen;
    if (previous !== undefined && at < previous) throw new Error("unordered");
    this.expire(at);
    if (!this.afterGap && this.input.mode === "snapshot" && this.input.gapNs > 0n && previous !== undefined &&
        at - previous > this.input.gapNs) {
      this.gaps++;
      this.close(previous, "gap");
    }
    this.seen = at;
    this.afterGap = false;
    switch (observation.kind) {
      case "scene":
        // Deletions take effect before new entities in the same log record.
        if (observation.deleted) this.close(at, "deleted");
        if (observation.entity) this.observe(at, observation.entity);
        break;
      case "snapshot":
        if (observation.present) this.observe(at);
        else this.close(at, "absent");
        break;
      case "invalid":
        this.invalid++;
        this.close(previous ?? at, "invalid");
        break;
      case "limit":
        throw new LifecycleLimit();
    }
  }

  skip() {
    if (!this.afterGap) this.gaps++;
    if (this.active) this.close(BigInt(this.active.lastSeenNs), "gap");
    this.afterGap = true;
  }

  finish(at: bigint, reason: "end" | "limit") {
    if (reason === "end" && this.input.mode === "scene") this.expire(at);
    // A scan ending or a budget cutoff does not prove the object disappeared.
    if (this.active) this.close(BigInt(this.active.lastSeenNs), reason);
    this.finished = true;
  }
}
