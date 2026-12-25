import type { ModelSpec } from "../models/types";

// Resource packs contain only small declarative parameters. Host code builds
// geometry on demand and owns every mesh. No URL or executable is accepted.
export const MODEL_PACK_LIMIT = 64 * 1024;
const categories: Record<string, string[]> = {
  car: ["sedan", "suv", "truck", "motorcycle"],
  robot: ["wheeled", "quadruped", "humanoid"],
  arm: ["arm"],
  air: ["quad", "plane"],
  marine: ["boat", "buoy", "rov"],
  sensor: ["sensor"],
  environment: ["crate"],
};
const kits = new Set(["patrol", "cargo", "survey", "racing", "rescue", "industrial"]);
const fields = new Set(["id", "name", "zh", "category", "shape", "size", "kit", "color", "joints"]);
const text = (v:unknown):v is string =>
  typeof v === "string" && v.trim().length > 0 && v.length <= 96 && !/[\u0000-\u001f<>]/u.test(v);

export function parseModelSpecs(value: unknown): ModelSpec[] {
  if (!Array.isArray(value) || !value.length || value.length > 32) throw Error("Invalid model count");
  const ids = new Set<string>();
  return value.map((spec, index) => {
    if (!spec || typeof spec !== "object" || Array.isArray(spec)
      || Object.keys(spec).some(k => !fields.has(k))
      || typeof spec.id !== "string" || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(spec.id) || ids.has(spec.id)
      || !text(spec.name) || !text(spec.zh)
      || typeof spec.category !== "string" || !Object.hasOwn(categories,spec.category)
      || !categories[spec.category].includes(spec.shape)
      || !Array.isArray(spec.size) || spec.size.length !== 3
      || !spec.size.every((n:unknown) => typeof n === "number" && n >= 0.001 && n <= 2000)
      || (spec.kit !== undefined && !kits.has(spec.kit))
      || (spec.color !== undefined && (typeof spec.color !== "string" || !/^#[\da-f]{6}$/i.test(spec.color)))
      || (spec.joints !== undefined && (!Array.isArray(spec.joints) || spec.joints.length > 128 ||
        !spec.joints.every(text) || new Set(spec.joints).size !== spec.joints.length))) {
      throw Error("Invalid model description #" + (index + 1));
    }
    ids.add(spec.id);
    return spec as ModelSpec;
  });
}

// The Rust CLI currently expects a main.js entry even in declarative archives.
// Accept an empty placeholder but never an executable, helper script or payload.
export function checkModelArchive(files:Map<string, Uint8Array>, bytes:number) {
  if (bytes > MODEL_PACK_LIMIT || (files.get("manifest.json")?.length ?? Infinity) > MODEL_PACK_LIMIT ||
      Array.from(files).some(([path,data]) => path !== "manifest.json" && (path !== "main.js" || data.length !== 0)))
    throw Error("Invalid model resource pack");
}
