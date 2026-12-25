/** Parse link geometry once. Playback resolves positions with TF and/or forward kinematics. */
export interface UrdfOrigin {
  xyz: [number, number, number];
  rpy: [number, number, number];
}

export interface UrdfVisual {
  type: "box" | "cylinder" | "sphere" | "mesh";
  /** box 全尺寸（xyz）；cylinder/sphere 也用 size 表达（z 为轴向高） */
  size: [number, number, number];
  /** mesh 的原始 filename（package:// 或路径），size 保存缩放比例 */
  meshUrl?: string;
  color: [number, number, number, number];
  origin: UrdfOrigin;
}

export interface UrdfLink {
  name: string;
  visuals: UrdfVisual[];
}

export interface UrdfJoint {
  name: string;
  type: string;
  parent: string;
  child: string;
  origin: UrdfOrigin;
  axis: [number, number, number];
  limit?: { lower?: number; upper?: number; effort?: number; velocity?: number };
  mimic?: { joint: string; multiplier: number; offset: number };
}

export interface UrdfModel {
  name: string;
  links: UrdfLink[];
  joints: UrdfJoint[];
  root: string;
}

// The same parsed result can outlive a language change. Keep machine-readable
// diagnostics and the offending attribute/joint name separate until rendering.
type UrdfIssue = "urdfVector" | "urdfScalar" | "urdfMesh" | "urdfDocument" | "urdfXml" | "urdfMissingRoot"
  | "urdfLink" | "urdfJoint" | "urdfAxis" | "urdfRoots" | "urdfCycle";

export class UrdfParseError extends Error {
  readonly code: UrdfIssue;
  readonly detail: string;
  constructor(code: UrdfIssue, detail = "") {
    super(code + (detail ? " · " + detail.slice(0,120) : ""));
    this.code = code;
    this.detail = detail.slice(0,120);
  }
}

function nums(str: string | null | undefined, fallback: number[]): number[] {
  if (str == null) return fallback;
  const parts = str
    .trim()
    .split(/\s+/)
    .map(Number);
  if (!str.trim() || parts.length !== fallback.length || !parts.every(Number.isFinite)) throw new UrdfParseError("urdfVector");
  return parts;
}

function scalar(el: Element, name: string) {
  const v = el.getAttribute(name);
  if (v == null) return undefined;
  if (!v.trim() || !Number.isFinite(Number(v))) throw new UrdfParseError("urdfScalar", name);
  return Number(v);
}

function parseOrigin(el: Element | null): UrdfOrigin {
  const xyz = nums(el?.getAttribute("xyz"), [0, 0, 0]) as [number, number, number];
  const rpy = nums(el?.getAttribute("rpy"), [0, 0, 0]) as [number, number, number];
  return { xyz: [xyz[0] ?? 0, xyz[1] ?? 0, xyz[2] ?? 0], rpy: [rpy[0] ?? 0, rpy[1] ?? 0, rpy[2] ?? 0] };
}

function parseVisual(visual: Element, materials: Map<string, [number, number, number, number]>): UrdfVisual | null {
  const geom = visual.querySelector("geometry");
  if (!geom) return null;
  const origin = parseOrigin(visual.querySelector("origin"));
  // 颜色：内联 <color> 优先，其次按名引用 robot 级 <material>
  let color: [number, number, number, number] = [0.6, 0.62, 0.65, 1];
  const matEl = visual.querySelector("material");
  const inline = matEl?.querySelector("color");
  if (inline) {
    const rgba = nums(inline.getAttribute("rgba"), [0.6, 0.62, 0.65, 1]);
    color = [rgba[0] ?? 0.6, rgba[1] ?? 0.62, rgba[2] ?? 0.65, rgba[3] ?? 1];
  } else if (matEl?.getAttribute("name") && materials.has(matEl.getAttribute("name") as string)) {
    color = materials.get(matEl.getAttribute("name") as string) as [number, number, number, number];
  }

  const box = geom.querySelector("box");
  const cyl = geom.querySelector("cylinder");
  const sph = geom.querySelector("sphere");
  const mesh = geom.querySelector("mesh");
  if (box) {
    const s = nums(box.getAttribute("size"), [0.1, 0.1, 0.1]);
    return { type: "box", size: [s[0] ?? 0.1, s[1] ?? 0.1, s[2] ?? 0.1], color, origin };
  }
  if (cyl) {
    const r = Number(cyl.getAttribute("radius")) || 0.1;
    const len = Number(cyl.getAttribute("length")) || 0.1;
    // URDF 圆柱沿 z 轴；场景 cylinder size = [直径, 直径, 高]
    return { type: "cylinder", size: [r * 2, r * 2, len], color, origin };
  }
  if (sph) {
    const r = Number(sph.getAttribute("radius")) || 0.1;
    return { type: "sphere", size: [r * 2, r * 2, r * 2], color, origin };
  }
  if (mesh) {
    const filename = mesh.getAttribute("filename");
    if (!filename) throw new UrdfParseError("urdfMesh");
    return { type: "mesh", size: nums(mesh.getAttribute("scale"), [1,1,1]) as UrdfVisual["size"], meshUrl: filename, color, origin };
  }
  return null;
}

/** 解析 URDF 文本；结构非法抛错（面板显示原因）。 */
export function parseUrdf(text: string): UrdfModel {
  if (text.length > 8 * 1024 * 1024 || /<!DOCTYPE/i.test(text)) throw new UrdfParseError("urdfDocument");
  const doc = new DOMParser().parseFromString(text, "text/xml");
  if (doc.querySelector("parsererror")) throw new UrdfParseError("urdfXml");
  const robot = doc.documentElement.localName === "robot" ? doc.documentElement : null;
  if (!robot) throw new UrdfParseError("urdfMissingRoot");

  // robot 级 <material>（名 → rgba），visual 按名引用
  const materials = new Map<string, [number, number, number, number]>();
  for (const mat of doc.querySelectorAll("material")) {
    const name = mat.getAttribute("name");
    const colorEl = mat.querySelector("color");
    if (!name || !colorEl) continue;
    const rgba = nums(colorEl.getAttribute("rgba"), [0.6, 0.62, 0.65, 1]);
    materials.set(name, [rgba[0] ?? 0.6, rgba[1] ?? 0.62, rgba[2] ?? 0.65, rgba[3] ?? 1]);
  }

  const links: UrdfLink[] = [];
  const names = new Set<string>();
  for (const linkEl of robot.querySelectorAll(":scope > link")) {
    const name = linkEl.getAttribute("name") ?? "";
    if (!name || names.has(name)) throw new UrdfParseError("urdfLink", name);
    names.add(name);
    const visuals: UrdfVisual[] = [];
    for (const v of linkEl.querySelectorAll("visual")) {
      const parsed = parseVisual(v, materials);
      if (parsed) visuals.push(parsed);
    }
    links.push({ name, visuals });
  }

  const joints: UrdfJoint[] = [];
  const jointNames = new Set<string>();
  const children = new Set<string>();
  for (const el of robot.querySelectorAll(":scope > joint")) {
    const name = el.getAttribute("name") ?? "";
    const parent = el.querySelector("parent")?.getAttribute("link") ?? "";
    const child = el.querySelector("child")?.getAttribute("link") ?? "";
    if (!name || jointNames.has(name) || children.has(child) || !names.has(parent) || !names.has(child))
      throw new UrdfParseError("urdfJoint", name);
    jointNames.add(name);
    children.add(child);
    const axis = nums(el.querySelector("axis")?.getAttribute("xyz"), [1,0,0]);
    const length = Math.hypot(...axis);
    if (!(length > 0)) throw new UrdfParseError("urdfAxis", name);
    const limit = el.querySelector("limit");
    const mimic = el.querySelector("mimic");
    joints.push({
      name, type: el.getAttribute("type") ?? "fixed", parent, child,
      origin: parseOrigin(el.querySelector("origin")),
      axis: axis.map(n => n / length) as UrdfJoint["axis"],
      limit: limit ? {
        lower: scalar(limit, "lower"), upper: scalar(limit, "upper"),
        effort: scalar(limit, "effort"), velocity: scalar(limit, "velocity"),
      } : undefined,
      mimic: mimic ? {
        joint: mimic.getAttribute("joint") ?? "", multiplier: scalar(mimic, "multiplier") ?? 1,
        offset: scalar(mimic, "offset") ?? 0,
      } : undefined,
    });
  }
  const roots = links.filter(link => !children.has(link.name));
  // Multiple independent links are also valid as TF-only models. Do not invent transforms between roots.
  if (!roots.length || links.length > 4096) throw new UrdfParseError("urdfRoots");
  const byChild = new Map(joints.map(j => [j.child, j]));
  const byName = new Map(joints.map(j => [j.name, j]));
  for (const joint of joints) {
    for (const viaMimic of [false, true]) {
      let current: UrdfJoint | undefined = joint;
      for (let depth = 0; current; depth++) {
        if (depth > joints.length || depth > 512) throw new UrdfParseError("urdfCycle");
        current = viaMimic ? byName.get(current.mimic?.joint ?? "") : byChild.get(current.parent);
      }
    }
  }
  return { name: robot.getAttribute("name") ?? "robot", links, joints, root: roots[0].name };
}

/** URDF → SceneUpdate 实体（frame_id = 链接名；姿态 = visual origin，TF 变换交给解析管线）。 */
export function urdfToEntities(model: UrdfModel): Record<string, unknown>[] {
  const entities: Record<string, unknown>[] = [];

  for (const link of model.links) {
    if (link.visuals.length === 0) continue;
    const models: Record<string, unknown>[] = [];
    const cubes: Record<string, unknown>[] = [];
    const spheres: Record<string, unknown>[] = [];
    const cylinders: Record<string, unknown>[] = [];
    for (const v of link.visuals) {
      const prim: Record<string, unknown> = {
        pose: { position: { x: v.origin.xyz[0], y: v.origin.xyz[1], z: v.origin.xyz[2] }, orientation: rpyToQuat(v.origin.rpy) },
        size: { x: v.size[0], y: v.size[1], z: v.size[2] },
        color: { r: v.color[0], g: v.color[1], b: v.color[2], a: v.color[3] },
      };
      if (v.type === "box") cubes.push(prim);
      else if (v.type === "cylinder") cylinders.push(prim);
      else if (v.type === "sphere") spheres.push(prim);
      else models.push({ url: v.meshUrl, pose: prim.pose, scale: prim.size, color: prim.color });
    }
    const entity: Record<string, unknown> = { id: `urdf:${link.name}`, frame_id: link.name, frame_locked: true };
    if (models.length) entity.models = models;
    if (cubes.length) entity.cubes = cubes;
    if (spheres.length) entity.spheres = spheres;
    if (cylinders.length) entity.cylinders = cylinders;
    entities.push(entity);
  }
  return entities;
}

/** URDF 的 rpy（固定轴 XYZ 欧拉）→ 四元数 {x,y,z,w}。 */
export function rpyToQuat(rpy: [number, number, number]): { x: number; y: number; z: number; w: number } {
  const [roll, pitch, yaw] = rpy;
  const cr = Math.cos(roll / 2);
  const sr = Math.sin(roll / 2);
  const cp = Math.cos(pitch / 2);
  const sp = Math.sin(pitch / 2);
  const cy = Math.cos(yaw / 2);
  const sy = Math.sin(yaw / 2);
  return {
    x: sr * cp * cy - cr * sp * sy,
    y: cr * sp * cy + sr * cp * sy,
    z: cr * cp * sy - sr * sp * cy,
    w: cr * cp * cy + sr * sp * sy,
  };
}
