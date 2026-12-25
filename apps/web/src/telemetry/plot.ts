import type { Kit } from "./instruments";
import { sampleRates, tmCanValues, tmModel, tmAdvance, type PlanarPose, type TelemetryFrame } from "./model";

type Series = [name: string, unit: string, read: (sample: TelemetryFrame) => number];
type Trace = { data: number[][]; min: number; max: number };
type Paths = { width: number; height: number; key: string; lines: Path2D[]; area: Path2D };

// Curves do not change as the playhead moves. Keep just the active geometry
// per surface so swapping a signal or resizing doesn't accumulate old paths.
const paths = new WeakMap<CanvasRenderingContext2D, Paths>();
export function chartPaths(
  z: Kit,
  key: string,
  data: Trace["data"],
  x: (seconds: number) => number,
  y: (value: number) => number,
  bottom: number,
) {
  const prev = paths.get(z.p);
  if (prev && prev.key === key && prev.width === z.w && prev.height === z.h) return prev;
  const lines = data.map((row) => {
    const line = new Path2D();
    row.forEach((v, i) => line.lineTo(x((i * 30) / (row.length - 1)), y(v)));
    return line;
  });
  const area = new Path2D(lines[0]);
  area.lineTo(x(30), bottom);
  area.lineTo(x(0), bottom);
  area.closePath();
  const out = { width: z.w, height: z.h, key, lines, area };
  paths.set(z.p, out);
  return out;
}
function selectSeries(z: Kit, i: number): Series[] {
  const { joint: key, frame, signal } = z.state;
  if (i === 0) return [["J" + (key + 1) + " " + z.lab.angle, "°", (s) => s.joints[key]]];
  if (i === 2)
    return [
      [z.lab.forward, "m/s", (s) => s.vx],
      [z.lab.side, "m/s", (s) => s.vy],
    ];
  if (i === 3) return [[z.lab.sign, "kW", (s) => s.power]];
  const [name, unit, mul, base] = z.defs[frame][3][signal];
  return [[name, unit, (s) => tmCanValues(s, frame)[signal] * mul + base]];
}

/** Fixed-length demo recordings never mutate. Cache only the scalar traces,
 * not all 96 cells for every timestamp. Keys come from the fixed panel controls. */
const traces = new Map<string, Trace>();
function values(z: Kit, i: number, ss: Series[], key: string) {
  const { frame } = z.state;
  const prev = traces.get(key);
  if (prev) return prev;
  const rate =
    i === 4
      ? z.defs[frame][2]
      : i === 0
        ? sampleRates["/joint_states"]
        : i === 3
          ? sampleRates["/battery_state"]
          : sampleRates["/robot/odom"];
  const data = ss.map(() => new Array<number>(rate * 30 + 1));
  for (let n = 0; n < data[0].length; n++) {
    const v = tmModel(n / rate);
    ss.forEach(([, , read], index) => (data[index][n] = read(v)));
  }
  const all = data.flat();
  const trace = { data, min: Math.min(...all), max: Math.max(...all) };
  traces.set(key, trace);
  return trace;
}

function curve(z: Kit, s: TelemetryFrame, i: number) {
  const { p, w, h, line, tx, circle, mut, blue, mint, rule, grad, bg } = z;
  const { joint, frame, signal } = z.state;
  const key = i === 0 ? "joint" + joint : i === 4 ? "can" + frame + "." + signal : String(i);
  const ss = selectSeries(z, i),
    { data, min, max } = values(z, i, ss, key);
  const span = Math.max(0.03, max - min);
  const step = Math.pow(10, Math.floor(Math.log10(span))) / 2;
  const l = Math.floor((min - 0.04 * span) / step) * step,
    r = Math.ceil((max + 0.04 * span) / step) * step;
  const left = w < 300 ? 39 : 46,
    x = (t: number) => left + (t / 30) * (w - left - 13),
    y = (v: number) => h - 21 - ((v - l) / (r - l)) * (h - 59);
  const fmtv = (v: number) => String(+v.toFixed(span < 2 ? 2 : span < 10 ? 1 : 0));
  for (let j = 0; j <= 3; j++) {
    const v = l + ((r - l) * j) / 3;
    line(left, y(v), w - 13, y(v), rule, 0.8);
    tx(left - 5, y(v), fmtv(v), 10.5, mut, 500, "right", true);
  }
  if (i === 3 && l < 0 && r > 0) line(left, y(0), w - 13, y(0), mut, 0.75);
  p.save();
  p.setLineDash([2, 4]);
  for (let j = 0; j <= 30; j += w < 385 ? 10 : 5) {
    line(x(j), 35, x(j), h - 20, rule, 0.8);
    tx(x(j), h - 9, j + "s", 10.5, mut, 500, "center", true);
  }
  p.restore();
  const { lines, area } = chartPaths(z, key, data, x, y, h - 21);
  ss.forEach(([name, u, fn], q) => {
    const v = fn(s),
      c = q ? mint : blue,
      xx = 13 + (q * w) / 2;
    const small = w < 340;
    circle(xx + 2, 16, 3, c);
    tx(
      xx + 10,
      16,
      (i === 3 && small ? z.lab.power : name) +
        (ss.length === 2 ? " " + v.toFixed(2) + (small ? "" : " " + u) : ""),
      11.7,
      mut,
      550,
      "left",
    );
    if (ss.length === 1) tx(w - 14, 16, v.toFixed(2) + " " + u, 12.5, c, 650, "right", true);
    p.strokeStyle = c;
    p.lineWidth = 1.9;
    p.stroke(lines[q]);
    if (!q) {
      p.fillStyle = grad(0, 31, 0, h, c + "1e", c + "03");
      p.fill(area);
    }
    line(x(s.t), 32, x(s.t), h - 20, mut, 0.8);
    circle(x(s.t), y(v), 3.8, c, bg, 1.2);
  });
}

const odometryRate = sampleRates["/robot/odom"];
function integratePath() {
  const trace: PlanarPose[] = [{ x: 0, y: 0, a: 0 }];
  for (let n = 1; n <= 30 * odometryRate; n++) {
    trace.push(tmAdvance(trace[n - 1], tmModel(n / odometryRate)));
  }
  return {
    trace,
    maxX: Math.max(...trace.map((t) => t.x)),
    minY: Math.min(...trace.map((t) => t.y)),
    maxY: Math.max(...trace.map((t) => t.y)),
  };
}
let trajectory: ReturnType<typeof integratePath> | undefined;
function path(z: Kit, s: TelemetryFrame) {
  const { w, h, p, line, tx, blue, mint, mut, lite, ink, circle, bg } = z;
  const { trace, maxX, minY, maxY } = (trajectory ??= integratePath());
  const q = Math.round(s.t * odometryRate),
    cur = trace[q];
  const size = Math.min((w - 49) / maxX, (h - 61) / (maxY - minY)),
    px = (a: PlanarPose) => (w - maxX * size) / 2 + a.x * size,
    py = (a: PlanarPose) => (h - 29) * 0.5 - (a.y - 0.5 * (maxY + minY)) * size;
  for (let u = (w / 2) % 24; u < w; u += 24) line(u, 0, u, h - 30, lite, 1);
  for (let u = 0; u < h - 30; u += 24) line(0, u, w, u, lite, 1);
  p.save();
  p.setLineDash([4, 4]);
  p.beginPath();
  trace.forEach((a) => p.lineTo(px(a), py(a)));
  p.strokeStyle = mut;
  p.lineWidth = 1.3;
  p.stroke();
  p.restore();
  p.beginPath();
  for (let i = 0; i <= q; i++) p.lineTo(px(trace[i]), py(trace[i]));
  p.strokeStyle = blue;
  p.lineWidth = 2.7;
  p.stroke();
  circle(px(trace[0]), py(trace[0]), 4, bg, blue, 1.6);
  circle(px(trace[trace.length - 1]), py(trace[trace.length - 1]), 4, bg, mint, 1.6);
  p.save();
  p.translate(px(cur), py(cur));
  p.rotate(-cur.a);
  circle(0, 0, 16, mint + "18");
  z.poly(
    [
      [11, 0],
      [-8, -7],
      [-4, 0],
      [-8, 7],
    ],
    mint,
    bg,
    1.4,
  );
  p.restore();
  line(10, h - 29, w - 10, h - 29);
  tx(
    w / 2,
    h - 14,
    "X  " + cur.x.toFixed(2) + " m     Y  " + cur.y.toFixed(2) + " m",
    12,
    ink,
    550,
    "center",
    true,
  );
}

export function plot(z: Kit, s: TelemetryFrame, kind: number) {
  if (kind === 15) path(z, s);
  else curve(z, s, kind - 14);
}
