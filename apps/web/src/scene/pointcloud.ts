/**
 * 点云解码：JSON 头 + 二进制点数据 → 渲染顶点（xyz+rgba）。
 *
 * 对齐 Foxglove 约定：
 * - 字段解析按 foxglove NumericType（小端）：1 UINT8 / 2 INT8 / 3 UINT16 / 4 INT16 /
 *   5 UINT32 / 6 INT32 / 7 FLOAT32 / 8 FLOAT64；
 * - 位置：x/y/z 至少 2 个（缺省维度 = 0）；
 * - 颜色模式：
 *   · rgba-separate：字段名精确为 red/green/blue(/alpha)，浮点 0-1、无符号全量程；
 *   · packed：字段 rgb/rgba（须 4 字节 UINT32/INT32），字节序 [B,G,R(,A)]（小端读取后
 *     (a<<24)|(r<<16)|(g<<8)|b，与 RViz 兼容；BGR 模式 alpha 忽略）；
 *   · field：任意数值字段（intensity / x / y / z / <distance>）→ turbo colormap；
 *   · flat：单色；
 * - pose（position + orientation）作用于全部点；
 * - 超出 MAX_POINTS 均匀抽稀。
 */

export interface PackedField {
  name: string;
  offset: number;
  type: number; // foxglove NumericType
}

export interface PointCloudMessage<Payload = string> {
  t: number;
  frameId: string;
  pose: {
    position: { x: number; y: number; z: number };
    orientation: { x: number; y: number; z: number; w: number };
  };
  pointStride: number;
  count: number;
  fields: PackedField[];
  data: Payload; // base64 on the wire, packed bytes for local producers
}

/** A view over the WASM output. Decoding and field inspection share one payload. */
export function unpackCloud(packet:Uint8Array):PointCloudMessage<Uint8Array>{
  if(packet.byteLength<4)throw new Error("Missing point cloud header");
  const end=4+new DataView(packet.buffer,packet.byteOffset,4).getUint32(0,true);
  if(end>packet.length)throw new Error("Invalid point cloud header length");
  const meta=JSON.parse(new TextDecoder().decode(packet.subarray(4,end)));
  if(!Number.isSafeInteger(meta.pointStride)||meta.pointStride<=0||!Number.isSafeInteger(meta.count)||
     meta.count<0||meta.count*meta.pointStride!==packet.length-end||!Array.isArray(meta.fields)){
    throw new Error("Point cloud payload length mismatch");
  }
  return {...meta,data:packet.subarray(end)};
}
export function needsCloudTransform(frame:string, fixed:string, multi:boolean):boolean{
  return fixed ? fixed!==frame : multi;
}

export type PointColorMode = "flat" | "rgba-separate" | "packed" | "field";

export interface PointCloudDecodeOptions {
  maxPoints?: number;
  /** Retain the numeric field view for interactive coloring without base64 or TF work. */
  retainFields?: boolean;
  mode: PointColorMode;
  /** mode="field" 时作为 colormap 标量的字段名（含 "<distance>"） */
  colorField?: string;
  flatColor?: [number, number, number, number];
  /** frame_id → 帧变换（TF 树求值），叠加在消息 pose 之上；不可解析时仅用 pose */
  resolveFrame?: (frameId: string) => { m: Float32Array; t: [number, number, number] } | null;
}

/** 点云分块（LOD 单位）：连续 CHUNK_POINTS 个点的 AABB。 */
export interface PointChunk {
  /** 该块首个点在本流中的索引 */
  start: number;
  count: number;
  min: [number, number, number];
  max: [number, number, number];
}

export interface PointFields {
  fields: PackedField[];
  view: DataView;
  littleEndian?: boolean;
  base: (index: number) => number;
}
export interface PointCloudResult {
  fields?: PointFields;
  range?: [number, number];
  /** 交错 xyz + rgba（7 float/点） */
  vertexData: Float32Array;
  vertexCount: number;
  /** 抽稀前总点数 */
  totalCount: number;
  /** 场景边界（世界系） */
  bounds: { min: [number, number, number]; max: [number, number, number] } | null;
  /** 分块 AABB（渲染期视锥裁剪，千万点 LOD） */
  chunks: PointChunk[];
}

/** 每块点数（64k 点 ≈ 1.8MB 顶点，视锥测试粒度合适）。 */
export const CHUNK_POINTS = 65536;

// XYZ + RGBA. Keep six scalar accumulators in the hot loop and ignore NaN
// per axis. Math.min/max would poison the rest of that axis for the chunk.
export function pointsBounds(verts: Float32Array): Pick<PointChunk, "min" | "max"> {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < verts.length; i += 7) {
    const x = verts[i], y = verts[i+1], z = verts[i+2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return {min: [minX,minY,minZ], max: [maxX,maxY,maxZ]};
}

/** 快速 base64 → 字节（避免 Uint8Array.from 的逐字节回调）。 */
function decodeBase64(b64: string): Uint8Array {
  const native = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64;
  if (native) return native(b64);
  const str = atob(b64);
  const len = str.length;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = str.charCodeAt(i);
  return out;
}

export const MAX_POINTS = 2_000_000;

const NUMERIC_SIZE: Record<number, number> = {
  1: 1, 2: 1, 3: 2, 4: 2, 5: 4, 6: 4, 7: 4, 8: 8,
};

// ---- turbo colormap（9 段近似，蓝→青→绿→黄→红） ----

const TURBO_STOPS: [number, number, number][] = [
  [48, 18, 59], [70, 107, 227], [40, 187, 235], [27, 229, 164],
  [122, 245, 74], [215, 229, 25], [253, 160, 27], [234, 57, 10], [122, 4, 3],
];

export function turbo(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t)) * (TURBO_STOPS.length - 1);
  const i = Math.min(TURBO_STOPS.length - 2, Math.floor(x));
  const f = x - i;
  const a = TURBO_STOPS[i];
  const b = TURBO_STOPS[i + 1];
  return [
    (a[0] + (b[0] - a[0]) * f) / 255,
    (a[1] + (b[1] - a[1]) * f) / 255,
    (a[2] + (b[2] - a[2]) * f) / 255,
  ];
}

/** 256 项 LUT（每点查表，避免热循环内分配数组）。 */
export const TURBO_LUT = (() => {
  const lut = new Float32Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const [r, g, b] = turbo(i / 255);
    lut[i * 3] = r;
    lut[i * 3 + 1] = g;
    lut[i * 3 + 2] = b;
  }
  return lut;
})();

// ---- 数值读取（小端） ----

export function readNumeric(view: DataView, offset: number, type: number, littleEndian = true): number {
  switch (type) {
    case 1: return view.getUint8(offset);
    case 2: return view.getInt8(offset);
    case 3: return view.getUint16(offset, littleEndian);
    case 4: return view.getInt16(offset, littleEndian);
    case 5: return view.getUint32(offset, littleEndian);
    case 6: return view.getInt32(offset, littleEndian);
    case 7: return view.getFloat32(offset, littleEndian);
    case 8: return view.getFloat64(offset, littleEndian);
    default: return NaN;
  }
}

/** 无符号整型全量程归一（有符号按 -max..max），浮点按 0-1。 */
export function normalizeChannel(v: number, type: number): number {
  if (type >= 7) return Math.max(0, Math.min(1, v)); // 浮点
  switch (type) {
    case 1: return v / 255;
    case 3: return v / 65535;
    case 5: return v / 4294967295;
    case 2: return (v + 128) / 255;
    case 4: return (v + 32768) / 65535;
    case 6: return (v + 2147483648) / 4294967295;
    default: return 0;
  }
}

// ---- 四元数旋转 ----

function quatToMat3(q: { x: number; y: number; z: number; w: number }): Float32Array {
  const m = new Float32Array(9);
  const { x, y, z, w } = q;
  m[0] = 1 - 2 * (y * y + z * z);
  m[1] = 2 * (x * y - w * z);
  m[2] = 2 * (x * z + w * y);
  m[3] = 2 * (x * y + w * z);
  m[4] = 1 - 2 * (x * x + z * z);
  m[5] = 2 * (y * z - w * x);
  m[6] = 2 * (x * z - w * y);
  m[7] = 2 * (y * z + w * x);
  m[8] = 1 - 2 * (x * x + y * y);
  return m;
}

// ---- 字段选取 ----

export function pickColorMode(fields: PackedField[]): { mode: PointColorMode; colorField?: string } {
  const names = new Set(fields.map((f) => f.name));
  if (names.has("red") && names.has("green") && names.has("blue")) {
    return { mode: "rgba-separate" };
  }
  for (const n of ["rgb", "rgba"]) {
    const f = fields.find((x) => x.name === n);
    if (f && NUMERIC_SIZE[f.type] === 4 && f.type !== 7) return { mode: "packed" };
  }
  if (names.has("intensity")) return { mode: "field", colorField: "intensity" };
  if (names.has("x")) return { mode: "field", colorField: "x" };
  return { mode: "flat" };
}

// ---- 主解码 ----

export function decodePointCloud(msg: PointCloudMessage<string | Uint8Array>, opts: PointCloudDecodeOptions): PointCloudResult {
  const stride = msg.pointStride > 0 ? msg.pointStride : 0;
  // 输入可能为原始字节或 base64，点数统一按解码后字节数计算
  // （用 base64 长度会多算约 4/3，导致越界读）
  // 快速 base64 解码：Uint8Array.fromBase64（Chrome 133+）优先，回退手写循环
  // （大点云用 .from(callback) 会有千万级回调开销）
  const bin = typeof msg.data === "string" ? decodeBase64(msg.data) : msg.data;
  const rawCount = stride > 0 ? Math.floor(bin.byteLength / stride) : 0;
  if (rawCount === 0 || stride === 0) {
    return { vertexData: new Float32Array(0), vertexCount: 0, totalCount: 0, bounds: null, chunks: [] };
  }
  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);

  // 抽稀步长
  const outCount = Math.min(rawCount, MAX_POINTS, Math.max(1, Math.floor(opts.maxPoints ?? MAX_POINTS)));

  // 位置字段
  const fx = msg.fields.find((f) => f.name === "x");
  const fy = msg.fields.find((f) => f.name === "y");
  const fz = msg.fields.find((f) => f.name === "z");

  // 颜色：解析期确定实际生效模式（声明模式缺字段时回退 flat）
  let mode = opts.mode;
  const byName = new Map(msg.fields.map((f) => [f.name, f]));
  if (mode === "rgba-separate" && !(byName.has("red") && byName.has("green") && byName.has("blue"))) mode = "flat";
  if (mode === "packed") {
    const f = byName.get("rgb") ?? byName.get("rgba");
    if (!f || NUMERIC_SIZE[f.type] !== 4 || f.type === 7) mode = "flat";
  }
  const isDistance = opts.colorField === "<distance>";
  if (mode === "field" && !byName.has(opts.colorField ?? "") && !isDistance) mode = "flat";

  const fieldScalar = mode === "field" ? (isDistance ? fx ?? fy ?? fz : byName.get(opts.colorField!)) : undefined;
  const fRed = byName.get("red");
  const fGreen = byName.get("green");
  const fBlue = byName.get("blue");
  const fAlpha = byName.get("alpha");
  const fPacked = byName.get("rgb") ?? byName.get("rgba");

  // colormap 归一化范围（先扫描标量 min/max）
  let sMin = Infinity;
  let sMax = -Infinity;
  if (fieldScalar) {
    for (let i = 0; i < rawCount; i += Math.max(1, Math.floor(rawCount / 65536))) {
      const off = i * stride + fieldScalar.offset;
      let v = readNumeric(view, off, fieldScalar.type);
      if (opts.colorField === "<distance>") {
        const px = fx ? readNumeric(view, i * stride + fx.offset, fx.type) : 0;
        const py = fy ? readNumeric(view, i * stride + fy.offset, fy.type) : 0;
        const pz = fz ? readNumeric(view, i * stride + fz.offset, fz.type) : 0;
        v = Math.hypot(px, py, pz);
      }
      if (Number.isFinite(v)) {
        sMin = Math.min(sMin, v);
        sMax = Math.max(sMax, v);
      }
    }
    if (!Number.isFinite(sMin)) { sMin = 0; sMax = 1; }
    if (sMax <= sMin) sMax = sMin + 1;
  }

  const flat = opts.flatColor ?? [0.4, 0.7, 1.0, 1.0];
  const sRange = sMax - sMin || 1;
  const verts = new Float32Array(outCount * 7);
  let m = quatToMat3(msg.pose.orientation);
  let off3 = msg.pose.position;
  // TF 叠加：世界 = Frame ∘ Pose ∘ 局部
  if (opts.resolveFrame) {
    const fx = opts.resolveFrame(msg.frameId);
    if (fx) {
      const fm = fx.m;
      const nm = new Float32Array(9);
      for (let r = 0; r < 3; r++)
        for (let c = 0; c < 3; c++) {
          nm[r * 3 + c] = fm[r * 3] * m[c] + fm[r * 3 + 1] * m[3 + c] + fm[r * 3 + 2] * m[6 + c];
        }
      m = nm;
      off3 = {
        x: fm[0] * off3.x + fm[1] * off3.y + fm[2] * off3.z + fx.t[0],
        y: fm[3] * off3.x + fm[4] * off3.y + fm[5] * off3.z + fx.t[1],
        z: fm[6] * off3.x + fm[7] * off3.y + fm[8] * off3.z + fx.t[2],
      };
    }
  }
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let out = 0;
  let valid: Uint32Array | undefined;
  for (let sample = 0; sample < outCount; sample++) {
    const i = Math.floor(sample * rawCount / outCount);
    const base = i * stride;
    let px = fx ? readNumeric(view, base + fx.offset, fx.type) : 0;
    let py = fy ? readNumeric(view, base + fy.offset, fy.type) : 0;
    let pz = fz ? readNumeric(view, base + fz.offset, fz.type) : 0;
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) continue;
    if (opts.retainFields && sample !== out) {
      if (!valid) {
        valid = new Uint32Array(outCount);
        for (let j = 0; j < out; j++) valid[j] = Math.floor(j * rawCount / outCount);
      }
      valid[out] = i;
    }
    // pose 变换
    const wx = m[0] * px + m[1] * py + m[2] * pz + off3.x;
    const wy = m[3] * px + m[4] * py + m[5] * pz + off3.y;
    const wz = m[6] * px + m[7] * py + m[8] * pz + off3.z;

    let r = flat[0], g = flat[1], b = flat[2], a = flat[3];
    if (mode === "rgba-separate" && fRed && fGreen && fBlue) {
      r = normalizeChannel(readNumeric(view, base + fRed.offset, fRed.type), fRed.type);
      g = normalizeChannel(readNumeric(view, base + fGreen.offset, fGreen.type), fGreen.type);
      b = normalizeChannel(readNumeric(view, base + fBlue.offset, fBlue.type), fBlue.type);
      a = fAlpha ? normalizeChannel(readNumeric(view, base + fAlpha.offset, fAlpha.type), fAlpha.type) : 1;
    } else if (mode === "packed" && fPacked) {
      const u = readNumeric(view, base + fPacked.offset, fPacked.type) >>> 0;
      b = (u & 0xff) / 255;
      g = ((u >> 8) & 0xff) / 255;
      r = ((u >> 16) & 0xff) / 255;
      a = fPacked.name === "rgba" ? ((u >>> 24) & 0xff) / 255 : 1;
    } else if (mode === "field" && fieldScalar) {
      let v = readNumeric(view, base + fieldScalar.offset, fieldScalar.type);
      if (isDistance) v = Math.hypot(px, py, pz);
      // LUT 查表（消除每点数组分配）
      let idx = ((v - sMin) / sRange) * 255;
      idx = idx < 0 ? 0 : idx > 255 ? 255 : idx;
      const li = idx | 0;
      r = TURBO_LUT[li * 3];
      g = TURBO_LUT[li * 3 + 1];
      b = TURBO_LUT[li * 3 + 2];
      a = 1;
    }

    verts[out * 7] = wx;
    verts[out * 7 + 1] = wy;
    verts[out * 7 + 2] = wz;
    verts[out * 7 + 3] = r;
    verts[out * 7 + 4] = g;
    verts[out * 7 + 5] = b;
    verts[out * 7 + 6] = a;
    min[0] = Math.min(min[0], wx); max[0] = Math.max(max[0], wx);
    min[1] = Math.min(min[1], wy); max[1] = Math.max(max[1], wy);
    min[2] = Math.min(min[2], wz); max[2] = Math.max(max[2], wz);
    out += 1;
  }
  const finite = out > 0 && Number.isFinite(min[0]) && Number.isFinite(min[2]);

  // 分块 AABB（渲染期视锥裁剪）
  const finalCount = out;
  const chunks: PointChunk[] = [];
  for (let start = 0; start < finalCount; start += CHUNK_POINTS) {
    const end = Math.min(finalCount, start + CHUNK_POINTS);
    const cmin: [number, number, number] = [Infinity, Infinity, Infinity];
    const cmax: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = start; i < end; i++) {
      const o = i * 7;
      for (let k = 0; k < 3; k++) {
        const v = verts[o + k];
        if (v < cmin[k]) cmin[k] = v;
        if (v > cmax[k]) cmax[k] = v;
      }
    }
    chunks.push({ start, count: end - start, min: cmin, max: cmax });
  }

  return {
    fields: opts.retainFields ? {
      fields: msg.fields, view,
      base: index => (valid ? valid[index] : Math.floor(index * rawCount / outCount)) * stride,
    } : undefined,
    range: fieldScalar ? [sMin, sMax] : undefined,
    vertexData: verts.subarray(0, out * 7),
    vertexCount: finalCount,
    totalCount: rawCount,
    bounds: finite ? { min, max } : null,
    chunks,
  };
}
