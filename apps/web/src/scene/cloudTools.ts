// Buffers have already been transformed into the scene's fixed frame.
export type XYZ = [number, number, number];
export function pickPoint(
  verts: Float32Array,
  m: ArrayLike<number>,
  w: number,
  h: number,
  px: number,
  py: number,
  radius = 10,
  indices?:Uint32Array,
) {
  let best = radius ** 2,
    depth = Infinity,
    index = -1;
  const n=indices?.length??verts.length/7;
  for(let j=0;j<n;j++){
    const i=(indices?indices[j]:j)*7;
    if(!(verts[i+6]>0))continue;
    const x = verts[i],
      y = verts[i + 1],
      z = verts[i + 2],
      cw = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (!(cw > 1e-4)) continue;
    const sx = ((m[0] * x + m[4] * y + m[8] * z + m[12]) / cw + 1) * 0.5 * w;
    const sy = (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / cw) * 0.5 * h;
    if(sx<0||sy<0||sx>w||sy>h)continue;
    const d = (sx - px) ** 2 + (sy - py) ** 2;
    const clip = (m[2] * x + m[6] * y + m[10] * z + m[14]) / cw;
    if (clip < -1 || clip > 1 || !(d < best || (d === best && clip < depth))) continue;
    depth = clip;
    index = i;
    best = d;
  }
  if (index < 0) return;
  return {
    xyz: [verts[index], verts[index + 1], verts[index + 2]] as XYZ,
    rgb: Array.from(verts.slice(index + 3, index + 6)),
    index: index / 7,
  };
}
export function cropCloud(src: Float32Array, lo: number, hi: number, radius: number) {
  if (lo === -Infinity && hi === Infinity && !radius) return src;
  const filtered = new Float32Array(src.length);
  let n = 0;
  for (let i = 0; i < src.length; i += 7) {
    if (src[i + 2] < lo || src[i + 2] > hi || (radius > 0 && src[i] ** 2 + src[i + 1] ** 2 > radius ** 2)) continue;
    for (let j = 0; j < 7; j++) filtered[n++] = src[i + j];
  }
  return filtered.slice(0, n);
}
export function exportCloud(verts: Float32Array, format: "ply" | "pcd") {
  const n = verts.length / 7;
  const lines = [
    format === "ply"
      ? [
          "ply",
          "format ascii 1.0",
          "element vertex " + n,
          "property float x",
          "property float y",
          "property float z",
          "property uchar red",
          "property uchar green",
          "property uchar blue",
          "end_header",
        ].join("\n")
      : [
          "VERSION 0.7",
          "FIELDS x y z rgb",
          "SIZE 4 4 4 4",
          "TYPE F F F U",
          "COUNT 1 1 1 1",
          "WIDTH " + n,
          "HEIGHT 1",
          "POINTS " + n,
          "DATA ascii",
        ].join("\n"),
  ];
  const color = (x: number) => Math.min(255, Math.max(0, Math.round(x * 255)));
  for (let i = 0; i < verts.length; i += 7) {
    const r = color(verts[i + 3]),
      g = color(verts[i + 4]),
      b = color(verts[i + 5]);
    lines.push(
      [verts[i], verts[i + 1], verts[i + 2], format === "ply" ? [r, g, b].join(" ") : (r << 16) + (g << 8) + b].join(
        " ",
      ),
    );
  }
  return lines.join("\n") + "\n";
}
export class CloudImportError extends Error {
  readonly key: "scene3d.cloudFormat" | "scene3d.cloudCount" | "scene3d.cloudFields" | "scene3d.cloudEmpty" | "scene3d.cloudLimit";
  constructor(key: CloudImportError["key"]) {
    super(key);
    this.key = key;
  }
}

export function importCloud(text: string) {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map((v) => v.trim());
  const ply = lines[0] === "ply";
  const start = lines.findIndex((v) => v === (ply ? "end_header" : "DATA ascii"));
  if (start < 1 || (ply && !lines.includes("format ascii 1.0"))) throw new CloudImportError("scene3d.cloudFormat");
  const header = lines.slice(0, start);
  const size = Number(
    header
      .find((l) => l.startsWith(ply ? "element vertex " : "POINTS "))
      ?.split(/\s+/)
      .pop(),
  );
  if (!Number.isInteger(size) || size < 1 || size > 2000000 || size > lines.length - start - 1)
    throw new CloudImportError("scene3d.cloudCount");
  const fields = ply
    ? header.filter((l) => l.startsWith("property ")).map((v) => v.split(/\s+/).pop()!)
    : (header
        .find((v) => v.startsWith("FIELDS "))
        ?.split(/\s+/)
        .slice(1) ?? []);
  const [x, y, z, r, g, b, rgb] = ["x", "y", "z", "red", "green", "blue", "rgb"].map((k) => fields.indexOf(k));
  if (Math.min(x, y, z) < 0) throw new CloudImportError("scene3d.cloudFields");
  const asFloat = header.find((v) => v.startsWith("TYPE "))?.split(/\s+/)[rgb + 1] === "F";
  const floats = new Float32Array(1),
    bits = new Uint32Array(floats.buffer);
  const out = new Float32Array(size * 7);
  let count = 0;
  for (let i = 0; i < size; i++) {
    const values = lines[start + 1 + i].split(/\s+/).map(Number);
    if (![values[x], values[y], values[z]].every(Number.isFinite)) continue;
    let packed = 0xb1cadf;
    if (rgb >= 0) {
      floats[0] = values[rgb];
      packed = asFloat ? bits[0] : values[rgb];
    }
    const colors =
      r >= 0 && g >= 0 && b >= 0
        ? [values[r], values[g], values[b]]
        : [(packed >> 16) & 255, (packed >> 8) & 255, packed & 255];
    out.set([values[x], values[y], values[z], ...colors.map((v) => v / 255), 1], count++ * 7);
  }
  if (!count) throw new CloudImportError("scene3d.cloudEmpty");
  return out.subarray(0, 7 * count);
}
