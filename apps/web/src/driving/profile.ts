import {functionNames, type DrivingState} from "./types.ts";

/** Topic identity survives recording changes. Optionally pin the schema and encoding too. */
export interface Rule {
  field: string;
  topic: string;
  path: string;
  values?: Record<string, string>;
  schema?: string;
  encoding?: string;
}
export interface Profile { name: string; rules: Rule[] }

export const scalarFields = [
  "control_mode", "operation_mode", "control_enabled", "in_transition", "lateral", "longitudinal", "active_function",
  "phase", "reason", "takeover_request", "event", "gear", "progress", "remaining_distance",
  "target_slot_id", "parking_type", "maneuvers", "fault_code",
] as const satisfies readonly (keyof DrivingState)[];
export const fieldNames: string[] = [...scalarFields, ...functionNames.map(key => "functions." + key), "scene", "functions"];

export type ObjectMap = Record<string, unknown>;
export function record(v: unknown): v is ObjectMap {
  if (typeof v !== "object" || v == null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}
export function safeKey(s: string) {
  return s !== "__proto__" && s !== "constructor" && s !== "prototype";
}
function text(s: unknown, max = 128): s is string {
  return typeof s === "string" && s !== "" && s.length <= max && s === s.trim() && !/[\x00-\x1f\x7f]/.test(s);
}
function plain(v: unknown, keys: string[]): v is ObjectMap {
  return record(v) && Object.keys(v).every(k => keys.includes(k));
}

/** Strict data-only import. No expressions, wildcard matching or inherited properties. */
export function validateProfile(raw: unknown): Profile {
  if (!plain(raw, ["name", "rules"]) || !text(raw.name) || !Array.isArray(raw.rules) || raw.rules.length > 64) {
    throw Error("profile");
  }
  const fields = new Set<string>();
  const rules: Rule[] = [];
  for (const item of raw.rules) {
    if (!plain(item, ["field", "topic", "path", "values", "schema", "encoding"]) ||
        !text(item.field) || !fieldNames.includes(item.field) || fields.has(item.field) ||
        !text(item.topic, 512) || !text(item.path, 512) ||
        item.path.split(".").some(k => !text(k) || !safeKey(k)) || item.path.split(".").length > 32 ||
        (item.schema !== undefined && item.schema !== "" && !text(item.schema, 512)) ||
        (item.encoding !== undefined && !text(item.encoding, 64))) throw Error("rule");
    const {field, topic, path} = item;
    const rule: Rule = {field, topic, path};
    fields.add(field);
    if (typeof item.schema === "string") rule.schema = item.schema;
    if (typeof item.encoding === "string") rule.encoding = item.encoding;
    if (item.values !== undefined) {
      if (field === "scene" || field === "functions" || !record(item.values) || Object.keys(item.values).length > 128) throw Error("values");
      const values: Record<string, string> = {};
      for (const [from, to] of Object.entries(item.values)) {
        if (!text(from) || !safeKey(from) || !text(to)) throw Error("enum");
        values[from] = to;
      }
      rule.values = values;
    }
    rules.push(rule);
  }
  if (fields.has("functions") && rules.some(r => r.field.startsWith("functions."))) throw Error("functions");
  const profile = {name: raw.name, rules};
  if (JSON.stringify(profile).length > 65_536) throw Error("profile");
  return profile;
}
