/** Panel-specific artwork. Keep the depth buffer per canvas, not in shared global state. */
import type { TelemetryFrame } from "./model";

type Vec = number[];
type ArmSurface = {
  W: number;
  H: number;
  canvas: HTMLCanvasElement;
  g: CanvasRenderingContext2D;
  im: ImageData;
  depth: Float32Array;
};
const surfaces = new WeakMap<CanvasRenderingContext2D, ArmSurface>();
const shapes = new Map<string, Path2D>();
type Colour = string | CanvasGradient | null;

export type CarState = Pick<TelemetryFrame,"tire"|"door"|"brake"|"turn">;
export function tmDrawCar(ctx: CanvasRenderingContext2D, w: number, h: number, s: CarState, dark: boolean) {
  const u = Math.min(w / 456, h / 800);
  if (!(u > 0)) return;
  ctx.save();
  ctx.translate(w / 2, (h - 800 * u) / 2);
  ctx.scale(u, u);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  const path = (d: string, fill: Colour, stroke?: Colour, width = 2) => {
    if (!shapes.has(d)) shapes.set(d, new Path2D(d));
    const shape = shapes.get(d)!;
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill(shape);
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width;
      ctx.stroke(shape);
    }
  };
  const line = (d: string, c: string, t: number) => path(d, null, c, t);
  const gradient = (x: number, y: number, a: number, b: number, stops: [number, string][]) => {
    const g = ctx.createLinearGradient(x, y, a, b);
    for (const [k, c] of stops) g.addColorStop(k, c);
    return g;
  };
  const sides = (draw: (k: number, signal: boolean) => void) => {
    for (const k of [-1, 1]) {
      ctx.save();
      ctx.scale(k, 1);
      draw(k, k < 0 ? s.turn === "L" : s.turn === "R");
      ctx.restore();
    }
  };
  const body =
    "M0 11 C69 11 123 18 143 46 Q159 67 162 120 L155 152 L154 199 L161 239 L158 391 Q156 506 164 580 L157 616 L157 669 L163 696 L158 735 Q156 770 122 780 Q83 791 0 791 Q-83 791 -122 780 Q-156 770 -158 735 L-163 696 L-157 669 L-157 616 L-164 580 Q-156 506 -158 391 L-161 239 L-154 199 L-155 152 L-162 120 Q-159 67 -143 46 C-123 18 -69 11 0 11 Z";
  const shell = gradient(-165, 0, 165, 0, [
    [0, "#8797b1"],
    [0.035, "#e8f2ff"],
    [0.08, "#fff"],
    [0.15, "#c3d0e3"],
    [0.23, "#edf4fc"],
    [0.44, "#fafcff"],
    [0.72, "#e2eaf6"],
    [0.86, "#b5c5db"],
    [0.91, "#f7fcff"],
    [0.965, "#bdcce0"],
    [1, "#7586a5"],
  ]);
  const shadow = dark ? "rgba(0,0,0,.32)" : "rgba(32,53,92,.09)";
  ctx.save();
  ctx.translate(1, 5);
  path(body, shadow, shadow, 21);
  path(body, shadow, shadow, 10);
  ctx.restore();
  for (const k of [-1, 1]) {
    for (const front of [true, false]) {
      ctx.save();
      ctx.translate(k * 160, front ? 171 : 643);
      if (front) ctx.rotate((-Math.max(-50, Math.min(50, Number(s.tire) || 0)) * Math.PI) / 180);
      const rubber = "M-18 -45 Q-18 -54 -10 -54 L10 -54 Q18 -54 18 -45 V45 Q18 54 10 54 H-10 Q-18 54 -18 45Z";
      path(rubber, "#182336", dark ? "#98a9c6" : "#122037", 2.5);
      line("M-12 -43V43 M12 -43V43", "#48576f", 4);
      line("M-17 -26H17 M-17 -7H17 M-17 12H17 M-17 31H17", "#10192a", 3);
      line("M-10 -46H10", "#8899b4", 3);
      ctx.restore();
    }
  }
  path(body, shell, dark ? "#d5dff0" : "#6b7f9f", 3.5);
  line("M-129 36 Q-97 17 0 17 T129 36", "#fff", 6);
  line("M-98 29 Q0 13 98 29", "#8293ac", 3.5);
  line("M-87 34 Q0 21 87 34", "#fff", 3);
  const hood = gradient(0, 42, 0, 244, [
    [0, "#d5e0f0"],
    [0.2, "#f8fcff"],
    [0.67, "#e4ecf9"],
    [1, "#b0bdd2"],
  ]);
  path("M-97 54 Q0 36 97 54 L135 123 Q144 160 141 226 Q0 159 -141 226 Q-144 160 -135 123Z", hood, "#9dabbe", 2.1);
  sides((_k, signal) => {
    path("M98 58 Q121 113 109 197 L95 193 Q111 159 98 58Z", "rgba(115,137,173,.23)");
    line("M98 60 Q121 129 109 202", "#fff", 3.5);
    line("M147 117 Q137 163 148 221 M146 583 Q137 643 146 697", "#f9fdff", 4);
    path("M85 42 Q130 41 141 59 L149 103 L127 78 L96 62Z", "#24344f", "#697fa0", 2);
    line("M98 48 L127 54 Q136 58 140 73 L143 85", "#a6d7ff", 9);
    line("M98 48 L127 54 Q136 58 140 73 L143 85", signal ? "#ffa000" : "#fff", signal ? 10 : 5);
    line("M132 83 L144 107", "#7592b0", 3);
    line("M155 244 L141 251 M155 421 L133 422 M154 560 L138 611", "#7f91ad", 2);
    line("M151 292 Q144 411 151 553", "#a5b6d0", 2.5);
    line("M149 378 L149 398 M149 530 L150 550", "#687a97", 4);
    path("M146 258 L129 305 L125 563 L144 627 Q136 441 146 258Z", "#263a59", "#7387a3", 2);
    line("M141 298 L134 409 M133 436 L138 565", "#7291b1", 4);
    line("M143 312 L139 403 M139 445 L142 542", "#d0e3f6", 1.6);
    line("M129 418 L141 418", "#121c34", 7);
  });
  const glass = gradient(-134, 235, 125, 684, [
    [0, "#17263e"],
    [0.17, "#4d6b90"],
    [0.29, "#243b60"],
    [0.43, "#152640"],
    [0.63, "#34486b"],
    [0.74, "#1a2c4e"],
    [1, "#50668a"],
  ]);
  const windowShape =
    "M-138 232 Q-136 218 -109 210 Q0 175 109 210 Q136 218 138 232 L118 323 Q113 438 118 558 L135 669 Q137 688 115 696 Q0 723 -115 696 Q-137 688 -135 669 L-118 558 Q-113 438 -118 323Z";
  path(windowShape, glass, "#253756", 5);
  ctx.save();
  ctx.clip(shapes.get(windowShape)!);
  path("M-171 244 L17 177 L-113 453 L-145 434Z", "rgba(178,207,248,.16)");
  path("M-155 514 L33 173 L83 185 L-155 622Z", "rgba(206,222,255,.08)");
  path("M-66 724 L145 395 L147 483 L-6 724Z", "rgba(178,203,236,.09)");
  path("M-145 245 Q0 171 145 245 L144 191 H-145Z", "rgba(8,16,39,.4)");
  line("M-122 670 Q0 692 122 670 M-120 681 Q0 704 120 681", "#7d92b0", 1.6);
  ctx.restore();
  line("M-132 231 L-112 324 Q-106 441 -112 561 L-129 670", "#accee9", 3);
  line("M132 231 L112 324 Q106 441 112 561 L129 670", "#57799d", 3);
  line("M-114 324 Q0 290 114 324 M-114 557 Q0 574 114 557", "#0d192f", 11);
  line("M-114 319 Q0 286 114 319 M-114 562 Q0 579 114 562", "#8da8c7", 2.8);
  path("M-21 202 L21 202 L12 228 Q0 235 -12 228Z", "#16243e");
  path("M-129 692 Q0 729 129 692 L140 731 Q0 762 -140 731Z", shell, "#94a4bd", 2.4);
  line("M-124 709 Q0 736 124 709", "#fbfdff", 5);
  line("M-145 744 Q0 781 145 744", "#213454", 13);
  line("M-138 744 Q0 778 138 744", s.brake > 1 ? "#ff3448" : "#ae364d", s.brake > 1 ? 7 : 3.7);
  sides((_k, signal) => {
    path("M149 701 Q163 745 137 759 L64 762 L85 747 L129 738Z", "#213352");
    line("M75 754 L130 747 Q146 743 149 722", s.brake > 1 ? "#ff273e" : "#b83149", s.brake > 1 ? 12 : 7);
    if (s.brake > 1) line("M82 754 L127 748 Q142 745 147 732", "#ffc2b7", 3);
    if (signal) line("M150 714 Q154 735 139 745", "#ff9e00", 10);
    line("M44 777 L119 768", "#f8fcff", 3);
  });
  if (s.brake > 1) line("M-43 698 Q0 701 43 698", "#ff4659", 6);
  if (s.door) {
    // Only the sill is dark. The gap behind the open door shows the ground.
    path("M-151 268L-138 291L-137 414L-155 417Z", "#27364d", "#8294ae", 2);
    path("M-153 259Q-198 315 -220 398L-202 405L-142 269Z", "#ffb742", "#b25406", 3.5);
    line("M-156 265Q-199 321 -216 394", "#ffde83", 4);
    line("M-207 369L-212 387", "#b55f18", 5);
  }
  sides((k,signal)=>{
    if(s.door && k<0){
      ctx.translate(154,262);
      ctx.rotate(-.35);
      ctx.translate(-154,-262);
    }
    path("M142 267 Q162 247 180 251 Q204 256 197 274 L184 278 L156 273 L144 287Z", "#27364d");
    path("M160 259 Q182 238 198 264 Q192 274 166 266Z", k < 0 ? "#f1f6ff" : "#d3dfed", "#8294ae", 2);
    if (signal) line("M177 251 Q192 248 197 262", "#ff9a00", 6);
  });
  ctx.restore();
}
export function tmDrawArm(ctx: CanvasRenderingContext2D, w: number, h: number, s: TelemetryFrame, dark: boolean) {
  if (!(w > 0 && h > 0)) return;
  const pi = Math.PI,
    rad = pi / 180,
    sin = Math.sin,
    cos = Math.cos,
    sq = Math.sqrt;
  const step = (a: Vec, b: Vec, t: number) => [a[0] + b[0] * t, a[1] + b[1] * t, a[2] + b[2] * t];
  const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a: Vec, b: Vec) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const mix = (a: Vec, k: number, b: Vec, t: number) => [
    a[0] * k + b[0] * t,
    a[1] * k + b[1] * t,
    a[2] * k + b[2] * t,
  ];
  const unit = (v: Vec) => v.map((x) => x / sq(dot(v, v)));
  const turn = (a: Vec, b: Vec, t: number) => mix(a, cos(t), b, sin(t));
  const O = [0, 0, 0],
    X = [1, 0, 0],
    Y = [0, 1, 0],
    Z = [0, 0, 1];
  const [yaw, shoulder, elbow, roll, wrist, tool] = s.joints.map((angle) => angle * rad);
  const forward = turn(X, Y, yaw),
    side = cross(forward, Z);
  const arm = turn(Z, forward, shoulder),
    fore = turn(Z, forward, shoulder + elbow);
  const wristAxis = turn(side, cross(fore, side), roll),
    bend = cross(fore, wristAxis);
  const end = turn(fore, bend, wrist),
    jaw = turn(cross(end, wristAxis), wristAxis, tool);
  const A = [0, 0, 43],
    B = step(A, arm, 79),
    C = step(B, fore, 72),
    D = step(C, end, 38);
  const right = turn(X, Y, 17 * rad),
    camera = turn(cross(right, Z), Z, 21 * rad),
    down = cross(right, camera);
  const k = Math.min(w / 177, h / 162),
    px = (p: Vec) => dot(p, right) * k,
    py = (p: Vec) => dot(p, down) * k;
  const ox = Math.max(26 * k, Math.min(w / 2 - 61 * k, w - Math.max(px(C), px(D)) - 11 * k));
  const oy = Math.min(h - 10 * k, Math.max(h / 2 + 64 * k, -Math.min(py(C), py(D)) + 12 * k));
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  ctx.clip();
  ctx.translate(ox, oy);
  const grid = ctx.createRadialGradient(32 * k, 0, 0, 32 * k, 0, 119 * k);
  grid.addColorStop(0, dark ? "rgba(156,179,228,.35)" : "rgba(120,147,181,.38)");
  grid.addColorStop(1, dark ? "rgba(156,179,228,0)" : "rgba(120,147,181,0)");
  ctx.lineWidth = 0.7;
  ctx.strokeStyle = grid;
  ctx.beginPath();
  for (let n = -300; n <= 300; n += 22) {
    for (const [a, b] of [
      [X, Y],
      [Y, X],
    ]) {
      const lo = mix(a, n, b, -300),
        hi = mix(a, n, b, 300);
      ctx.moveTo(px(lo), py(lo));
      ctx.lineTo(px(hi), py(hi));
    }
  }
  ctx.stroke();
  function shadow(p: Vec, rx: number, ry: number, alpha: number) {
    ctx.save();
    ctx.translate(px(p), py(p));
    ctx.scale(rx * k, ry * k);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, "rgba(18,30,70," + alpha + ")");
    g.addColorStop(1, "rgba(18,30,70,0)");
    ctx.fillStyle = g;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }
  shadow([48, 10, 0], 88, 17, 0.12);
  shadow([D[0], D[1], 0], 22, 7, 0.1);
  shadow([6, 2, 0], 39, 15, 0.36);
  shadow(O, 29, 11, 0.6);
  ctx.translate(-ox, -oy);
  // Opaque triangles and depth are resolved at the same subpixel sample.
  const ss = Math.min(2.5, 980 / Math.max(w, h)),
    W = Math.ceil(w * ss),
    H = Math.ceil(h * ss);
  let buf = surfaces.get(ctx);
  if (!buf || buf.W !== W || buf.H !== H) {
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const g = canvas.getContext("2d");
    if (!g) {
      ctx.restore();
      return;
    }
    buf = { W, H, canvas, g, im: g.createImageData(W, H), depth: new Float32Array(W * H) };
    surfaces.set(ctx, buf);
  }
  const pixels = buf.im.data,
    z = buf.depth;
  z.fill(-1000);
  pixels.fill(0);
  const alloy = [212, 224, 241, 44],
    steel = [135, 153, 182, 78],
    carbon = [35, 45, 68, 24],
    black = [13, 18, 32, 14];
  const indigo = [63, 76, 187, 42],
    teal = [0, 202, 162, 35],
    light = [233, 239, 251, 38];
  const trim = (i: number) => (s.joint === i ? teal : indigo);
  const key = unit([-0.65, -0.36, 0.95]),
    half = unit(step(key, camera, 1));
  function shade(n: Vec, m: Vec) {
    const v = Math.max(0, dot(n, camera)),
      rim = (1 - v) ** 3;
    const bright = 0.67 + 0.27 * Math.max(0, dot(key, n)) + 0.13 * n[2] + 0.045 * v;
    const reflect = 2 * v * n[2] - camera[2],
      band = Math.max(0, 1 - Math.abs(reflect - 0.59) * 3.1);
    const spec = m[3] * (1.3 * Math.max(0, dot(n, half)) ** 26 + 0.64 * band * band + 0.3 * rim);
    return [m[0] * bright + spec, m[1] * bright + spec, m[2] * bright + spec + rim * 8];
  }
  function vertex(p: Vec, c: Vec) {
    return [(px(p) + ox) * ss - 0.5, (py(p) + oy) * ss - 0.5, dot(p, camera), c[0], c[1], c[2]];
  }
  function tri(a: Vec, b: Vec, c: Vec) {
    const x1 = b[0] - a[0],
      y1 = b[1] - a[1],
      x2 = c[0] - a[0],
      y2 = c[1] - a[1],
      det = x1 * y2 - y1 * x2;
    if (Math.abs(det) < 1e-7) return;
    const xlo = Math.max(0, Math.ceil(Math.min(a[0], b[0], c[0]))),
      xhi = Math.min(W - 1, Math.floor(Math.max(a[0], b[0], c[0])));
    const ylo = Math.max(0, Math.ceil(Math.min(a[1], b[1], c[1]))),
      yhi = Math.min(H - 1, Math.floor(Math.max(a[1], b[1], c[1])));
    const dx = y2 / det,
      dy = -y1 / det;
    for (let y = ylo; y <= yhi; y++) {
      let u = ((xlo - a[0]) * y2 - (y - a[1]) * x2) / det,
        v = ((y - a[1]) * x1 - (xlo - a[0]) * y1) / det;
      for (let x = xlo, i = y * W + xlo; x <= xhi; x++, i++, u += dx, v += dy) {
        if (u < -0.0001 || v < -0.0001 || u + v > 1.0001) continue;
        const t = 1 - u - v,
          d = t * a[2] + u * b[2] + v * c[2];
        if (d < z[i]) continue;
        z[i] = d;
        const j = 4 * i;
        pixels[j] = t * a[3] + u * b[3] + v * c[3];
        pixels[j + 1] = t * a[4] + u * b[4] + v * c[4];
        pixels[j + 2] = t * a[5] + u * b[5] + v * c[5];
        pixels[j + 3] = 255;
      }
    }
  }
  function lathe(p: Vec, a: Vec, rings: [[number, number], ...[number, number, Vec][]], N = 28) {
    const u = unit(cross(a, Math.abs(a[2]) > 0.95 ? Y : Z)),
      v = cross(a, u);
    const rays = Array.from({ length: N }, (_, i) => turn(u, v, (i * 2 * pi) / N));
    for (let j = 1; j < rings.length; j++) {
      const [l0, r0] = rings[j - 1],
        [l1, r1, m] = rings[j] as [number, number, Vec],
        h = l1 - l0,
        r = r1 - r0,
        inv = 1 / Math.hypot(h, r);
      const p0 = step(p, a, l0),
        p1 = step(p, a, l1);
      let prev0: Vec | undefined,
        prev1: Vec | undefined,
        facing = false;
      for (let t = 0; t <= N; t++) {
        const d = rays[t % N],
          n = mix(d, h * inv, a, -r * inv),
          face = dot(n, camera) > -0.0001;
        const color = shade(n, m),
          b0 = vertex(step(p0, d, r0), color),
          b1 = vertex(step(p1, d, r1), color);
        if (prev0 && prev1 && (face || facing)) {
          if (r0) tri(prev0, prev1, b0);
          if (r1) tri(b0, prev1, b1);
        }
        prev0 = b0;
        prev1 = b1;
        facing = face;
      }
    }
  }
  function box(p: Vec, a: Vec, b: Vec, c: Vec, x: number, y: number, zlen: number, mat: Vec) {
    const axes = [a, b, c],
      dims = [x / 2, y / 2, zlen / 2];
    for (let i = 0; i < 3; i++) {
      const sign = dot(axes[i], camera) > 0 ? 1 : -1,
        j = (i + 1) % 3,
        k = (i + 2) % 3;
      const mid = step(p, axes[i], dims[i] * sign),
        color = shade(
          axes[i].map((e) => e * sign),
          mat,
        );
      const q = (x: number, y: number) =>
        vertex(step(step(mid, axes[j], dims[j] * x), axes[k], dims[k] * y), color);
      const v0 = q(-1, -1),
        v1 = q(1, -1),
        v2 = q(1, 1),
        v3 = q(-1, 1);
      tri(v0, v1, v2);
      tri(v2, v3, v0);
    }
  }
  // Base flange, thrust bearing and rotating pedestal.
  lathe(
    O,
    Z,
    [
      [0, 0],
      [0, 24, black],
      [1, 25, carbon],
      [4, 25, carbon],
      [5.2, 24, steel],
      [5.2, 20, alloy],
      [6.5, 19, steel],
      [10, 19, steel],
      [11, 18, black],
      [13, 18, carbon],
      [13.5, 19, trim(0)],
      [18, 19, trim(0)],
      [19, 18, carbon],
      [20, 18, steel],
      [21, 17.7, light],
      [33, 15, alloy],
      [38, 13, steel],
      [38, 0, steel],
    ],
    40,
  );
  for (let i = 0; i < 8; i++) {
    const p = step([0, 0, 5.1], turn(X, Y, (i * pi) / 4), 21.8);
    lathe(
      p,
      Z,
      [
        [0, 1.45],
        [1, 1.45, black],
        [1.4, 1, steel],
        [1.4, 0, alloy],
      ],
      6,
    );
  }
  function bearing(p: Vec, a: Vec, r: number, d: number, id: number, marker: Vec) {
    const m = trim(id);
    lathe(p, a, [
      [-d, 0],
      [-d, r * 0.83, steel],
      [-d + 2, r, alloy],
      [d - 2, r, alloy],
      [d, r * 0.83, light],
      [d, 0, steel],
    ]);
    for (const side of [-1, 1]) {
      const n = a.map((x) => x * side),
        o = step(p, n, d - 0.4);
      lathe(o, n, [
        [0, r * 0.82],
        [1, r * 0.82, carbon],
        [1.25, r * 0.74, steel],
        [1.25, r * 0.68, black],
        [1.7, r * 0.64, m],
        [2.6, r * 0.64, m],
        [2.85, r * 0.55, m],
        [2.85, 0, m],
      ]);
      const t = cross(n, marker);
      box(step(step(o, n, 2.9), marker, r * 0.4), marker, t, n, r * 0.24, r * 0.095, 0.2, light);
      if (r >= 12)
        for (let i = 0; i < 4; i++) {
          const b = step(step(o, n, 1.24), turn(marker, t, pi / 4 + (i * pi) / 2), r * 0.74);
          lathe(
            b,
            n,
            [
              [0, 0.72],
              [0.32, 0.72, carbon],
              [0.32, 0, black],
            ],
            6,
          );
        }
    }
  }
  // The housings and sleeves intersect in 3D, never in drawing order.
  bearing(A, side, 16, 13, 1, arm);
  lathe(A, arm, [
    [8, 10],
    [15, 12, steel],
    [18, 12.4, alloy],
    [21, 11.8, light],
    [25, 10.6, alloy],
    [54, 9.4, alloy],
    [60, 10, alloy],
    [65, 10.8, light],
    [72, 10, steel],
  ]);
  const tangent = cross(arm, side);
  const spine = unit(step(arm, side, -0.042)),
    spineFace = cross(tangent, spine);
  const spineCenter = step(step(A, arm, 39.5), side, 9.83);
  box(spineCenter, spine, tangent, spineFace, 27, 4.2, 0.7, steel);
  box(step(spineCenter, side, 0.38), spine, tangent, spineFace, 24, 2.8, 0.32, carbon);
  box(step(step(spineCenter, side, 0.6), spine, 8), spine, tangent, spineFace, 5.5, 1.15, 0.3, teal);
  bearing(B, side, 13.8, 11.5, 2, fore);
  lathe(B, fore, [
    [7, 8.1],
    [13, 10.5, steel],
    [17, 10.5, alloy],
    [20, 9.7, light],
    [29, 9.7, alloy],
    [30, 9, steel],
    [31, 9, black],
    [32, 9.8, carbon],
    [36.5, 9.8, trim(3)],
    [37, 9.3, steel],
    [38, 9.3, black],
    [39, 9.5, steel],
    [40, 9.5, light],
    [57, 8.1, alloy],
    [62, 7.8, alloy],
    [68, 7.2, steel],
  ]);
  const keyway = step(step(B, fore, 48), wristAxis, 8.88);
  box(keyway, fore, wristAxis, bend, 6, 1.1, 3.8, carbon);
  bearing(C, wristAxis, 9, 8.2, 4, end);
  lathe(
    C,
    end,
    [
      [5, 6],
      [10, 7.1, alloy],
      [12, 7.1, steel],
      [13, 6.4, black],
      [15.8, 6.4, trim(5)],
      [16.5, 6, steel],
      [17, 6, black],
      [17.2, 7, steel],
      [19, 7, steel],
      [19, 0, carbon],
    ],
    24,
  );
  const normal = cross(end, jaw);
  box(step(C, end, 22), end, jaw, normal, 6.5, 17, 10, carbon);
  for (const sign of [-1, 1]) {
    const at = (z: number, x: number) => step(step(C, end, z), jaw, x * sign);
    box(at(26, 5.5), end, jaw, normal, 2.7, 6.8, 8.5, steel);
    box(at(31.6, 7.3), end, jaw, normal, 9.8, 3, 5.7, alloy);
    box(at(36.8, 6.4), end, jaw, normal, 2.5, 4.5, 5.8, carbon);
    box(at(22, 3.1), end, jaw, normal, 6.8, 1, 10.3, black);
  }
  // Contact shading across depth discontinuities.
  const gap = Math.max(1, Math.round(1.6 * k * ss)),
    dy = W * gap;
  for (let y = gap; y < H - gap; y++)
    for (let x = gap, i = y * W + x; x < W - gap; x++, i++) {
      if (z[i] === -1000) continue;
      const base = z[i] + 4;
      const ao =
        1 -
        0.095 *
          (Number(z[i - gap] > base) +
            Number(z[i + gap] > base) +
            Number(z[i - dy] > base) +
            Number(z[i + dy] > base));
      if (ao < 1) {
        pixels[i * 4] *= ao;
        pixels[i * 4 + 1] *= ao;
        pixels[i * 4 + 2] *= ao;
      }
    }
  buf.g.putImageData(buf.im, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(buf.canvas, 0, 0, W / ss, H / ss);
  ctx.restore();
}
