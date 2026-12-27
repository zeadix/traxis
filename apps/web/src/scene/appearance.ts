/** Serializable per-panel style. The renderer never writes to the original message. */
export const sceneRoles = [
  "box", "sphere", "cylinder", "arrow", "line", "triangle", "label", "pose", "mesh", "point",
  "ego", "vehicle", "pedestrian", "obstacle", "lane", "path", "robot", "joint", "foot", "contact",
  "support", "drone", "vessel", "goal", "selected", "measure", "alert",
] as const;
export type SceneRole = typeof sceneRoles[number];
export const envKeys = ["skyTop", "skyHorizon", "ground", "groundFar", "grid", "background", "axisX", "axisY", "axisZ", "text"] as const;
export type EnvKey = typeof envKeys[number];
export const sceneBackdrops = ["twilight", "horizon", "soft", "flat"] as const;
export interface ColorPair { light: string; dark: string }
export interface PaintOverride {
  color?: ColorPair;
  opacity?: number;
  lineWidth?: number;
  textScale?: number;
  surface?: "solid" | "wire" | "outline";
}
export interface CloudStyle {
  mode?: "auto" | "flat" | "field" | "rgba-separate" | "packed";
  field?: string;
  palette?: "turbo" | "viridis" | "icefire" | "mono";
  min?: number;
  max?: number;
  size?: number;
}
export interface TopicStyle extends PaintOverride {
  cloud?: CloudStyle;
  rules?: Array<PaintOverride & {field: string; value: string}>;
}
export const cloudQualities = ["smooth", "balanced", "highQuality", "customLimit"] as const;
export const minCloudPoints = 10_000;
export const maxCloudPoints = 2_000_000;
export const defaultCloudPoints = 500_000;
export interface SceneStyle {
  cloudQuality?: typeof cloudQualities[number];
  pointLimit?: number;
  mode?: "follow" | "light" | "dark" | "custom" | "original";
  preset?: "standard" | "wireframe" | "mechanical" | "contrast";
  backdrop?: typeof sceneBackdrops[number];
  gradientStrength?: number;
  contrast?: boolean;
  light?: number;
  shadow?: number;
  environment?: Partial<Record<EnvKey, ColorPair>>;
  roles?: Partial<Record<SceneRole, PaintOverride>>;
  topics?: Record<string, TopicStyle>;
  cloud?: CloudStyle;
}
/** A rendering budget only. Never changes source colours, source bytes or display resolution. */
export function pointBudget(style: SceneStyle) {
  switch (style.cloudQuality) {
    case "smooth": return 100_000;
    case "highQuality": return 1_000_000;
    case "customLimit": return style.pointLimit ?? defaultCloudPoints;
    default: return defaultCloudPoints;
  }
}
export interface SceneEnvironment extends Record<EnvKey, string> {
  border: string;
  backdrop: typeof sceneBackdrops[number];
  gradientStrength: number;
  customBackdrop?: boolean;
  labelBacking: boolean;
  light: number;
  shadow: number;
  mode: "light" | "dark";
}
export type RGBA = {r: number; g: number; b: number; a: number};
export interface ScenePaint {
  topic?: string;
  axes?: readonly RGBA[];
  paint(role: SceneRole, color: RGBA, entity?: unknown): RGBA & Required<Omit<PaintOverride, "color" | "opacity">>;
}

type Key = EnvKey | SceneRole;
const pairs: Record<Key, string> = {
  skyTop: "9bafcf 354665", skyHorizon: "fff4e7 c6afb1", ground: "aebdd5 283449",
  groundFar: "e7e4eb 847e94", grid: "7d90ad 8b9cc0", background: "ffffff 344355",
  axisX: "c53939 ff7373", axisY: "137a4f 50db96", axisZ: "215ac5 77b5ff", text: "182435 e2e8f0",
  box: "3b6d97 7dd3fc", sphere: "7c3aed c4b5fd", cylinder: "0f766e 5eead4",
  arrow: "0369a1 7dd3fc", line: "475569 cbd5e1", triangle: "475569 94a3b8",
  label: "182435 f1f5f9", pose: "6d28d9 c4b5fd", mesh: "64748b 94a3b8", point: "0284c7 38bdf8",
  ego: "2563eb 60a5fa", vehicle: "64748b 94a3b8", pedestrian: "d97706 fbbf24",
  obstacle: "be123c fb7185", lane: "475569 cbd5e1", path: "059669 34d399", robot: "64748b cbd5e1",
  joint: "334155 94a3b8", foot: "1d4ed8 7dd3fc", contact: "047857 2dd4bf", support: "15803d 4ade80", drone: "7c3aed c4b5fd",
  vessel: "0369a1 7dd3fc", goal: "c2410c fb923c", selected: "ea580c fbbf24", measure: "047857 5eead4",
  alert: "dc2626 fb7185",
};
const presets: Record<NonNullable<SceneStyle["preset"]>, Partial<Record<Key, string>>> = {
  standard: {},
  wireframe: {
    skyTop: "e3f2f9 071923", ground: "edf6fb 0b1e2a", groundFar: "f9fdff 102b3c",
    skyHorizon: "f9fdff 102b3c", grid: "5385a6 74a3bf", background: "f7fcff 061620",
    box: "00689f 67e8f9", line: "155e75 a5f3fc", mesh: "0e7490 22d3ee",
    robot: "0e7490 67e8f9", joint: "9a3412 fbbf24", vehicle: "155e75 67e8f9",
  },
  mechanical: {
    skyTop: "d6dbdf 161a1e", skyHorizon: "fafaf9 2c323a", ground: "e7e8e9 1e2329",
    groundFar: "fafaf9 2c323a", grid: "656c76 a8b0b9", background: "f5f5f4 181b1f",
    mesh: "5e717f b6c9d5", robot: "4b6475 cbd5e1", joint: "b45309 fbbf24",
    cylinder: "a1470b fb923c", foot: "166534 86efac", goal: "be123c fb7185",
  },
  contrast: {
    skyTop: "f8fafc 030712", skyHorizon: "ffffff 0b1020", ground: "ffffff 030712",
    groundFar: "ffffff 0b1020", grid: "475569 cbd5e1", background: "ffffff 000000",
    text: "000000 ffffff", label: "000000 ffffff", robot: "1e3a8a 93c5fd", joint: "831843 fde047",
    lane: "172554 f8fafc", path: "065f46 4ade80", point: "075985 67e8f9", selected: "9f1239 ffff00",
  },
};
export function defaultPair(key: Key, preset: SceneStyle["preset"] = "standard"): ColorPair {
  const [light, dark] = (presets[preset][key] ?? pairs[key]).split(" ");
  return {light: "#" + light, dark: "#" + dark};
}

type Dict = Record<string, unknown>;
const safe = (key: string) => !!key.trim() && key.length <= 1024 && !["constructor", "__proto__", "prototype"].includes(key);
function object(value: unknown, keys?: readonly string[]): asserts value is Dict {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      Object.keys(value).some(k => !safe(k) || (keys && !keys.includes(k)))) throw Error("Invalid scene style");
}
function choice(value: unknown, keys: readonly string[]) {
  if (value !== undefined && (typeof value !== "string" || !keys.includes(value))) throw Error("Invalid option");
}
function range(value: unknown, min = 0, max = 1) {
  if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max))
    throw Error("Out of range");
}
function pair(value: unknown) {
  object(value, ["light", "dark"]);
  if (![value.light, value.dark].every(c => typeof c === "string" && /^#[\da-f]{6}$/i.test(c))) throw Error("Invalid color");
}
function cloud(value: unknown) {
  if (value === undefined) return;
  object(value, ["mode", "field", "palette", "min", "max", "size"]);
  choice(value.mode, ["auto", "flat", "field", "rgba-separate", "packed"]);
  choice(value.palette, ["turbo", "viridis", "icefire", "mono"]);
  if (value.field !== undefined && (typeof value.field !== "string" || value.field.length > 256)) throw Error("Invalid field");
  range(value.size, 1, 12);
  range(value.min, -Infinity, Infinity);
  range(value.max, -Infinity, Infinity);
  if (typeof value.min === "number" && typeof value.max === "number" && value.min >= value.max) throw Error("Invalid range");
}
function checkPaint(value: unknown, extra: string[] = []): asserts value is Dict {
  object(value, ["color", "opacity", "lineWidth", "textScale", "surface", ...extra]);
  if (value.color !== undefined) pair(value.color);
  range(value.opacity);
  range(value.lineWidth, .25, 6);
  range(value.textScale, .5, 3);
  choice(value.surface, ["solid", "wire", "outline"]);
}
export function parseSceneStyle(value: unknown): SceneStyle {
  object(value, ["cloudQuality", "pointLimit", "mode", "preset", "backdrop", "gradientStrength", "contrast", "light", "shadow", "environment", "roles", "topics", "cloud"]);
  choice(value.mode, ["follow", "light", "dark", "custom", "original"]);
  choice(value.preset, Object.keys(presets));
  choice(value.cloudQuality, cloudQualities);
  if (value.pointLimit !== undefined) {
    if (!Number.isInteger(value.pointLimit) || value.cloudQuality !== "customLimit") throw Error("Invalid point limit");
    range(value.pointLimit, minCloudPoints, maxCloudPoints);
  }
  choice(value.backdrop, sceneBackdrops);
  range(value.gradientStrength);
  if (value.contrast !== undefined && typeof value.contrast !== "boolean") throw Error("Invalid contrast");
  range(value.light);
  range(value.shadow);
  cloud(value.cloud);
  if (value.environment !== undefined) {
    object(value.environment, envKeys);
    for (const v of Object.values(value.environment)) pair(v);
  }
  if (value.roles !== undefined) {
    object(value.roles, sceneRoles);
    for (const v of Object.values(value.roles)) checkPaint(v);
  }
  if (value.topics !== undefined) {
    object(value.topics);
    if (Object.keys(value.topics).length > 512) throw Error("Too many topics");
    for (const v of Object.values(value.topics)) {
      checkPaint(v, ["cloud", "rules"]);
      cloud(v.cloud);
      if (v.rules === undefined) continue;
      if (!Array.isArray(v.rules) || v.rules.length > 64) throw Error("Invalid rules");
      for (const rule of v.rules) {
        checkPaint(rule, ["field", "value"]);
        if (typeof rule.field !== "string" || rule.field.length > 256 || (rule.field && !rule.field.split(".").every(safe)) ||
            typeof rule.value !== "string" || rule.value.length > 1024) throw Error("Invalid rule");
      }
    }
  }
  return value as SceneStyle;
}
export function readSceneStyle(value: unknown): SceneStyle {
  if (value == null) return {};
  try { return parseSceneStyle(value); } catch { return {}; }
}

function member(obj: unknown, key: string): unknown {
  return obj && typeof obj === "object" && Object.hasOwn(obj, key) ? (obj as Dict)[key] : undefined;
}
function scalar(entity: unknown, key: string): string | undefined {
  const metadata = member(entity, "metadata");
  let value = key.split(".").reduce<unknown>(member, entity);
  if (value == null) value = key.split(".").reduce<unknown>(member, member(entity, "data"));
  if (value == null) value = Array.isArray(metadata)
    ? member(metadata.find(kv => member(kv, "key") === key), "value") : member(metadata, key);
  return typeof value === "number" || typeof value === "string" || typeof value === "boolean" ? String(value) : undefined;
}
const semantic: Record<string, SceneRole> = {
  car: "vehicle", bus: "vehicle", truck: "vehicle", cyclist: "vehicle", person: "pedestrian",
  human: "pedestrian", boat: "vessel", uav: "drone", trajectory: "path", lane_marking: "lane",
  ...Object.fromEntries(sceneRoles.slice(sceneRoles.indexOf("ego")).map(role => [role, role])),
};
// Never derive semantics from topic names or a marker's shape.
function classify(entity: unknown) {
  for (const key of ["classification", "category", "class", "object_type", "type"]) {
    const value = scalar(entity, key)?.trim().toLowerCase();
    if (value && Object.hasOwn(semantic, value)) return semantic[value];
  }
}
export function rgb(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  return { r: (n >>> 16) / 255, g: ((n >>> 8) & 255) / 255, b: (n & 255) / 255 };
}
export function luminance({r,g,b}: Pick<RGBA, "r" | "g" | "b">) {
  const linear = (x: number) => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4;
  return .2126 * linear(r) + .7152 * linear(g) + .0722 * linear(b);
}
function readable(color: RGBA, bg: number, ratio: number): RGBA {
  const lum = luminance(color);
  if ((Math.max(bg, lum) + .05) / (Math.min(bg, lum) + .05) >= ratio) return color;
  const target = bg > .179 ? 0 : 1;
  const channel = (x: number, t: number) => x + (target - x) * t;
  const mix = (t: number) => ({r: channel(color.r,t), g: channel(color.g,t), b: channel(color.b,t), a: color.a});
  let lo = 0, hi = 1;
  for (let i = 0; i < 8; i++) {
    const t = (lo + hi) / 2, y = luminance(mix(t));
    if ((Math.max(bg, y) + .05) / (Math.min(bg, y) + .05) >= ratio) hi = t;
    else lo = t;
  }
  return mix(hi);
}

/** Resolve old profiles without persisting inferred values into their layouts. */
export function resolveBackdrop(style: SceneStyle) {
  const colors = style.mode === "custom" ? style.environment : undefined;
  const customSky = !!(colors?.skyTop || colors?.skyHorizon || colors?.ground || colors?.groundFar);
  const customBackdrop = customSky || (style.mode !== "original" && (style.preset ?? "standard") !== "standard");
  const backdrop = style.backdrop ?? (colors?.background && !customSky ? "flat" : customBackdrop ? "horizon" : "twilight");
  return { backdrop, gradientStrength: style.gradientStrength ?? (customBackdrop ? 1 : .82), customBackdrop };
}

export function resolveSceneStyle(style: SceneStyle, theme: "light" | "dark", skin: Partial<Record<EnvKey | "border", string>> = {}) {
  const original = style.mode === "original";
  const mode = style.mode === "light" || style.mode === "dark" ? style.mode : theme;
  const preset = original ? "standard" : style.preset ?? "standard";
  const follow = style.mode !== "light" && style.mode !== "dark";
  const skinColor = (k: EnvKey | "border") => follow && /^#[\da-f]{6}$/i.test(skin[k] ?? "") ? skin[k] : undefined;
  const environment: SceneEnvironment = {
    ...resolveBackdrop(style),
    labelBacking: !original && style.contrast !== false,
    mode, border: skinColor("border") ?? (mode === "light" ? "#a6b6c5" : "#48556a"),
    light: original ? .7 : style.light ?? .7, shadow: original ? .5 : style.shadow ?? .5,
  } as SceneEnvironment;
  for (const key of envKeys) {
    const override = style.mode === "custom" ? style.environment?.[key] : undefined;
    environment[key] = override?.[mode] ?? (!presets[preset][key] && skinColor(key) || defaultPair(key, preset)[mode]);
  }
  const palette = Object.fromEntries(sceneRoles.map(key => [key, defaultPair(key, preset)[mode]])) as Record<SceneRole, string>;
  const flat = environment.backdrop === "flat" || environment.gradientStrength === 0;
  const bg = luminance(rgb(flat ? environment.background : environment.ground));
  const topicStyle = (topic?: string) => !original && topic && style.topics && Object.hasOwn(style.topics, topic) ? style.topics[topic] : undefined;
  function forTopic(topic?: string): ScenePaint {
    const scope = topicStyle(topic);
    // Adjacent occupancy cells often have identical RGBA. Contrast correction
    // can take eight luminance evaluations. Reuse it only for an exact match
    // within this profile, after classification, shading and topic overrides.
    let lastBox: {input: RGBA; corrected: RGBA} | undefined;
    const classifications = new WeakMap<object, {kind?: SceneRole; rule?: PaintOverride}>();
    const axes = original ? undefined : [environment.axisX, environment.axisY, environment.axisZ].map(hex => ({...rgb(hex),a:1}));
    return {topic,axes,paint(role, source, entity) {
      const base = {lineWidth: 1, textScale: 1, surface: "solid" as const};
      if (original || !sceneRoles.includes(role)) return {...source, ...base};
      const overlay = role === "selected" || role === "alert" || role === "measure";
      let match;
      if (!overlay && entity && typeof entity === "object") {
        match = classifications.get(entity);
        if (!match) {
          match = {kind: classify(entity), rule: scope?.rules?.find(rule => rule.field && scalar(entity, rule.field) === rule.value)};
          classifications.set(entity, match);
        }
      }
      const primitive = sceneRoles.indexOf(role) < sceneRoles.indexOf("ego");
      const kind = primitive && role !== "label" && role !== "point" && role !== "pose" && match?.kind || role;
      const override = {...style.roles?.[role], ...style.roles?.[kind], ...(!overlay && scope), ...match?.rule};
      const themed = !primitive || kind !== role || role === "label" || (role === "point" && !entity) || (role !== "pose" && preset !== "standard");
      // Keep URDF material assignments in the standard profile. A role, topic,
      // rule or engineering preset can explicitly replace them.
      const material = preset === "standard" && (kind === "robot" || kind === "joint") && member(entity, "link");
      const hex = override.color?.[mode] ?? (themed && !material ? palette[kind] : undefined);
      let color = hex ? {...rgb(hex), a: source.a} : source;
      if (hex && !override.color && ["robot", "joint", "drone", "vessel"].includes(kind)) {
        // Keep body panels, equipment and joint shells distinct in one hue family.
        const shade = 1 + .6 * ((source.r + source.g + source.b) / 3 - .5);
        color = {r:Math.min(1,color.r*shade), g:Math.min(1,color.g*shade), b:Math.min(1,color.b*shade), a:source.a};
      }
      if (style.contrast !== false && role !== "point") {
        const ratio = role === "label" || preset === "contrast" ? 4.5 : 2.4;
        if (role === "box") {
          const prev = lastBox?.input;
          if (!prev || prev.r !== color.r || prev.g !== color.g || prev.b !== color.b || prev.a !== color.a) {
            const input = {...color};
            lastBox = {input, corrected: readable(input, bg, ratio)};
          }
          color = lastBox!.corrected;
        } else {
          color = readable(color, bg, ratio);
        }
      }
      return {
        ...color, a: color.a * (override.opacity ?? 1),
        surface: override.surface ?? (preset === "wireframe" ? "wire" : preset === "mechanical" ? "outline" : "solid"),
        lineWidth: override.lineWidth ?? (preset === "contrast" ? 1.65 : 1),
        textScale: override.textScale ?? (preset === "contrast" ? 1.15 : 1),
      };
    }};
  }
  function cloudFor(topic?: string) {
    const scope = topicStyle(topic);
    const cloud: CloudStyle = original ? {} : {...style.cloud, ...scope?.cloud};
    if (cloud.mode === undefined && !original && (scope?.color || style.roles?.point?.color)) cloud.mode = "flat";
    if (cloud.min !== undefined && cloud.max !== undefined && cloud.min >= cloud.max) {
      if (scope?.cloud?.min !== undefined) delete cloud.max;
      else delete cloud.min;
    }
    return {...cloud, original, tint: forTopic(topic).paint("point", {r:.2, g:.65, b:1, a:1})};
  }
  return {environment, preset, forTopic, cloudFor};
}
