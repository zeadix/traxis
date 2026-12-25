/**
 * H4：单位几何体（WebGPU/WebGL2 渲染器共用）。
 * 顶点布局：pos.xyz(3) + nrm.xyz(3) = 6 float/顶点（24 字节；法线在偏移 12）。
 * 两个渲染器都按这个布局读（location 0 = floats 0..2，location 8 = floats 3..5）。
 */

function interleave(pos: number[], nrm: number[]): Float32Array {
  const out: number[] = [];
  for (let i = 0; i < pos.length; i += 3) out.push(pos[i], pos[i + 1], pos[i + 2], nrm[i], nrm[i + 1], nrm[i + 2]);
  return new Float32Array(out);
}

export function buildUnitCube(): Float32Array {
  const h = 0.5;
  const v = [
    [-h, -h, -h], [h, -h, -h], [h, h, -h], [-h, h, -h],
    [-h, -h, h], [h, -h, h], [h, h, h], [-h, h, h],
  ];
  // [面顶点4个, 法线]
  const faces: [number[], number[]][] = [
    [[4, 5, 6, 7], [0, 0, 1]],
    [[1, 0, 3, 2], [0, 0, -1]],
    [[5, 1, 2, 6], [1, 0, 0]],
    [[0, 4, 7, 3], [-1, 0, 0]],
    [[7, 6, 2, 3], [0, 1, 0]],
    [[0, 1, 5, 4], [0, -1, 0]],
  ];
  const pos: number[] = [];
  const nrm: number[] = [];
  for (const [f, n] of faces) {
    for (const idx of [f[0], f[1], f[2], f[0], f[2], f[3]]) {
      pos.push(v[idx][0], v[idx][1], v[idx][2]);
      nrm.push(n[0], n[1], n[2]);
    }
  }
  return interleave(pos, nrm);
}

export function buildUnitSphere(): Float32Array {
  const RINGS = 12;
  const SEGS = 16;
  const pos: number[] = [];
  const nrm: number[] = [];
  const at = (r: number, s: number): number[] => {
    const phi = (r / RINGS) * Math.PI;
    const th = (s / SEGS) * Math.PI * 2;
    return [0.5 * Math.sin(phi) * Math.cos(th), 0.5 * Math.sin(phi) * Math.sin(th), 0.5 * Math.cos(phi)];
  };
  const push = (p: number[]) => {
    pos.push(p[0], p[1], p[2]);
    const l = Math.hypot(p[0], p[1], p[2]) || 1;
    nrm.push(p[0] / l, p[1] / l, p[2] / l); // 球面法线 = 归一化位置
  };
  for (let r = 0; r < RINGS; r++)
    for (let s = 0; s < SEGS; s++) {
      const a = at(r, s), b = at(r, s + 1), c = at(r + 1, s), d = at(r + 1, s + 1);
      push(a); push(c); push(b);
      push(b); push(c); push(d);
    }
  return interleave(pos, nrm);
}

export function buildUnitCylinder(): Float32Array {
  const SEGS = 18;
  const pos: number[] = [];
  const nrm: number[] = [];
  const ring = (z: number, s: number): number[] => [
    0.5 * Math.cos((s / SEGS) * Math.PI * 2), 0.5 * Math.sin((s / SEGS) * Math.PI * 2), z,
  ];
  const radial = (s: number): number[] => [Math.cos((s / SEGS) * Math.PI * 2), Math.sin((s / SEGS) * Math.PI * 2), 0];
  for (let s = 0; s < SEGS; s++) {
    const a = ring(0, s), b = ring(0, s + 1), c = ring(1, s), d = ring(1, s + 1);
    const na = radial(s), nb = radial(s + 1);
    pos.push(...a); nrm.push(...na);
    pos.push(...c); nrm.push(...na);
    pos.push(...b); nrm.push(...nb);
    pos.push(...b); nrm.push(...nb);
    pos.push(...c); nrm.push(...na);
    pos.push(...d); nrm.push(...nb);
  }
  for (const z of [0, 1] as const) {
    const ctr = [0, 0, z];
    const n = [0, 0, z === 0 ? -1 : 1];
    for (let s = 0; s < SEGS; s++) {
      const p1 = ring(z, s), p2 = ring(z, s + 1);
      const tri = z === 0 ? [ctr, p2, p1] : [ctr, p1, p2];
      for (const p of tri) {
        pos.push(...p);
        nrm.push(...n);
      }
    }
  }
  return interleave(pos, nrm);
}

export function buildUnitCone(): Float32Array {
  const SEGS = 18;
  const ROWS = 8;
  const pos: number[] = [];
  const nrm: number[] = [];
  const at = (r: number, s: number): number[] => {
    const v = r / ROWS;
    const sc = 1 - v;
    return [v, 0.5 * sc * Math.cos((s / SEGS) * Math.PI * 2), 0.5 * sc * Math.sin((s / SEGS) * Math.PI * 2)];
  };
  const nrmAt = (s: number): number[] => {
    const th = (s / SEGS) * Math.PI * 2;
    // 圆锥侧面法线：径向分量 + 轴向（斜度）
    return [0.5, Math.cos(th), Math.sin(th)].map((x) => {
      const l = Math.hypot(0.5, 1);
      return x / l;
    });
  };
  for (let r = 0; r < ROWS; r++)
    for (let s = 0; s < SEGS; s++) {
      const a = at(r, s), b = at(r, s + 1), c = at(r + 1, s), d = at(r + 1, s + 1);
      const na = nrmAt(s), nb = nrmAt(s + 1);
      pos.push(...a); nrm.push(...na);
      pos.push(...c); nrm.push(...na);
      pos.push(...b); nrm.push(...nb);
      pos.push(...b); nrm.push(...nb);
      pos.push(...c); nrm.push(...na);
      pos.push(...d); nrm.push(...nb);
    }
  return interleave(pos, nrm);
}

