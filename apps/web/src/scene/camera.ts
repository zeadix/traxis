/**
 * 相机标定解析与 3D→2D 投影（B8）。
 *
 * 支持三种来源：
 * 1. 语料自定义 CDR `cameraparamsbev`（逆向布局：w@28, h@32, T f32[16]@36, K f32[9]@100, D@136）；
 * 2. sensor_msgs/CameraInfo（CDR：header, height, width, distortion_model, D[], K[9], R[9], P[12]）；
 * 3. foxglove.CameraCalibration（protobuf，按字段号扫描）。
 *
 * 投影约定：p_cam = T_cw · p_world（T 为 4x4 行主序），u = fx*x/z + cx，v = fy*y/z + cy。
 */

export interface CameraCalib {
  width: number;
  height: number;
  /** 3x3 行主序：fx,0,cx, 0,fy,cy, 0,0,1 */
  k: [number, number, number, number, number, number, number, number, number];
  /** 4x4 行主序（world → camera） */
  t: number[];
  /** 畸变系数 */
  d: number[];
  model?: string;
  r?: number[];
  p?: number[];
  frameId: string;
  source: "corpus" | "camerainfo" | "foxglove";
}

function plausible(fx: number, fy: number, cx: number, cy: number, w: number, h: number): boolean {
  return (
    Number.isFinite(fx) &&
    Number.isFinite(fy) &&
    fx > 1 &&
    fy > 1 &&
    fx < 1e6 &&
    fy < 1e6 &&
    cx >= 0 &&
    cx <= w * 2 &&
    cy >= 0 &&
    cy <= h * 2
  );
}

/** 语料自定义布局（逆向）：w@28 h@32 T@36 K@100。 */
function parseCorpus(view: DataView): CameraCalib | null {
  if (view.byteLength < 136) return null;
  const w = view.getUint32(28, true);
  const h = view.getUint32(32, true);
  if (w < 16 || w > 65536 || h < 16 || h > 65536) return null;
  const t: number[] = [];
  for (let i = 0; i < 16; i++) t.push(view.getFloat32(36 + i * 4, true));
  const k: number[] = [];
  for (let i = 0; i < 9; i++) k.push(view.getFloat32(100 + i * 4, true));
  if (!plausible(k[0], k[4], k[2], k[5], w, h)) return null;
  const d: number[] = [];
  for (let off = 136; off + 4 <= Math.min(view.byteLength, 176); off += 4) d.push(view.getFloat32(off, true));
  return {
    width: w,
    height: h,
    k: k as CameraCalib["k"],
    t,
    d,
    frameId: "",
    source: "corpus",
  };
}

/** sensor_msgs/CameraInfo CDR：header + height + width + D[] + K[9] + R[9] + P[12]。 */
function parseCameraInfoCdr(view: DataView): CameraCalib | null {
  // CDR 封装头 4 字节
  if (view.byteLength < 16 || view.getUint16(0) > 1) return null;
  const le = view.getUint16(0) === 1;
  let pos = 12;
  const align = (n: number) => {
    pos += (n - ((pos - 4) % n)) % n;
  };
  function uint() {
    align(4);
    const v = view.getUint32(pos, le);
    pos += 4;
    return v;
  }
  function str() {
    const n = uint();
    if (!n || view.getUint8(pos + n - 1) !== 0) throw new Error("invalid CDR string");
    const value = new TextDecoder().decode(new Uint8Array(view.buffer, view.byteOffset + pos, n - 1));
    pos += n;
    return value;
  }
  function doubles(n: number) {
    align(8);
    return Array.from({ length: n }, () => {
      const v = view.getFloat64(pos, le);
      pos += 8;
      return v;
    });
  }
  try {
    const frameId = str();
    const height = uint(),
      width = uint();
    const model = str();
    const count = uint();
    if (count > 32) return null;
    const d = doubles(count),
      k = doubles(9);
    const r = doubles(9),
      p = doubles(12);
    if (pos + 25 > view.byteLength || !plausible(k[0], k[4], k[2], k[5], width, height)) return null;
    return {
      width,
      height,
      frameId,
      model,
      d,
      r,
      p,
      k: k as CameraCalib["k"],
      t: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      source: "camerainfo",
    };
  } catch {
    return null;
  }
}

/** foxglove.CameraCalibration（protobuf wire 扫描）。 */
function parseFoxgloveProtobuf(bytes: Uint8Array): CameraCalib | null {
  let pos = 0;
  const varint = (): number => {
    let v = 0;
    let s = 0;
    while (pos < bytes.length) {
      const b = bytes[pos++];
      v |= (b & 0x7f) << s;
      if ((b & 0x80) === 0) return v >>> 0;
      s += 7;
    }
    throw new Error("eof");
  };
  let width = 0;
  let height = 0;
  let frameId = "",
    model = "";
  const fields: number[][] = [[], [], [], []];
  const [d, k, r, p] = fields;
  try {
    while (pos < bytes.length) {
      const key = varint();
      const f = key >> 3;
      const wt = key & 7;
      if (wt === 0) {
        const v = varint();
        if (f === 2) width = v;
        else if (f === 3) height = v;
      } else if (wt === 2) {
        const len = varint();
        if (len > bytes.length - pos) return null;
        const data = bytes.subarray(pos, pos + len);
        if (f === 4) model = new TextDecoder().decode(data);
        if (f === 9) frameId = new TextDecoder().decode(data);
        if (f >= 5 && f <= 8) {
          if (len % 8 || len > 256) return null;
          const dv = new DataView(data.buffer, data.byteOffset, len);
          for (let i = 0; i < len; i += 8) fields[f - 5].push(dv.getFloat64(i, true));
        }
        pos += len;
      } else if (wt === 1) {
        if (f >= 5 && f <= 8)
          fields[f - 5].push(new DataView(bytes.buffer, bytes.byteOffset + pos, 8).getFloat64(0, true));
        pos += 8;
      } else if (wt === 5) {
        const v = new DataView(bytes.buffer, bytes.byteOffset + pos, 4).getUint32(0, true);
        if (f === 2) width = v;
        if (f === 3) height = v;
        pos += 4;
      } else break;
    }
  } catch {
    return null;
  }
  if (!width || !height || k.length !== 9 || !plausible(k[0], k[4], k[2], k[5], width, height)) return null;
  const t = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  return { width, height, k: k.slice(0, 9) as CameraCalib["k"], t, d, frameId, model, r, p, source: "foxglove" };
}

/** 自动识别解析（依次尝试 语料布局 → CameraInfo CDR → Foxglove protobuf）。 */
export function parseCameraCalibration(bytes: Uint8Array): CameraCalib | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return parseCameraInfoCdr(view) ?? parseFoxgloveProtobuf(bytes) ?? parseCorpus(view);
}

export interface Projected2D {
  u: number;
  v: number;
  /** 相机空间 z（>0 在相机前方） */
  z: number;
  visible: boolean;
}

/** 世界点 → 图像像素。 */
export function projectPoint(calib: CameraCalib, p: [number, number, number]): Projected2D {
  const t = calib.t;
  // p_cam = T · [x,y,z,1]
  const x = t[0] * p[0] + t[1] * p[1] + t[2] * p[2] + t[3];
  const y = t[4] * p[0] + t[5] * p[1] + t[6] * p[2] + t[7];
  const z = t[8] * p[0] + t[9] * p[1] + t[10] * p[2] + t[11];
  if (!Number.isFinite(z) || z <= 1e-6) return { u: NaN, v: NaN, z, visible: false };
  const kk = calib.k;
  let nx = x / z,
    ny = y / z;
  if (calib.model === "equidistant" || calib.model === "fisheye") {
    const [k1 = 0, k2 = 0, k3 = 0, k4 = 0] = calib.d;
    const r = Math.hypot(nx, ny),
      theta = Math.atan(r),
      q = theta * theta;
    const factor = r > 1e-12 ? (theta * (1 + q * (k1 + q * (k2 + q * (k3 + q * k4))))) / r : 1;
    nx *= factor;
    ny *= factor;
  }
  if (calib.model === "plumb_bob" || calib.model === "rational_polynomial") {
    const [k1 = 0, k2 = 0, p1 = 0, p2 = 0, k3 = 0, k4 = 0, k5 = 0, k6 = 0] = calib.d;
    const r2 = nx * nx + ny * ny;
    const radial = (1 + r2 * (k1 + r2 * (k2 + r2 * k3))) / (1 + r2 * (k4 + r2 * (k5 + r2 * k6)));
    const dx = 2 * p1 * nx * ny + p2 * (r2 + 2 * nx * nx);
    const dy = p1 * (r2 + 2 * ny * ny) + 2 * p2 * nx * ny;
    nx = nx * radial + dx;
    ny = ny * radial + dy;
  }
  const u = kk[0] * nx + kk[2];
  const v = kk[4] * ny + kk[5];
  return { u, v, z, visible: u >= 0 && u <= calib.width && v >= 0 && v <= calib.height };
}

export function projectBox(calib: CameraCalib, cube: Float32Array, offset: number,
                           shape: "cube" | "sphere" | "cylinder" | "cone" = "cube") {
  // The inspector and linked image display the same oriented bounding volume.
  // Keep the base pivot of cylinders (+Z) and arrowheads (+X).
  const radius = shape==="cylinder" ? Math.max(cube[offset+19],cube[offset+20]) : 1;
  const edges: { x1: number; y1: number; x2: number; y2: number }[] = [];
  const vertices = Array.from({ length: 8 }, (_, i) => {
    const x = ((i & 1 ? 0.5 : -0.5) + (shape==="cone" ? .5 : 0)) * cube[offset + 12] * radius,
      y = (i & 2 ? 0.5 : -0.5) * cube[offset + 13] * radius,
      z = ((i & 4 ? 0.5 : -0.5) + (shape==="cylinder" ? .5 : 0)) * cube[offset + 14];
    const row = (n: number) =>
      cube[offset + n * 3] * x + cube[offset + n * 3 + 1] * y + cube[offset + n * 3 + 2] * z + cube[offset + 9 + n];
    return projectPoint(calib, [row(0), row(1), row(2)]);
  });
  const visible = vertices.filter((v) => Number.isFinite(v.u) && Number.isFinite(v.v));
  if (visible.length !== 8) return;
  const u = visible.map((v) => v.u),
    v = visible.map((v) => v.v);
  const x = Math.min(...u),
    y = Math.min(...v),
    right = Math.max(...u),
    bottom = Math.max(...v);
  if (right < 0 || bottom < 0 || x > calib.width || y > calib.height) return;
  vertices.forEach((p, i) => {
    for (const bit of [1, 2, 4])
      if (!(i & bit)) {
        const q = vertices[i | bit];
        edges.push({ x1: p.u, y1: p.v, x2: q.u, y2: q.v });
      }
  });
  return { x, y, w: right - x, h: bottom - y, edges };
}

/** 相机在指定距离处的视锥四角（世界系，用于 3D 绘制）。 */
export function frustumCorners(calib: CameraCalib, depth = 8): [number, number, number][] {
  // 从 T 求逆（刚体）：R^T, -R^T t
  const t = calib.t;
  const r = [
    [t[0], t[1], t[2]],
    [t[4], t[5], t[6]],
    [t[8], t[9], t[10]],
  ];
  const tr = [t[3], t[7], t[11]];
  const rt = (i: number, j: number) => r[j][i]; // 转置
  const camPos: [number, number, number] = [
    -(rt(0, 0) * tr[0] + rt(0, 1) * tr[1] + rt(0, 2) * tr[2]),
    -(rt(1, 0) * tr[0] + rt(1, 1) * tr[1] + rt(1, 2) * tr[2]),
    -(rt(2, 0) * tr[0] + rt(2, 1) * tr[1] + rt(2, 2) * tr[2]),
  ];
  const kk = calib.k;
  const corners: [number, number, number][] = [];
  for (const [px, py] of [
    [0, 0],
    [calib.width, 0],
    [calib.width, calib.height],
    [0, calib.height],
  ]) {
    // 反投影到相机空间 z=depth
    const cx = ((px - kk[2]) * depth) / kk[0];
    const cy = ((py - kk[5]) * depth) / kk[4];
    const p: [number, number, number] = [cx, cy, depth];
    // 相机 → 世界
    corners.push([
      rt(0, 0) * p[0] + rt(0, 1) * p[1] + rt(0, 2) * p[2] + camPos[0],
      rt(1, 0) * p[0] + rt(1, 1) * p[1] + rt(1, 2) * p[2] + camPos[1],
      rt(2, 0) * p[0] + rt(2, 1) * p[1] + rt(2, 2) * p[2] + camPos[2],
    ]);
  }
  return corners;
}
