import type { CameraCalib } from "./camera";
// ROS sensor_msgs/Image. Read stride and byte order from the original message,
// since the grayscale preview has already lost the metric pixel values.
export function depthImage(bytes: Uint8Array, cdr: boolean) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const little = !cdr || bytes[1] === 1;
  if (cdr && (bytes[0] !== 0 || bytes[1] > 1)) throw Error("Invalid CDR");
  let at = 12; // ROS1 sequence + stamp, or CDR header + stamp
  function word() {
    if (cdr) at = Math.ceil(at / 4) * 4;
    const value = view.getUint32(at, little);
    at += 4;
    return value;
  }
  function string() {
    const length = word();
    if (length > bytes.length - at) throw Error("Truncated image");
    const text = new TextDecoder().decode(bytes.subarray(at, at + length));
    at += length;
    return text.replace(/\0$/, "");
  }
  const frame = string(),
    height = word(),
    width = word(),
    encoding = string();
  const le = !bytes[at++],
    step = word(),
    length = word();
  const size = encoding === "32FC1" ? 4 : encoding === "16UC1" || encoding === "mono16" ? 2 : 0;
  if (
    !size ||
    !width ||
    !height ||
    width * height > 16777216 ||
    step < width * size ||
    step * height > length ||
    at + length > bytes.length
  )
    throw Error("Invalid depth image");
  const read = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return NaN;
    const index = at + Math.trunc(y) * step + Math.trunc(x) * size;
    const d = size === 4 ? view.getFloat32(index, le) : view.getUint16(index, le);
    return Number.isFinite(d) && d > 0 ? d : NaN;
  };
  return { frame, width, height, encoding, read };
}

type Depth = ReturnType<typeof depthImage>;

// Depth is Z along the optical axis, not Euclidean range. Never infer that
// a distorted camera image is rectified just because a P matrix is present.
export function depthProjection(image: Depth, calibration: CameraCalib | null, rectified: boolean) {
  if (
    !calibration ||
    !image.frame ||
    image.frame !== calibration.frameId ||
    image.width !== calibration.width ||
    image.height !== calibration.height ||
    image.encoding === "mono16"
  )
    return;
  const { k, p, d, model } = calibration;
  if (!rectified && (d.some((x) => x !== 0) || !["", "plumb_bob", "rational_polynomial"].includes(model ?? ""))) return;
  if (rectified && (!p || p.length !== 12 || p[8] !== 0 || p[9] !== 0 || p[10] !== 1 || p[11] !== 0)) return;
  const matrix = rectified ? p! : k,
    stride = rectified ? 4 : 3;
  const fx = matrix[0],
    fy = matrix[stride + 1],
    cx = matrix[2],
    cy = matrix[stride + 2];
  if (!(fx > 0 && fy > 0) || matrix[1] !== 0 || matrix[stride] !== 0 || ![fx, fy, cx, cy].every(Number.isFinite))
    return;
  const scale = image.encoding === "16UC1" ? 0.001 : 1;
  return (u: number, v: number) => {
    const z = image.read(u, v) * scale;
    if (!Number.isFinite(z)) return;
    return [((u - cx) * z) / fx, ((v - cy) * z) / fy, z] as const;
  };
}
export function depthStep(width: number, height: number) {
  let step = 1;
  while (Math.ceil(width / step) * Math.ceil(height / step) > 500000) step++;
  return step;
}
export function depthCloud(image: Depth, project: NonNullable<ReturnType<typeof depthProjection>>) {
  const { width, height } = image;
  const step = depthStep(width, height);
  const out = new Float32Array(7 * Math.ceil(width / step) * Math.ceil(height / step));
  let n = 0,
    far = 0;
  for (let v = 0; v < height; v += step)
    for (let u = 0; u < width; u += step) {
      const pt = project(u, v);
      if (!pt) continue;
      out[n] = pt[0];
      out[n + 1] = pt[1];
      out[n + 2] = pt[2];
      far = Math.max(far, pt[2]);
      n += 7;
    }
  for (let i = 0; i < n; i += 7) {
    const f = Math.min(1, out[i + 2] / far);
    out[i + 3] = Math.min(1, 2 * (1 - f));
    out[i + 4] = 1 - Math.abs(2 * f - 1);
    out[i + 5] = Math.min(1, 2 * f);
    out[i + 6] = 1;
  }
  return out.subarray(0, n);
}
