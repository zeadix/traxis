export interface DetectionBinding {
  list: string;
  key: string;
  renderId: string;
}

export interface Detection {
  key: string;
  renderId?: string;
}
export interface DetectionPair {
  key: string;
  status: "paired" | "a-only" | "b-only" | "ambiguous";
  a: Detection[];
  b: Detection[];
}
export const detectionLimit = 5000;

function field(value: unknown, path: string): unknown {
  if (!path) return value;
  for (const part of path.split(".")) {
    if (!part || !value || typeof value !== "object" || !Object.hasOwn(value, part)) return;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

function identifier(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  if (typeof value === "string" && value.trim() && value.length <= 256) return value;
}

export function readDetections(value: unknown, binding: DetectionBinding) {
  const list = field(value, binding.list);
  if (!Array.isArray(list)) throw new Error("array");
  if (list.length > detectionLimit) throw new Error("limit");
  const detections: Detection[] = [];
  let unidentified = 0;
  for (const item of list) {
    const key = identifier(field(item, binding.key));
    if (key === undefined) {
      unidentified++;
      continue;
    }
    detections.push({ key, renderId: binding.renderId ? identifier(field(item, binding.renderId)) : undefined });
  }
  return { detections, unidentified };
}

export function pairDetections(a: Detection[], b: Detection[]): DetectionPair[] {
  const rows = new Map<string, DetectionPair>();
  for (const [side, values] of [["a", a], ["b", b]] as const) {
    for (const value of values) {
      let row = rows.get(value.key);
      if (!row) {
        row = { key: value.key, status: "ambiguous", a: [], b: [] };
        rows.set(value.key, row);
      }
      row[side].push(value);
    }
  }
  for (const row of rows.values()) {
    if (row.a.length > 1 || row.b.length > 1) continue;
    row.status = row.a.length && row.b.length ? "paired" : row.a.length ? "a-only" : "b-only";
  }
  return [...rows.values()].sort((x, y) => x.key.localeCompare(y.key));
}

/** Only score complete lists with unique IDs and an explicitly designated reference. */
export function scoreDetections(counts: Record<DetectionPair["status"], number>, unidentified: number) {
  if (counts.ambiguous || unidentified) return;
  const truePositive = counts.paired;
  const missed = counts["a-only"];
  const falsePositive = counts["b-only"];
  const actual = truePositive + missed;
  const predicted = truePositive + falsePositive;
  return { missed, falsePositive, precision:predicted ? truePositive / predicted : null,
    recall:actual ? truePositive / actual : null };
}
