import type { ChannelLike } from "../panels/registry";
import { functionNames, type DrivingState, type ParkingScene, type Point } from "./types.ts";
import assist from "../telemetry/modelWords.json" with {type:"json"};
import {record, safeKey, scalarFields, type Profile, type Rule} from "./profile.ts";
export { decodeApollo } from "./apollo.ts";
export {fieldNames, validateProfile, type Profile, type Rule} from "./profile.ts";
export interface DrivingRow { channel: ChannelLike; value: unknown; ns: number | bigint }

function family(c: ChannelLike) {
  const name = c.schemaName?.replace(/^(?:\.|\/)/, "").replaceAll("::", "/");
  if (name === "apollo.canbus.Chassis") return "apollo";
  if (name === "traxis.demo.Assist" || name === "traxis.demo.DrivingState") return name;
  if (/^autoware_(?:auto_)?vehicle_msgs\/(?:msg\/)?ControlModeReport$/.test(name ?? "")) return "control";
  if (/^autoware_adapi_v1_msgs\/(?:msg\/)?OperationModeState$/.test(name ?? "")) return "operation";
}

const signalPath = /^(?:(?:data|status|adas|parking)\.)?(?:driving_mode|control_mode|active_function|operation_mode|parking_state|parking_phase|apa_state|havp_state|takeover_request)$/;
const reportTopic = /(?:^|\/)(?:(?:adas|parking|driving)\/(?:state|status|function_state)|(?:apa|havp|avp|rpa)_(?:state|status)|(?:driving|control|operation)_mode|adas|takeover|parking_state)$/i;
// OEM exports include both PascalCase DBC signals and camelCase JSON fields.
function canonical(name:string) {
  if(name.length>64)return "";
  return name.replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}
function potential(c: ChannelLike) {
  return !!family(c) || reportTopic.test(c.topic) || c.paths?.some(p => signalPath.test(canonical(p)));
}
function scope(c: ChannelLike) {
  const parts = c.topic.split("/").filter(Boolean);
  const root = parts.findIndex(p => /^(?:adas|parking|vehicle|driving|apollo|api|dbc|hmi|canbus)$/i.test(p));
  return parts.slice(0, root < 0 ? -1 : root).join("/");
}
function matches(c: ChannelLike, r: Rule) {
  return c.topic === r.topic && (r.schema === undefined || r.schema === (c.schemaName ?? "")) &&
    (r.encoding === undefined || r.encoding === c.encoding);
}

/** Never pick the first vehicle or bind a duplicated topic by its temporary channel ID. */
export function candidates(channels: ChannelLike[], profile?: Profile): ChannelLike[] {
  const custom = new Set<ChannelLike>();
  const excludeAutomatic = new Set<string>();
  for (const r of profile?.rules ?? []) {
    excludeAutomatic.add(r.topic);
    const found = channels.filter(c => matches(c, r));
    if (found.length === 1) custom.add(found[0]);
  }
  const seen=new Set<string>();
  for(const c of channels){
    if(seen.has(c.topic))excludeAutomatic.add(c.topic);
    seen.add(c.topic);
  }
  const automatic = channels.filter(c => !excludeAutomatic.has(c.topic) && potential(c));
  const scopes = new Set((custom.size ? [...custom] : automatic).map(scope));
  if (scopes.size === 1) {
    for (const c of automatic) if (scopes.has(scope(c))) custom.add(c);
  }
  return [...custom];
}

function valueAt(value: unknown, path: string): unknown {
  for (const k of path.split(".")) {
    if (!safeKey(k) || !value || typeof value !== "object") return;
    value = Object.getOwnPropertyDescriptor(value, k)?.value;
  }
  return value;
}
function scalar(v: unknown): string | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v === "boolean") return String(v);
  if (typeof v === "string" && v.length <= 256 && v.trim()) return v.trim();
}
function decimal(v: unknown) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && /^-?\d+(?:\.\d+)?$/.test(v) && Number.isFinite(Number(v))) return Number(v);
}
function points(v: unknown, max: number): v is Point[] {
  return Array.isArray(v) && v.length <= max && v.every(p => record(p) && Number.isFinite(p.x) && Number.isFinite(p.y));
}
/** A raw scene is accepted only from the demo schema or an explicit mapping to
 * this contract. Reject malformed rings rather than shifting angular indices. */
function parkingScene(v: unknown): ParkingScene | undefined {
  if (!record(v)) return;
  const scene: ParkingScene = {};
  for (const k of ["planned", "actual", "prediction", "obstacles"] as const) {
    const path = v[k];
    if (points(path, 4096)) scene[k] = path;
  }
  if (Array.isArray(v.uss) && v.uss.length <= 128 && v.uss.every(d => Number.isFinite(d) && d >= 0)) {
    scene.uss = v.uss;
  }
  if (Array.isArray(v.slots) && v.slots.length <= 256) {
    const ids = new Set<string>();
    const slots: NonNullable<ParkingScene["slots"]> = [];
    for (const item of v.slots) {
      if (!record(item) || !points(item.corners, 16) || item.corners.length < 3) break;
      const id = scalar(item.id);
      if (!id || ids.has(id)) break;
      ids.add(id);
      slots.push({id, corners: item.corners, ...(typeof item.available === "boolean" && {available: item.available})});
    }
    if (slots.length === v.slots.length) scene.slots = slots;
  }
  return Object.keys(scene).length ? scene : undefined;
}

/** The same wire integer means different things in all three reports. */
const controlModes = ["NO_COMMAND", "AUTONOMOUS", "STEER_ONLY", "SPEED_ONLY", "MANUAL", "DISENGAGED", "NOT_READY"];
const operationModes = ["UNKNOWN", "STOP", "AUTONOMOUS", "LOCAL", "REMOTE"];
const apolloModes = ["MANUAL", "AUTONOMOUS", "STEER_ONLY", "SPEED_ONLY", "EMERGENCY"];
const apolloGears = ["N", "D", "R", "P", "L", "INVALID", "NONE"];
const modeNames: Record<string, string> = {
  AUTONOMOUS_STEER_ONLY: "STEER_ONLY", AUTONOMOUS_VELOCITY_ONLY: "SPEED_ONLY",
  AUTO_STEER_ONLY: "STEER_ONLY", AUTO_SPEED_ONLY: "SPEED_ONLY", EMERGENCY_MODE: "EMERGENCY",
  COMPLETE_MANUAL: "MANUAL", COMPLETE_AUTO_DRIVE: "AUTONOMOUS",
};
const gearNames: Record<string, string> = {
  GEAR_NEUTRAL: "N", GEAR_DRIVE: "D", GEAR_REVERSE: "R", GEAR_PARKING: "P", GEAR_LOW: "L",
  GEAR_INVALID: "INVALID", GEAR_NONE: "NONE",
};
function code(value: unknown, numbers: string[], names: Record<string, string> = {}) {
  const key = scalar(value);
  if (key === undefined) return;
  if (Object.hasOwn(names, key)) return names[key];
  return /^\d+$/.test(key) ? numbers[Number(key)] ?? key : key;
}

const aliases: Record<string, string> = {
  driving_mode: "control_mode", parking_state: "phase",
  apa_state: "phase", havp_state: "phase", parking_phase: "phase",
  lateral_control: "lateral", longitudinal_control: "longitudinal",
  takeover_reason: "reason", exit_reason: "reason",
  remaining_distance_m: "remaining_distance", progress_pct: "progress",
};
const functionFields = new Map<string, string>();
for (const key of functionNames) {
  functionFields.set(key, "functions." + key);
  functionFields.set(key.toLowerCase(), "functions." + key);
  functionFields.set(key.toLowerCase() + "_state", "functions." + key);
}
const direct = new Set<string>(scalarFields);
// The original AEB example emits localized values. Normalize the data at
// the boundary so changing the UI language does not affect the analysis.
const assistCodes = new Map(Object.values(assist).flatMap(words => [
  [words.manual, "MANUAL"], [words.assisted, "ASSISTED"], [words.standby, "STANDBY"],
  [words.following, "ACTIVE"], [words.keeping, "ACTIVE"], [words.braking, "ACTIVE"],
] as const));
type Fields = Map<string, unknown>;
function put(fields: Fields, key: string, value: unknown) {
  if (value == null) return;
  // A conflict remains unresolved until an explicit rule supplies the field.
  fields.set(key, fields.has(key) ? undefined : value);
}
function functions(fields: Fields, value: unknown) {
  if (!record(value)) return;
  for (const key of Object.keys(value)) {
    const field = functionFields.get(key) ?? functionFields.get(canonical(key));
    if (field) put(fields, field, value[key]);
  }
}
function auto(fields: Fields, row: DrivingRow) {
  const {channel, value: v} = row;
  if (!record(v)) return;
  const kind = family(channel);
  if (kind === "operation") {
    // Availability and transition flags do not state who is driving.
    put(fields, "operation_mode", code(v.mode, operationModes));
    put(fields, "control_enabled", v.is_autoware_control_enabled);
    put(fields, "in_transition", v.is_in_transition);
  } else if (kind === "control") {
    put(fields, "control_mode", code(v.mode, controlModes, modeNames));
  } else if (kind === "apollo") {
    put(fields, "control_mode", code(v.driving_mode ?? v.drivingMode, apolloModes, modeNames));
    put(fields, "gear", code(v.gear_location ?? v.gearLocation, apolloGears, gearNames));
    const error = scalar(v.error_code ?? v.errorCode);
    if (error && error !== "0" && error !== "NO_ERROR") {
      put(fields, "fault_code", error);
      if (error === "3" || error === "MANUAL_INTERVENTION") put(fields, "reason", "MANUAL_INTERVENTION");
    }
  } else if (kind === "traxis.demo.Assist") {
    for (const key of ["control_mode", "acc", "lka", "aeb"]) {
      const s = scalar(v[key]);
      if (s) put(fields, key === "control_mode" ? key : "functions." + key.toUpperCase(), assistCodes.get(s) ?? s);
    }
  } else {
    if (kind === "traxis.demo.DrivingState") put(fields, "scene", v.scene);
    // Arbitrary vendor fields need an explicit path. Accept named reports and
    // one conventional envelope without interpreting unqualified 'mode' numbers.
    for (const obj of [v, v.data, v.adas, v.parking, v.status]) {
      if (!record(obj)) continue;
      functions(fields, obj.functions);
      for (const key of Object.keys(obj)) {
        const k = direct.has(key) ? key : canonical(key);
        const field = direct.has(k) ? k : Object.hasOwn(aliases, k) ? aliases[k] : functionFields.get(k);
        if (field) put(fields, field, obj[key]);
      }
    }
  }
}

function assign(fields: Fields, rule: Rule, rows: DrivingRow[]) {
  const found = rows.filter(row => matches(row.channel, rule));
  const raw = found.length === 1 ? valueAt(found[0].value, rule.path) : undefined;
  const k = scalar(raw);
  const value = k !== undefined && rule.values && Object.hasOwn(rule.values, k) ? rule.values[k] : raw;
  // An absent explicitly mapped signal must never fall back to another topic.
  if (rule.field === "functions") {
    for (const name of functionNames) fields.delete("functions." + name);
    functions(fields, value);
  } else fields.set(rule.field, value);
}

const knownStates = new Set([
  ...controlModes, ...operationModes, ...apolloModes, ...functionNames, "ASSISTED", "SYSTEM", "HUMAN",
  "ACTIVE", "OFF", "STANDBY", "READY", "FAULT", "LIMITED", "SEARCHING", "SLOT_FOUND", "SLOT_SELECTED",
  "PLANNING", "WAIT_CONFIRM", "PARKING_IN", "PARKING_OUT", "PAUSED", "REPLANNING", "COMPLETED",
  "TAKEOVER", "ABORTED", "FAILED", "LEARNING", "LOCALIZING", "CRUISING", "LANE_CHANGE",
  "BRAKE_OVERRIDE", "STEERING_OVERRIDE", "DRIVER", "OBSTACLE", "LANE_MARKINGS", "VERTICAL", "PARALLEL", "ANGLED",
]);
function label(value: unknown) {
  const s = scalar(value);
  return s && knownStates.has(s.toUpperCase()) ? s.toUpperCase() : s;
}

/** Input is the caller's single-time snapshot, at most one past, nonexpired
 * decoded report per selected channel. Unknown enums remain visible verbatim. */
export function mapDriving(rows: DrivingRow[], profile?: Profile): DrivingState {
  const fields: Fields = new Map();
  for (const row of rows) auto(fields, row);
  for (const rule of profile?.rules ?? []) assign(fields, rule, rows);
  const state: DrivingState = {};
  for (const key of scalarFields) {
    const raw = fields.get(key);
    if (raw == null) continue;
    if (key === "progress" || key === "maneuvers" || key === "remaining_distance") {
      const n = decimal(raw);
      if (n != null && n >= 0 && (key !== "progress" || n <= 100) &&
          (key !== "maneuvers" || Number.isSafeInteger(n))) state[key] = n;
    } else if (key === "takeover_request" || key === "in_transition" || key === "control_enabled") {
      const v = scalar(raw);
      if (v === "true" || v === "1") state[key] = true;
      if (v === "false" || v === "0") state[key] = false;
    } else {
      const s = key === "target_slot_id" || key === "fault_code" ? scalar(raw) : label(raw);
      if (s) state[key] = s;
    }
  }
  // Partial control establishes only one axis. Assisted or emergency mode
  // alone does not determine authority. Never override missing manual bindings.
  const mode = state.control_mode;
  if (!fields.has("lateral") && (mode === "MANUAL" || mode === "AUTONOMOUS" || mode === "STEER_ONLY"))
    state.lateral = mode === "MANUAL" ? "HUMAN" : "SYSTEM";
  if (!fields.has("longitudinal") && (mode === "MANUAL" || mode === "AUTONOMOUS" || mode === "SPEED_ONLY"))
    state.longitudinal = mode === "MANUAL" ? "HUMAN" : "SYSTEM";
  for (const name of functionNames) {
    const s = label(fields.get("functions." + name));
    if (s) (state.functions ??= {})[name] = s;
  }
  const scene = parkingScene(fields.get("scene"));
  if (scene) state.scene = scene;
  return state;
}
