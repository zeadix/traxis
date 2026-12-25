/**
 * 极简 glTF/GLB 解析（B9）：提取 POSITION / indices / baseColorFactor。
 * 不支持 Draco/meshopt 压缩、PBR 贴图、动画、蒙皮——覆盖 ModelPrimitive 常见用法。
 */

export interface GltfMesh {
  zUp?: boolean;
  positions: Float32Array;
  indices: Uint32Array;
  color: [number, number, number, number];
  vertexCount: number;
  triangleCount: number;
}

const COMPONENT: Record<number, { size: number; read: (dv: DataView, off: number) => number }> = {
  5120: { size: 1, read: (dv, o) => dv.getInt8(o) },
  5121: { size: 1, read: (dv, o) => dv.getUint8(o) },
  5122: { size: 2, read: (dv, o) => dv.getInt16(o, true) },
  5123: { size: 2, read: (dv, o) => dv.getUint16(o, true) },
  5125: { size: 4, read: (dv, o) => dv.getUint32(o, true) },
  5126: { size: 4, read: (dv, o) => dv.getFloat32(o, true) },
};

const TYPE_COUNT: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

type Gltf = Record<string, unknown>;

function readAccessor(gltf: Gltf, bin: Uint8Array, index: number): { data: Float32Array; count: number } | null {
  const accessors = gltf.accessors as Gltf[] | undefined;
  const views = gltf.bufferViews as Gltf[] | undefined;
  const acc = accessors?.[index];
  if (!acc) return null;
  const bvIndex = acc.bufferView as number | undefined;
  if (bvIndex === undefined) return null;
  const bv = views?.[bvIndex];
  if (!bv) return null;
  const comp = COMPONENT[acc.componentType as number];
  const ncomp = TYPE_COUNT[acc.type as string] ?? 1;
  if (!comp) return null;
  const count = acc.count as number;
  const base = (bv.byteOffset as number | undefined) ?? 0;
  const stride = (bv.byteStride as number | undefined) ?? comp.size * ncomp;
  const need = stride * Math.max(0, count - 1) + comp.size * ncomp;
  if (base + need > bin.byteLength) return null;
  const dv = new DataView(bin.buffer, bin.byteOffset + base, need);
  const out = new Float32Array(count * ncomp);
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < ncomp; c++) out[i * ncomp + c] = comp.read(dv, i * stride + c * comp.size);
  }
  return { data: out, count };
}

/** 解析 glb（自包含二进制）；不支持外部 .bin。 */
export function parseGlb(bytes: Uint8Array): GltfMesh | null {
  try {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.byteLength < 12 || dv.getUint32(0, true) !== 0x46546c67) return null;
    let json: Gltf | null = null;
    let bin: Uint8Array | null = null;
    let off = 12;
    while (off + 8 <= bytes.byteLength) {
      const len = dv.getUint32(off, true);
      const type = dv.getUint32(off + 4, true);
      if (off + 8 + len > bytes.byteLength) break;
      const data = bytes.subarray(off + 8, off + 8 + len);
      if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(data)) as Gltf;
      else if (type === 0x004e4942) bin = data;
      off += 8 + len + ((4 - (len % 4)) % 4);
    }
    if (!json || !bin) return null;

    const meshes = json.meshes as Gltf[] | undefined;
    const prim = (meshes?.[0]?.primitives as Gltf[] | undefined)?.[0];
    if (!prim) return null;
    const attrs = prim.attributes as Record<string, number> | undefined;
    if (!attrs || attrs.POSITION === undefined) return null;

    const pos = readAccessor(json, bin, attrs.POSITION);
    if (!pos) return null;
    const idxRead = prim.indices !== undefined ? readAccessor(json, bin, prim.indices as number) : null;
    const indices = idxRead ? Uint32Array.from(idxRead.data) : new Uint32Array(0);

    let color: [number, number, number, number] = [0.7, 0.7, 0.75, 1];
    const materials = json.materials as Gltf[] | undefined;
    const matIndex = prim.material as number | undefined;
    const pbr = matIndex !== undefined ? ((materials?.[matIndex]?.pbrMetallicRoughness as Gltf | undefined)) : undefined;
    const bc = pbr?.baseColorFactor as number[] | undefined;
    if (bc && bc.length >= 4) color = [bc[0], bc[1], bc[2], bc[3]];

    return {
      positions: pos.data,
      indices,
      color,
      vertexCount: pos.count,
      triangleCount: Math.floor((indices.length > 0 ? indices.length : pos.count) / 3),
    };
  } catch {
    return null;
  }
}

const cache = new Map<string, GltfMesh | null>();

export function getCachedModel(key: string): GltfMesh | null | undefined {
  return cache.get(key);
}

type ModelData = string | number[] | Uint8Array;

/** 内嵌字节统一转 Uint8Array：兼容 base64 字符串与 JSON 字节数组两种编码。 */
function dataToBytes(data: ModelData): Uint8Array | null {
  if (typeof data === "string") {
    try {
      const bin = atob(data);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    } catch {
      return null;
    }
  }
  if (data instanceof Uint8Array) return data;
  if (Array.isArray(data)) return Uint8Array.from(data);
  return null;
}

export function modelKey(model: { url?: string; data?: ModelData }): string | null {
  const { data } = model;
  if (data) {
    // 用长度 + 首尾若干字节做指纹（数组可能十万级，不能整体拼串）
    if (typeof data === "string") return `data:${data.length}:${data.slice(0, 32)}:${data.slice(-8)}`;
    const n = data.length;
    const head = Array.from(data.slice(0, 12)).join(",");
    const tail = Array.from(data.slice(Math.max(0, n - 4))).join(",");
    return `data:${n}:${head}:${tail}`;
  }
  if (model.url) return `url:${model.url}`;
  return null;
}

/** 加载模型（内嵌 base64 或 URL），失败缓存 null。 */
export async function loadModel(model: { url?: string; data?: ModelData }): Promise<GltfMesh | null> {
  const key = modelKey(model);
  if (!key) return null;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  let bytes: Uint8Array | null = null;
  try {
    if (model.data) {
      bytes = dataToBytes(model.data);
    } else if (model.url) {
      const resp = await fetch(model.url);
      if (resp.ok) bytes = new Uint8Array(await resp.arrayBuffer());
    }
  } catch {
    bytes = null;
  }
  const mesh = bytes ? parseGlb(bytes) : null;
  cache.set(key, mesh);
  return mesh;
}
