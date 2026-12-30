import type {ChannelLike, PanelType} from "../panels/registry";
import {obj} from "../robot/robotData.ts";

const storageKey = "traxis.deviceRules.v1";
const MAX_RULES = 64;
export const deviceRulesChanged = "traxis:device-rules-changed";

type FieldRules = Record<string, unknown>;
type Rule = { key: string; structure: string; value: unknown };

function loadRules(): Rule[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    if (!Array.isArray(stored)) return [];
    return stored.filter(rule => rule && typeof rule.key === "string" && typeof rule.structure === "string").slice(0, MAX_RULES);
  } catch {
    return [];
  }
}

function storeRule(key: string, structure: string, value?: unknown) {
  try {
    const rest = loadRules().filter(rule => rule.key !== key);
    const next = value === undefined ? rest : [{key, structure, value}, ...rest].slice(0, MAX_RULES);
    localStorage.setItem(storageKey, JSON.stringify(next));
    if (typeof window !== "undefined") window.dispatchEvent(new Event(deviceRulesChanged));
    return true;
  } catch {
    return false;
  }
}

// A rule uses recording metadata only. Channel IDs are assigned separately by
// each source, so even unchanged IDs carry no identity across recordings.
function structureOf(channels: ChannelLike[]) {
  const rows = channels.map(channel => JSON.stringify([
    channel.topic, channel.schemaName ?? "", channel.encoding,
    channel.paths ? [...new Set(channel.paths)].sort() : null,
  ]));
  // Refuse indistinguishable channels and cap the metadata persisted by a rule.
  const unique = new Set(rows);
  const structure = JSON.stringify([...unique].sort());
  return rows.length && unique.size === rows.length && structure.length <= 16_384 ? structure : undefined;
}

const profileKey = (device: string) => JSON.stringify([device, "profile"]);
const fieldsKey = (device: string, type: PanelType) => JSON.stringify([device, "fields", type]);

function matchRule(key: string, channels: ChannelLike[]) {
  const rule = loadRules().find(candidate => candidate.key === key);
  if (!rule) return {status: "missing" as const};
  const structure = structureOf(channels);
  if (!structure || rule.structure !== structure) return {status: "stale" as const};
  return {status: "match" as const, value: rule.value};
}

export function profileRule(device: string, channels: ChannelLike[]) {
  const rule = matchRule(profileKey(device), channels);
  return {...rule, value: rule.status === "match" && typeof rule.value === "string" ? rule.value : undefined};
}

export function saveProfileRule(device: string, channels: ChannelLike[], profile?: string) {
  const structure = structureOf(channels);
  if (profile === undefined) return storeRule(profileKey(device), "");
  return !!structure && !!profile && storeRule(profileKey(device), structure, profile);
}

export function confirmableFields(channels: ChannelLike[], mapping: FieldRules) {
  return Object.keys(mapping).length > 0 && Object.keys(mapping).length <= 64 &&
    Object.entries(mapping).every(([target, raw]) => {
      if (!target || target.length > 128 || target.startsWith("$") || target === "__proto__") return false;
      const row = obj(raw);
      if (typeof row.path !== "string" || !row.path || row.path.length > 512 ||
          typeof row.scale !== "number" || !Number.isFinite(row.scale) ||
          typeof row.offset !== "number" || !Number.isFinite(row.offset)) return false;
      const matched = channels.filter(c => c.topic === row.topic && (c.schemaName ?? "") === row.schema && c.encoding === row.encoding);
      return matched.length === 1 && matched[0].paths?.includes(row.path);
    });
}

export function fieldsRule(device: string, type: PanelType, channels: ChannelLike[]) {
  const rule = matchRule(fieldsKey(device, type), channels);
  if (rule.status !== "match") return rule;
  const fields = obj(rule.value);
  if (!confirmableFields(channels, fields)) return {status: "stale" as const};
  return {status: "match" as const, fields};
}

export function saveFieldsRule(device: string, type: PanelType, channels: ChannelLike[], mapping?: FieldRules) {
  if (mapping === undefined) return storeRule(fieldsKey(device, type), "");
  const structure = structureOf(channels);
  const length = JSON.stringify(mapping).length;
  return !!structure && length <= 16_384 && confirmableFields(channels, mapping) &&
    storeRule(fieldsKey(device, type), structure, mapping);
}
