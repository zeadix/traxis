import {
  tmD,
  tmPi,
  tmBound,
  tmTrackFns,
  tmCanValues,
  tmDefs,
  tmDefsEn,
  tmHex,
  tmUnit,
  tmWheelSpeeds,
  tmPressures,
  tmRpm,
  tmAngles,
  tmModel,
  sampleTime,
  sampleRates,
  type TelemetryFrame,
} from "./model";
import { getLang, localText } from "../i18n";
import { themeColor, getTheme, hexToRgb01, adaptColor } from "../theme";
import { tmDrawArm } from "./illustrations";
import { initialSelection, type Selection } from "./Selection";
import type { Appearance, AppearanceKey } from "./appearance";
import { drawDigital, drawHandlebar, drawSquare } from "./cockpitArt";
import { drawPedals } from "./pedals";
import { drawVehicle } from "./vehicleArt";
import { labels } from "./labels";
import { plot, chartPaths } from "./plot";

export type Kit = ReturnType<typeof tmKit>;
type Paint = string | CanvasGradient;

let contrast: { key: string; text: Map<string, string> } | undefined;
function palette() {
  const ink = themeColor("--xv-text"),
    mut = themeColor("--xv-canvas-label"),
    rule = themeColor("--xv-canvas-grid"),
    lite = themeColor("--xv-bg"),
    bg = themeColor("--xv-canvas-bg");
  const blue = themeColor("--xv-series-1"),
    mint = themeColor("--xv-series-3"),
    aqua = themeColor("--xv-series-6"),
    red = themeColor("--xv-series-4"),
    amber = themeColor("--xv-series-2");
  const key = bg + blue + mint + aqua + red + amber;
  if (contrast?.key === key) return { ink, mut, rule, lite, bg, blue, mint, aqua, red, amber, text: contrast.text };
  const text = new Map<string, string>();
  for (const hex of [blue, mint, aqua, red, amber]) {
    const { r, g, b } = hexToRgb01(hex);
    text.set(
      hex,
      "rgb(" +
        adaptColor(r, g, b, 4.5)
          .map((v) => Math.round(v * 255))
          .join(",") +
        ")",
    );
  }
  contrast = { key, text };
  return { ink, mut, rule, lite, bg, blue, mint, aqua, red, amber, text };
}

function tmKit(p: CanvasRenderingContext2D, w: number, h: number, state: Selection, time: number) {
  const dark = getTheme() === "dark",
    en = getLang() === "en",
    defs = en ? tmDefsEn : tmDefs;
  const { ink, mut, rule, lite, bg, blue, mint, aqua, red, amber, text } = palette();
  const speech: string[] = [];
  const lab = labels();
  const tx = (
    x: number,
    y: number,
    v: string | number,
    size = 12,
    c = ink,
    b = 500,
    a: CanvasTextAlign = "center",
    n = false,
  ) => {
    speech.push(String(v));
    p.fillStyle = text.get(c) ?? c;
    p.textAlign = a;
    p.textBaseline = "middle";
    p.font =
      b +
      " " +
      size +
      "px " +
      (n ? 'ui-monospace,Consolas,"Liberation Mono",monospace' : 'system-ui,"Microsoft YaHei",sans-serif');
    p.fillText(String(v), x, y);
  };
  const box = (
    x: number,
    y: number,
    b: number,
    h: number,
    r = 0,
    c: Paint | null = lite,
    stroke: Paint | null = null,
    sw = 1,
  ) => {
    p.beginPath();
    p.roundRect(x, y, Math.max(0, b), Math.max(0, h), Math.max(0, r));
    if (c) {
      p.fillStyle = c;
      p.fill();
    }
    if (stroke) {
      p.strokeStyle = stroke;
      p.lineWidth = sw;
      p.stroke();
    }
  };
  const line = (x: number, y: number, x1: number, y1: number, c: Paint = rule, m = 1) => {
    p.strokeStyle = c;
    p.lineWidth = m;
    p.beginPath();
    p.moveTo(x, y);
    p.lineTo(x1, y1);
    p.stroke();
  };
  const circle = (x: number, y: number, r: number, c: Paint | null, stroke: Paint | null = null, sw = 1) => {
    p.beginPath();
    p.arc(x, y, Math.max(0.1, r), 0, tmPi * 2);
    if (c) {
      p.fillStyle = c;
      p.fill();
    }
    if (stroke) {
      p.strokeStyle = stroke;
      p.lineWidth = sw;
      p.stroke();
    }
  };
  const arc = (x: number, y: number, r: number, a: number, b: number, c: Paint, m = 2) => {
    p.beginPath();
    p.arc(x, y, r, a * tmD, b * tmD);
    p.strokeStyle = c;
    p.lineWidth = m;
    p.stroke();
  };
  const poly = (coords: number[][], c: Paint, stroke: Paint | null = null, sw = 1) => {
    p.beginPath();
    coords.forEach(([x, y]) => p.lineTo(x, y));
    p.closePath();
    if (c) {
      p.fillStyle = c;
      p.fill();
    }
    if (stroke) {
      p.strokeStyle = stroke;
      p.lineWidth = sw;
      p.stroke();
    }
  };
  const grad = (x: number, y: number, x1: number, y1: number, ...colors: string[]) => {
    const g = p.createLinearGradient(x, y, x1, y1);
    colors.forEach((c, j) => g.addColorStop(j / (colors.length - 1), c));
    return g;
  };

  const arrow = (x: number, y: number, x1: number, y1: number, c: string, m = 2) => {
    const a = Math.atan2(y1 - y, x1 - x);
    line(x, y, x1, y1, c, m);
    poly(
      [
        [x1, y1],
        [x1 - 8 * Math.cos(a + 0.47), y1 - 8 * Math.sin(a + 0.47)],
        [x1 - 8 * Math.cos(a - 0.47), y1 - 8 * Math.sin(a - 0.47)],
      ],
      c,
    );
  };
  return {
    p,
    w,
    h,
    dark,
    ink,
    mut,
    rule,
    lite,
    bg,
    blue,
    mint,
    aqua,
    red,
    amber,
    tx,
    box,
    line,
    circle,
    arc,
    poly,
    grad,
    arrow,
    lab,
    state,
    speech,
    en,
    defs,
    time,
  };
}
function tmDial(
  z: Kit,
  x: number,
  y: number,
  r: number,
  v: number,
  max: number,
  unit: string,
  c: string,
  mini = false,
) {
  const { p, ink, mut, rule, arc, line, tx, grad, circle, bg } = z,
    deg = (v / max) * 250;
  p.save();
  p.lineCap = "round";
  const pt = (r: number, a: number): [number, number] => [x + r * Math.cos(a * tmD), y + r * Math.sin(a * tmD)];
  const lw = mini ? 4 : r * 0.076;
  arc(x, y, r, 145, 395, rule, lw);
  if (deg > 0) arc(x, y, r, 145, 145 + deg, mini ? c : grad(x - r, y + r * 0.5, x + r, y - r * 0.6, z.aqua, c), lw);
  p.lineCap = "butt";
  for (let i = 0; i <= (mini ? 10 : 50); i++) {
    const a = 145 + (mini ? 25 : 5) * i,
      big = i % 10 === 0;
    line(
      ...pt(r - lw * 0.92, a),
      ...pt(r - lw * (big ? 2.13 : 1.53), a),
      a <= 145 + deg ? c : big ? mut : rule,
      big ? 1.25 : 0.85,
    );
    if (!mini && big && r > 68)
      tx(...pt(r * 0.767, a), String((max * i) / 50), r < 80 ? 9.5 : 10, mut, 500, "center", true);
  }
  if (!mini) circle(...pt(r, 145 + deg), 4, bg, c, 2);
  const num = mini ? tmBound(r * 0.463, 13, 25) : tmBound(r * 0.445, 22, 54);
  tx(x, y - (mini ? 2 : 1), v.toFixed(mini && v >= 100 ? 0 : 1), num, ink, 650);
  tx(x, y + num * 0.67, unit, mini ? 10.5 : 12, mut, 500);
  p.restore();
}
function tmWheel(z: Kit, x: number, y: number, r: number, angle: number) {
  const { p, circle, grad, arc, box, line, poly } = z;
  p.save();
  p.translate(x, y);
  p.scale(r / 100, r / 100);
  p.rotate(-angle * tmD);
  p.lineCap = "round";
  p.lineJoin = "round";
  p.save();
  p.shadowColor = "rgba(15,25,55,.25)";
  p.shadowBlur = 10;
  p.shadowOffsetY = 3;
  circle(0, 0, 90, null, "#17233d", 19);
  p.restore();
  circle(0, 0, 90, null, grad(0, -88, 0, 96, "#60728e", "#32415d", "#1c2942", "#3c4c69"), 15);
  circle(0, 0, 83, null, "#18243e", 1.8);
  arc(0, 0, 97, 201, 338, "#8899b4", 1.5);
  for (let s of [-1, 1]) {
    p.save();
    p.scale(s, 1);
    let spoke = new Path2D("M18 -11 Q37 -18 78 -17 Q87 -18 92 -30 L86 28 Q80 14 67 19 L26 32 Z");
    p.fillStyle = grad(0, -17, 0, 30, "#495c7a", "#243149", "#1c2941");
    p.fill(spoke);
    poly(
      [
        [29, 21],
        [72, 12],
        [79, 14],
        [66, 18],
        [26, 31],
      ],
      grad(35, 16, 70, 24, "#8395b1", "#d8e2ed", "#798ca6"),
    );
    box(43, -10, 27, 18, 5, "#15223b", "#657490", 1);
    for (let i = 0; i < 3; i++) line(48 + i * 5, -5, 48 + i * 5, 2, "#b7c8e8", 1.1);
    box(62, -6, 4, 9, 1.5, "#8897ab");
    arc(0, 0, 89, -27, 27, "#1c2940", 15);
    for (let j = -23; j < 24; j += 3) {
      let a = j * tmD;
      line(Math.cos(a) * 86, Math.sin(a) * 86, Math.cos(a) * 92, Math.sin(a) * 92, "#394962", 1);
    }
    poly(
      [
        [7, 26],
        [31, 20],
        [17, 84],
        [9, 87],
      ],
      "#17263f",
    );
    poly(
      [
        [16, 32],
        [27, 27],
        [13, 84],
        [9, 83],
      ],
      grad(0, 38, 32, 64, "#9eb0c8", "#f1f6fb", "#8190ab"),
    );
    p.restore();
  }
  circle(0, 0, 38, grad(0, -40, 3, 40, "#93a8c5", "#354460", "#647592"), "#17253d", 1.6);
  circle(0, 0, 34, grad(2, -34, 3, 34, "#405372", "#22324f", "#1c2940"));
  circle(0, 0, 29, null, "#52637e", 0.8);
  poly(
    [
      [-17, -8],
      [-10, -8],
      [-4, -6],
      [8, 4],
      [17, 4],
      [17, 9],
      [10, 9],
      [4, 7],
      [-8, -3],
      [-17, -3],
    ],
    "#b4bafe",
  );
  poly(
    [
      [-17, 9],
      [-10, 9],
      [-4, 7],
      [8, -3],
      [17, -3],
      [17, -8],
      [10, -8],
      [4, -6],
      [-8, 4],
      [-17, 4],
    ],
    "#57dac2",
  );
  box(-3.8, -100, 7.6, 19, 1.6, "#43dec1");
  p.restore();
}
function speedometer(z: Kit, x: number, y: number, r: number, speed: number, style: Appearance["speedometer"]) {
  if (style === "digital") drawDigital(z, x, y, r, speed);
  else tmDial(z, x, y, r, speed, 100, "km/h", z.blue);
}

const steering = { round: tmWheel, square: drawSquare, handlebar: drawHandlebar };

// Reuse the actual renderers for static swatches. They never subscribe to playback.
export function preview(p: CanvasRenderingContext2D, value: Appearance[AppearanceKey]) {
  const z = tmKit(p, 192, 160, initialSelection(), 0);
  p.clearRect(0, 0, z.w, z.h);
  if (value === "dial" || value === "digital") speedometer(z, 96, value === "dial" ? 95 : 80, 84, 42, value);
  else if (value === "round" || value === "square" || value === "handlebar") steering[value](z, 96, 80, 72, 0);
  else drawVehicle(p, z.w, z.h, tmModel(0), z.dark, value);
}

type Cockpit = Pick<TelemetryFrame,"speed"|"tire"|"steer"|"gas"|"brake"|"turn"|"gear"|"bike">;

function steeringView(z: Kit, s: Cockpit, style: Appearance["steeringControl"]) {
  const {w,h,tx,ink,mut,rule,blue,line,lab} = z;
  const angle = style === "handlebar" ? s.tire : s.steer;
  const known = Number.isFinite(angle);
  const wide = w >= 148 && w >= h * 1.12;
  const dialWidth = wide ? Math.min(w * .59, w - (w < 222 ? 86 : 110)) : w;
  const dialHeight = wide ? h : h - 51;
  const r = Math.max(0, Math.min(dialWidth, dialHeight) * .405);
  const x = dialWidth / 2, y = dialHeight / 2;
  if (r > 0) {
    // Fixed reference ticks make small corrections visible. The numeric
    // reading keeps full turns, which matter when reversing into a bay.
    for (let tick = -6; tick <= 6; tick++) {
      const rad = tick * 15 * tmD;
      const dx = Math.sin(rad), dy = -Math.cos(rad);
      const inner = r * (tick % 3 ? 1.12 : 1.065);
      line(x + dx*inner, y + dy*inner, x + dx*r*1.18, y + dy*r*1.18,
        tick === 0 ? blue : tick % 3 ? rule : mut, tick === 0 ? 2.5 : 1.3);
    }
    if (known) steering[style](z, x, y, r, angle);
    else tx(x,y,"—",18,mut);
  }
  const cx = wide ? (dialWidth+w)/2 : w/2;
  const cy = wide ? h/2 : h-36;
  const size = wide ? Math.min(29, (w-dialWidth)/5.8, h*.21) : 18;
  const direction = !known ? "—" : Math.abs(angle)<.05 ? lab.centered : angle>0 ? lab.left : lab.right;
  const reading = known ? Math.abs(angle).toFixed(1)+"°" : "—";
  if (wide) {
    tx(cx,cy-size*1.35,direction,13,mut,600);
    tx(cx,cy-size*.27,reading,size,ink,650);
    line(dialWidth+10,cy+size*.56,w-10,cy+size*.56,rule);
  } else tx(cx,cy,known ? direction+"  "+reading : reading,size,ink,650);
  const speed = Number.isFinite(s.speed) ? s.speed.toFixed(1)+" km/h" : "—";
  tx(cx,wide?cy+size*1.33:h-13,(s.gear||"—")+"  ·  "+speed,wide?tmBound(size*.65,10,15):12,blue,600);
}

function tmCockpit(z: Kit, s: Cockpit, appearance: Appearance) {
  if (appearance.steeringFocus || z.h<162 || z.w<180) return steeringView(z, s, appearance.steeringControl);
  const { w, h, p, rule, ink, mut, blue, mint, line, box, tx, poly } = z;
  const small = w < 360,
    compact = w < 310,
    mid = w / 2,
    foot = tmBound(h * 0.26, 61, 96),
    hh = h - foot;
  const r = Math.min(w * 0.205, hh * 0.443, Math.min(w, h) * 0.47);
  const ym = hh * 0.505,
    ya = hh - 11;
  if (Number.isFinite(s.speed)) speedometer(z, w * 0.246, appearance.speedometer === "dial" ? ym : hh * 0.445, r, s.speed, appearance.speedometer);
  else tx(w*.246,ym,z.lab.speed+"  —",13,mut);
  const gearw = tmBound(r * 0.33, 16, 29);
  if (s.bike) tx(w*.246, ya, z.lab.lean+"  "+(s.bike.lean/tmD).toFixed(1)+"°", small?11.5:13, ink, 600);
  else ["P", "R", "N", "D"].forEach((ch, i) => {
    const x = w * 0.246 + (i - 1.5) * gearw,
      active = s.gear === ch;
    if (active) box(x - gearw * 0.405, ya - 10, gearw * 0.81, 20, 4, blue);
    tx(x, ya + 1, ch, tmBound(gearw * 0.56, 11, 14), active ? z.bg : mut, active ? 700 : 500, "center", true);
  });
  const x = w * 0.75;
  const rw = Math.min(r * 0.87, hh * 0.375),
    yw = hh * 0.445;
  const handlebar = appearance.steeringControl === "handlebar";
  const angle = handlebar ? s.tire : s.steer;
  if(Number.isFinite(angle)) steering[appearance.steeringControl](z, x, yw, rw, angle);
  for (let d of [-1, 1]) {
    const on = s.turn === (d < 0 ? "L" : "R");
    p.save();
    p.translate(x + d * (rw + Math.max(10, (w * 0.25 - rw) / 2)), yw);
    p.scale(d, 1);
    const size = Math.min(1, (w * 0.25 - rw - 4) / 22);
    p.scale(size, size);
    poly(
      [
        [-10, -3],
        [0, -3],
        [0, -8],
        [10, 0],
        [0, 8],
        [0, 3],
        [-10, 3],
      ],
      on ? mint : rule,
    );
    p.restore();
  }
  tx(
    x,
    ya,
    (compact && !handlebar ? "" : (handlebar ? z.lab.front : z.lab.wheel) + "  ") +
      (!Number.isFinite(angle) ? "—" : Math.abs(angle) < 0.1
        ? z.lab.centered
        : (angle > 0 ? z.lab.left + " " : z.lab.right + " ") + Math.abs(angle).toFixed(1) + "°"),
    small ? 11.5 : 13,
    ink,
    600,
  );
  line(mid, 16, mid, hh - 10, rule, 0.85);
  line(13, hh + 6, w - 13, hh + 6, rule, 0.8);
  drawPedals(z, hh + 6, s.gas, s.brake, !!s.bike);
}
function tmVehicle(z: Kit, s: Pick<TelemetryFrame,"brake"|"turn"|"tire"|"bike"> & {door?: boolean}, { vehicleModel }: Appearance, values:unknown[]) {
  const { p, w, h, mut, ink, mint, tx, line, dark, amber } = z;
  const bike = vehicleModel === "motorcycle";
  const twoWheels = !!s.bike;
  const compact = h < 162;
  const labelGap = compact ? 16 : 19;
  const gap = w < 295 ? 59 : 84,
    cx = w / 2,
    ht = h - (compact ? 26 : 34),
    wid = Math.min(w - gap * 2, ht * 0.68);
  p.save();
  p.translate(cx - wid / 2, 0);
  const axles = drawVehicle(p, wid, ht, {...s,door:s.door===true}, dark, vehicleModel);
  p.restore();
  const m = z.state.tires;
  for (let i = 0; i < (twoWheels ? 2 : 4); i++) {
    const d = i % 2 ? 1 : -1;
    const anchor = twoWheels ? ht * (i===0?.24:.76) :
      i < 2 ? axles?.front ?? ht * 0.24 : axles?.rear ?? ht * 0.76;
    const yy = tmBound(anchor, labelGap + 7, ht - labelGap - 7);
    const value = values[i];
    const unit = m ? "kPa" : "km/h";
    const end = Math.min(wid * 0.5, w * 0.342 - 33);
    if (!twoWheels && axles && end > axles.x + 10) {
      const start = cx + d * (axles.x + 3);
      line(start, anchor, cx + d * end, yy, mut, 0.8);
      z.circle(start, anchor, 2.1, mint);
    }
    const col = cx + d * w * 0.342;
    tx(col, yy - labelGap, twoWheels ? [z.lab.front,z.lab.rear][i] : [z.lab.lf, z.lab.rf, z.lab.lr, z.lab.rr][i], 11.5, mut);
    tx(col, yy + 1, typeof value==="number"&&Number.isFinite(value)?value.toFixed(m ? 0 : 1):"—", compact || w < 300 ? 17 : 21, ink, 630, "center", true);
    tx(col, yy + labelGap + 1, unit, 11, mut);
  }
  const labelY = h - (compact ? 10 : 13);
  line(10, ht + 4, w - 10, ht + 4);
  tx(w * 0.25, labelY, s.bike ? z.lab.lean+" "+(s.bike.lean/tmD).toFixed(1)+"°" : bike ? z.lab.wheelChannels : s.door==null?"—":s.door ? z.lab.open : z.lab.closed, 11.5, !twoWheels && !bike && s.door ? amber : mut, 550);
  line(cx, labelY - 8, cx, labelY + 7);
  tx(w * 0.746, labelY, z.lab.front + " " + (Number.isFinite(s.tire)?(s.tire >= 0 ? "+" : "") + s.tire.toFixed(1) + "°":"—"), 11.5, ink, 550);
}
export function paintRoad(p:CanvasRenderingContext2D,w:number,h:number,s:Cockpit & {door?:boolean},appearance:Appearance,tires:boolean,values?:unknown[]) {
  const z=tmKit(p,w,h,{...initialSelection(),tires:Number(tires)},0);
  p.clearRect(0,0,w,h);
  if(values)tmVehicle(z,s,appearance,values);
  else tmCockpit(z,s,appearance);
  return z.speech.join(" ");
}
const controls: number[][][] = [];
function tmTrack(z: Kit, s: TelemetryFrame) {
  const { p, w, h, tx, ink, mut, rule, bg, line, circle, blue, mint, grad } = z;
  const j = z.state.track,
    [plan, measured, lo, hi] = tmTrackFns[j],
    u = tmUnit[j],
    delta = measured(s.t) - plan(s.t);
  const top = 34,
    b = h - 20,
    l = 31,
    r = w - 13;
  const x = (t: number) => l + ((r - l) * t) / 30,
    y = (v: number) => b - ((v - lo) * (b - top)) / (hi - lo);
  const compact = w < 382;
  let gap = w < 314 ? w / 2 : tmBound(w / 3, 106, 150);
  (
    [
      [measured, z.lab.actual, blue],
      [plan, z.lab.target, mint],
    ] as const
  ).forEach(([f, n, c], k) => {
    const left = 12 + k * gap;
    p.save();
    if (k) p.setLineDash([4, 2]);
    line(left, 14, left + (compact ? 11 : 17), 14, c, 2);
    p.restore();
    tx(
      left + (compact ? 16 : 23),
      14,
      n + " " + f(s.t).toFixed(1) + (compact ? "" : u === "km/h" ? " " + u : u),
      compact ? 11 : 12,
      ink,
      550,
      "left",
    );
  });
  if (w >= 338)
    tx(
      w - 12,
      14,
      z.lab.delta + " " + (delta > 0 ? "+" : "") + delta.toFixed(2) + (u === "km/h" ? " " + u : u),
      11.5,
      mut,
      500,
      "right",
    );
  const ticks = j === 2 ? 4 : 3;
  for (let i = 0; i <= ticks; i++) {
    const v = lo + ((hi - lo) * i) / ticks;
    line(l, y(v), r, y(v), rule, 0.8);
    tx(l - 5, y(v), String(v), 10, mut, 450, "right", true);
  }
  p.save();
  p.setLineDash([2, 3]);
  for (let i = 0; i <= 30; i += w < 344 ? 10 : 5) {
    line(x(i), top, x(i), b, rule);
    tx(x(i), b + 12, i + "s", 10, mut, 400, "center", true);
  }
  p.restore();
  const hz = sampleRates["/vehicle/control"];
  const data = (controls[j] ??= [measured, plan].map((f) =>
    Array.from({ length: hz * 30 + 1 }, (_, i) => f(i / hz)),
  ));
  const { lines, area } = chartPaths(z, "control" + j, data, x, y, b);
  lines.forEach((path, i) => {
    p.save();
    if (i) p.setLineDash([5, 4]);
    p.lineWidth = i ? 1.65 : 2;
    p.strokeStyle = i ? mint : blue;
    p.stroke(path);
    if (!i) {
      p.fillStyle = grad(0, top, 0, b, blue + "24", blue + "01");
      p.fill(area);
    }
    p.restore();
  });
  line(x(s.t), top - 6, x(s.t), b, mut, 1);
  [plan, measured].forEach((f, i) => circle(x(s.t), y(f(s.t)), 3.7, i ? blue : mint, bg, 1.2));
}
function tmAssist(z: Kit, s: TelemetryFrame) {
  const { w, h, tx, line, box, blue, mint, aqua, red, mut, ink, lite } = z;
  const left = z.en ? 112 : w < 280 ? 85 : 104,
    end = w - 13;
  const x = (t: number) => left + ((end - left) * t) / 30;
  const rh = (h - 33) / 4;
  const start = 12;
  (
    [
      [z.lab.driveMode, blue],
      ["ACC", mint],
      ["LKA", aqua],
      ["AEB", red],
    ] as const
  ).forEach(([name, c], j) => {
    const cy = start + rh * (j + 0.5),
      a = s.mode[j];
    const v = a !== z.lab.standby && a !== z.lab.manual;
    tx(11, cy, w < 280 && j === 0 ? z.lab.mode : name, 11.5, ink, 600, "left");
    tx(left - 9, cy, a, 11.5, v ? c : mut, 580, "right");
    const ht = tmBound(rh * 0.52, 11, 19);
    box(left, cy - ht / 2, end - left, ht, 3, lite);
    const spans = [
      [
        [0, 17.4],
        [25.8, 30],
      ],
      [
        [1.2, 17.4],
        [25.8, 27.5],
      ],
      [
        [2.6, 17.4],
        [25.8, 30],
      ],
      [[18.15, 20.25]],
    ][j];
    for (let [f, t] of spans) {
      box(x(f), cy - ht / 2, x(t) - x(f), ht, 3, c + "36");
      box(x(f), cy - ht / 2, x(t) - x(f), 2, 1, c);
      if (x(t) - x(f) > 50 && ht >= 15)
        tx((x(f) + x(t)) / 2, cy + 1, [z.lab.assist, z.lab.follow, z.lab.hold, z.lab.brake][j], 10.5, ink);
    }
    if (j === 0 && x(25.8) - x(17.4) > (z.en ? 55 : 33)) tx(x(21.6), cy, z.lab.manual, 10.5, mut);
  });
  for (let i = 0; i <= 30; i += 10) {
    tx(x(i), h - 12, i + "s", 10, mut, 500, "center", true);
  }
  line(x(s.t), 5, x(s.t), h - 22, ink, 1.15);
  z.poly(
    [
      [x(s.t) - 3.4, 5],
      [x(s.t) + 3.4, 5],
      [x(s.t), 10],
    ],
    ink,
  );
}
function tmBattery(z: Kit, s: TelemetryFrame) {
  const { w, h, tx, box, grad, ink, mut, mint, blue, rule, lite, line } = z;
  const pad = tmBound(w * 0.07, 13, 34),
    bw = w - 2 * pad - 5,
    bh = tmBound(h * 0.23, 25, 69),
    y = h * 0.305;
  const c = s.amps < 0 ? mint : blue;
  tx(pad, h * 0.16, s.soc.toFixed(1) + "%", tmBound(h * 0.145, 22, 41), ink, 660, "left");
  tx(w - pad, h * 0.16, s.amps > 0 ? z.lab.recovery : z.lab.discharging, 12.5, c, 600, "right");
  box(pad + bw + 1, y + bh * 0.29, 5, bh * 0.42, 2, mut);
  box(pad, y, bw, bh, 6, lite, mut, 1.5);
  const gap = 2,
    seg = (bw - 9 + gap) / 24;
  for (let i = 0; i < 24; i++) {
    const a = pad + 4.5 + i * seg,
      sw = seg - gap;
    box(a, y + 4.5, sw, bh - 9, 2, rule);
    const part = tmBound((s.soc * 24) / 100 - i);
    if (part > 0) box(a, y + 4.5, sw * part, bh - 9, 2, grad(0, y, 0, y + bh, c + "af", c));
  }
  line(pad, h * 0.636, w - pad, h * 0.636);
  const values: [string, number, string][] = [
    [z.lab.totalVoltage, s.voltage, "V"],
    [z.lab.current, s.amps, "A"],
    [z.lab.temperature, s.temp, "°C"],
  ];
  values.forEach(([n, v, u], j) => {
    const x = (w * (j + 0.5)) / 3;
    tx(x, h * 0.74, n + " · " + u, 11.5, mut);
    tx(x, h * 0.88, v.toFixed(1), tmBound(w * 0.048, 14, 23), ink, 600, "center", true);
    if (j) line((j * w) / 3, h * 0.72, (j * w) / 3, h * 0.92);
  });
}
function tmMatrix(w: number, h: number) {
  const cols = w < 348 ? 8 : 12,
    rows = 96 / cols;
  return { cols, rows, bw: (w - 20) / cols, bh: (h - 40) / rows };
}
function tmCells(z: Kit, s: TelemetryFrame) {
  const { p, w, h, tx, box, ink, mint, blue, mut, amber } = z,
    mode = z.state.cells;
  const arr = mode ? s.temps : s.volts,
    lo = Math.min(...arr),
    hi = Math.max(...arr),
    span = hi - lo;
  const { cols, bw, bh } = tmMatrix(w, h),
    cur = z.state.cell;
  const shade = (v: number) => {
    const a = (v - lo) / span;
    return mode ? (a > 0.85 ? amber : a > 0.52 ? "#c98b39" : mint) : a < 0.23 ? amber : a > 0.68 ? mint : blue;
  };
  arr.forEach((v, i) => {
    const a = (v - lo) / span,
      c = shade(v),
      x = 10 + bw * (i % cols),
      y = 4 + bh * Math.floor(i / cols);
    p.save();
    p.globalAlpha = 0.18 + 0.38 * (mode ? a : 1 - a);
    box(x + 1.5, y + 1.5, bw - 3, bh - 3, 3, c);
    p.restore();
    if (i === cur) box(x + 1, y + 1, bw - 2, bh - 2, 3, null, ink, 1.8);
    if (bw > 21 && bh > 14)
      tx(
        x + bw / 2,
        y + bh / 2 + 1,
        String(i + 1).padStart(2, "0"),
        10.4,
        ink,
        i === cur ? 750 : 500,
        "center",
        true,
      );
  });
  const unit = mode ? "°C" : "V",
    num = (a: number) => a.toFixed(mode ? 1 : 3),
    f = w < 300 ? 11 : 12;
  tx(11, h - 16, "#" + (cur + 1) + "   " + num(arr[cur]) + " " + unit, f, ink, 650, "left");
  tx(
    w - 11,
    h - 16,
    mode
      ? z.lab.tempDiff + " " + span.toFixed(1) + " °C"
      : z.lab.voltageDiff + " " + Math.round(span * 1000) + " mV",
    f,
    mut,
    530,
    "right",
  );
  if (w >= 360)
    tx(
      w * 0.51,
      h - 16,
      mode ? z.lab.maximum + " #" + (arr.indexOf(hi) + 1) : z.lab.minimum + " #" + (arr.indexOf(lo) + 1),
      11.5,
      amber,
      550,
    );
}
function tmMotor(z: Kit, s: TelemetryFrame) {
  const { p, w, h, tx, box, line, mut, blue, mint, ink, arc, circle, grad, dark } = z;
  const x = w * 0.27,
    y = h * 0.47,
    r = Math.min(w * 0.19, h * 0.31);
  p.save();
  p.translate(x, y);
  circle(0, 0, r + 3, grad(0, -r, 0, r, "#c7d5eb", "#7d8ba1", "#3e5268"));
  circle(0, 0, r * 0.94, dark ? "#1f2b3c" : "#f3f6fb", "#50688b", 1);
  for (let i = 0; i < 20; i++) {
    p.rotate(tmPi / 10);
    box(
      -r * 0.095,
      -r * 0.89,
      r * 0.19,
      r * 0.24,
      2,
      grad(-r * 0.09, 0, r * 0.09, 0, "#bb7638", "#f3bc76", "#ac6325"),
    );
    box(-r * 0.057, -r * 0.93, r * 0.114, r * 0.05, 1, "#8b9ab6");
  }
  // Illustrate rotation, preserving the stop at zero motor speed.
  p.rotate((s.t - Math.min(4.9, Math.max(0, s.t - 22))) * 3.7);
  circle(0, 0, r * 0.595, grad(-r * 0.6, 0, r * 0.6, 0, "#7d8eb2", "#c8d3ea", "#7382a5"));
  for (let i = 0; i < 8; i++) {
    arc(0, 0, r * 0.495, i * 45, i * 45 + 35, i % 2 ? mint : blue, r * 0.105);
  }
  circle(0, 0, r * 0.31, "#3b496a", "#52647e", 2);
  box(-r * 0.05, -r * 0.25, r * 0.1, r * 0.135, 1, "#94a8c5");
  circle(0, 0, r * 0.16, "#9ba9c1");
  p.restore();
  tx(
    x,
    h * 0.9,
    Math.abs(s.torque) < 0.1 ? z.lab.stationary : s.torque < 0 ? z.lab.regen : z.lab.drive,
    11.5,
    s.torque < 0 ? blue : mint,
    600,
  );
  line(w * 0.502, 14, w * 0.502, h - 14);
  (
    [
      [z.lab.rpm, s.rpm, "rpm"],
      [z.lab.torque, s.torque.toFixed(1), "Nm"],
      [z.lab.power, s.power.toFixed(1), "kW"],
    ] as const
  ).forEach(([n, v, u], i) => {
    const l = w * 0.544,
      b = w - 13,
      c = h * (0.2 + i * 0.303);
    if (w >= 380) {
      tx(l, c, n, 11.5, mut, 500, "left");
      tx(b, c, v + " " + u, 13, ink, 640, "right", true);
    } else {
      tx(l, c - 9, n + " · " + u, 11, mut, 500, "left");
      tx(l, c + 9, v, 14, ink, 630, "left", true);
    }
    if (i < 2) line(l, c + h * 0.15, b, c + h * 0.15);
  });
}
function tmGauges(z: Kit, s: TelemetryFrame) {
  const vehicle = z.state.gauges === 1;
  const { w, h, tx, blue, mint, amber, ink } = z,
    a: [string, number, number, string][] = vehicle
      ? [
          [z.lab.speed, s.speed, 100, "km/h"],
          [z.lab.gas, s.gas, 100, "%"],
          [z.lab.brake, s.brake, 100, "%"],
        ]
      : [
          [z.lab.soc, s.soc, 100, "%"],
          [z.lab.voltage, s.voltage, 450, "V"],
          [z.lab.temperature, s.temp, 60, "°C"],
        ];
  a.forEach(([n, v, m, u], i) => {
    const r = Math.min(w * 0.137, h * 0.39),
      x = (w * (i + 0.5)) / 3,
      y = h * 0.485;
    tmDial(z, x, y, r, v, m, u, [blue, mint, vehicle ? z.red : amber][i], true);
    tx(x, y + r * 0.72 + 9, n, 11.5, ink, 550);
  });
}
function tmArm(z: Kit, s: TelemetryFrame) {
  const { w, h, p, line, box, tx, mint, mut, rule, ink, dark } = z;
  const left = Math.floor(w * (w > 410 ? 0.46 : 0.48)),
    span = w - left - 10;
  tmDrawArm(p, left, h, s, dark);
  const cols: [string, number[]][] =
    w >= 436
      ? [
          [z.lab.angle + " °", s.joints],
          ["°/s", s.jVel],
          ["Nm", s.jLoad],
        ]
      : w > 308
        ? [
            [z.lab.angle + " °", s.joints],
            ["°/s", s.jVel],
          ]
        : [[z.lab.angle + " °", s.joints]];
  const cw = (span - 32) / cols.length;
  tx(left + 7, 15, z.lab.axis, 11, mut, 550, "left");
  cols.forEach(([name], i) => tx(left + 26 + (i + 1) * cw, 15, name, 11, mut, 500, "right"));
  const dh = (h - 35) / 6;
  for (let j = 0; j < 6; j++) {
    const y = 27 + (j + 0.5) * dh;
    if (j === s.joint) box(left, y - dh / 2 + 1, span, dh - 2, 4, mint + "1a");
    else line(left, y - dh / 2, left + span, y - dh / 2, rule, 0.65);
    tx(left + 7, y, "J" + (j + 1), 12, j === s.joint ? mint : mut, 650, "left", true);
    cols.forEach(([, v], i) =>
      tx(
        left + 26 + (i + 1) * cw,
        y,
        v[j].toFixed(1),
        w < 380 ? 11.5 : 12.5,
        j === s.joint ? mint : ink,
        j === s.joint ? 660 : 500,
        "right",
        true,
      ),
    );
  }
}
function tmRobot(z: Kit, s: TelemetryFrame) {
  const { w, h, p, tx, box, grad, line, circle, ink, mut, rule, blue, arrow } = z;
  const footer = Math.max(32, h * .194);
  const cx = w / 2,
    cy = (h-footer) / 2,
    k = Math.min(w / 323, (h-footer) / 195, 1.8);
  const speeds = tmRpm(s);
  p.save();
  p.translate(cx, cy);
  p.scale(k, k);
  circle(0, 0, 91, null, rule, 1);
  circle(0, 0, 69, null, rule, 1);
  for (let i = 0; i < 4; i++) {
    const x = i % 2 ? 49 : -49,
      y = i < 2 ? -37 : 37;
    p.save();
    p.translate(x, y);
    box(-10, -20, 20, 40, 5, "#243149", "#15243d");
    p.beginPath();
    p.roundRect(-9, -19, 18, 38, 4);
    p.clip();
    for (let j = -4; j <= 4; j++) {
      const b = j * 8 + ((s.t * 42) % 8);
      line(-9, b, 9, b + (i === 0 || i === 3 ? -9 : 9), "#75859c", 4.4);
    }
    p.restore();
  }
  box(-42, -57, 84, 114, 12, grad(-46, -57, 40, 50, "#8fa2c2", "#d7e1ee", "#8a9dba"), "#5d7197", 1.3);
  box(-37, -52, 74, 104, 9, grad(-40, -40, 50, 45, "#fafcff", "#c4d0e2"), "#8293b5");
  box(-29, -47, 58, 8, 3, "#26324d");
  box(-17, -45, 34, 3, 1, "#48dcb9");
  for (let j = 0; j < 4; j++) line(-16, 29 + j * 4, 16, 29 + j * 4, "#647993", 1.5);
  circle(0, 0, 18, "#f1f6fa", "#7986a1", 2);
  circle(0, 0, 10, "#364564");
  const ex = -s.vy * 62,
    ey = -s.vx * 62;
  arrow(0, 0, ex, ey, "#4050d5", 4);
  circle(0, 0, 4, "#63efcb", "#364564", 1.2);
  p.restore();
  speeds.forEach((a, j) => {
    const x = w * (j % 2 ? 0.842 : 0.158),
      y = cy + (j < 2 ? -1 : 1) * Math.max(15,37*k);
    tx(x, y - 7, [z.lab.lf, z.lab.rf, z.lab.lr, z.lab.rr][j], 11, mut);
    tx(x, y + 8, Math.round(a) + " rpm", w < 185 ? 9 : w < 310 ? 10.5 : 12, ink, 600, "center", true);
  });
  line(10, h-footer, w - 10, h-footer);
  (
    [
      [z.lab.forward, s.vx, "m/s"],
      [z.lab.side, s.vy, "m/s"],
      [z.lab.angular, s.rot, "rad/s"],
    ] as const
  ).forEach(([n, v, u], i) => {
    const x = ((i + 0.5) * w) / 3;
    tx(x, h-footer*.7, n + " " + u, w<200 ? 9 : 10.5, mut);
    tx(x, h-footer*.28, v.toFixed(2), w<200 ? 12 : 13.5, i === 0 ? blue : ink, 650, "center", true);
  });
}
function tmAttitude(z: Kit, s: TelemetryFrame) {
  const { p, w, h, circle, line, mut, ink, tx, poly, grad } = z;
  const r = Math.min(w * 0.203, h * 0.428),
    x = w * 0.264,
    y = h * 0.5;
  const { roll, pitch, yaw } = tmAngles(s.t);
  p.save();
  p.translate(x, y);
  circle(0, 0, r + 2, "#202d46", "#7586a1", 1);
  p.save();
  p.rotate(-roll * tmD);
  p.beginPath();
  p.arc(0, 0, r * 0.86, 0, tmPi * 2);
  p.clip();
  p.translate(0, (pitch * r) / 58);
  p.fillStyle = grad(0, -r, 0, 0, "#255d9a", "#489edf");
  p.fillRect(-r, -2 * r, 2 * r, 2 * r);
  p.fillStyle = grad(0, 0, 0, r, "#b27946", "#633f2e");
  p.fillRect(-r, 0, 2 * r, 2 * r);
  line(-r, 0, r, 0, "#fff", 1.6);
  for (let j = -4; j <= 4; j++) {
    if (!j) continue;
    const l = j % 2 ? r * 0.1 : r * 0.23;
    line(-l, r * j * 0.146, l, r * j * 0.146, "#fff", 1);
    if (j % 2 === 0 && r >= 63) tx(l + 9, j * r * 0.146, Math.abs(j * 5), 9, "#fff", 500);
  }
  p.restore();
  for (let i = -6; i <= 6; i++) {
    p.save();
    p.rotate(i * 15 * tmD);
    line(0, -r * 0.98, 0, -r * (i % 2 ? 0.94 : 0.89), "#fff", 1);
    p.restore();
  }
  poly(
    [
      [-4, -r * 0.87],
      [4, -r * 0.87],
      [0, -r * 0.75],
    ],
    "#ffe090",
  );
  for (let d of [-1, 1]) {
    line(d * r * 0.18, 0, d * r * 0.56, 0, "#201b1b", 6);
    line(d * r * 0.18, 0, d * r * 0.56, 0, "#fdd34f", 3);
    line(d * r * 0.18, -1, d * r * 0.18, 6, "#fdd34f", 3);
  }
  circle(0, 0, 2.5, "#ffdc5b", "#1f2936", 0.8);
  p.restore();
  (
    [
      [z.lab.roll, roll],
      [z.lab.pitch, pitch],
      [z.lab.yaw, yaw],
    ] as const
  ).forEach(([n, v], i) => {
    const yy = h * (0.214 + i * 0.283),
      l = w * 0.528;
    tx(l, yy, n, 11.5, mut, 520, "left");
    tx(w - 16, yy, v.toFixed(1) + "°", w > 325 ? 15 : 13, ink, 610, "right", true);
    if (i < 2) line(l, yy + h * 0.14, w - 15, yy + h * 0.14);
  });
}
function tmWrench(z: Kit, s: TelemetryFrame) {
  const { w, h, line, box, tx, ink, mut, rule, mint, blue, amber } = z;
  const compact = w < 330,
    colors = [blue, mint, amber],
    sides = compact ? 1 : 2;
  const rh = compact ? (h - 10) / 6 : (h - 35) / 3;
  if (!compact) {
    tx(13, 18, z.lab.force + "  ·  N", 12, mut, 600, "left");
    tx(w / 2 + 13, 18, z.lab.moment + "  ·  Nm", 12, mut, 600, "left");
    line(w / 2, 12, w / 2, h - 12);
  }
  s.forces.forEach((v, i) => {
    const x = Math.floor(i / 3) * w * (compact ? 0 : 0.5),
      y = compact ? 5 + (i + 0.5) * rh : 29 + rh * ((i % 3) + 0.5);
    const label = (i < 3 ? "F" : "T") + "xyz"[i % 3],
      l = x + 37,
      r = x + w / sides - (compact ? 85 : 62),
      middle = (l + r) / 2;
    tx(x + 10, y, label, 11.5, mut, 600, "left", true);
    box(l, y - 3, r - l, 6, 2, rule);
    const delta = ((v / (i < 3 ? 30 : 3)) * (r - l)) / 2;
    box(middle + Math.min(delta, 0), y - 3, Math.abs(delta), 6, 2, colors[i % 3]);
    line(middle, y - 6, middle, y + 6, mut, 1);
    tx(x + w / sides - 11, y, v.toFixed(2) + (compact ? (i < 3 ? " N" : " Nm") : ""), 12, ink, 600, "right", true);
  });
}
function tmBus(z: Kit, s: TelemetryFrame) {
  const { w, h, tx, line, box, mut, ink, blue, mint } = z;
  const wide = w >= (z.en ? 460 : 365),
    x0 = wide ? w * 0.365 : 57,
    d = (w - x0 - 9) / 8;
  const th = 28,
    rh = (h - th - 30) / 4;
  tx(12, 14, "ID", 11, mut, 500, "left");
  if (wide) tx(64, 14, z.lab.message, 11, mut, 500, "left");
  for (let j = 0; j < 8; j++) tx(x0 + (j + 0.5) * d, 14, "B" + j, 10.5, mut, 550, "center", true);
  z.defs.forEach(([id, n], i) => {
    const y = th + rh * (i + 0.5),
      selected = z.state.frame === i;
    if (selected) {
      box(6, y - rh / 2 + 2, w - 12, rh - 4, 4, blue + "14");
      box(6, y - rh / 2 + 3, 2, rh - 6, 1, blue);
    } else line(9, y - rh / 2, w - 9, y - rh / 2);
    tx(12, y, "0x" + id, 11.5, selected ? blue : ink, 600, "left", true);
    if (wide) tx(75, y, localText(n), 11.5, ink, 500, "left");
    // Match the latest packet per CAN identifier, including the rows not selected.
    const sample = selected ? s : tmModel(sampleTime(z.time, 12, i));
    tmCanValues(sample, i)
      .flatMap((a) => [a & 255, a >> 8])
      .forEach((v, j) => {
        const x = x0 + (j + 0.5) * d,
          active = selected && Math.floor(j / 2) === z.state.signal;
        if (active) box(x - d / 2 + 1, y - 11, d - 2, 22, 3, blue);
        tx(x, y, tmHex(v), tmBound(d * 0.58, 10, 13), active ? z.bg : v ? ink : mut, 600, "center", true);
      });
  });
  const spacing = w < 270 ? "  " : "    ";
  tx(
    11,
    h - 14,
    "CAN 0" + spacing + z.defs[z.state.frame][2] + " Hz" + spacing + "DLC 8",
    11,
    mut,
    500,
    "left",
    true,
  );
  tx(w - 12, h - 14, z.lab.dbc, 11, mint, 550, "right");
}
function tmDecode(z: Kit, s: TelemetryFrame) {
  const { w, h, ink, mut, lite, blue, mint, amber, aqua, tx, box } = z;
  const [id, n, , defs] = z.defs[z.state.frame],
    vals = tmCanValues(s, z.state.frame),
    j = z.state.signal;
  const [, u, m, b] = defs[j],
    cc = [blue, mint, amber, aqua];
  tx(12, 17, "0x" + id + "  " + localText(n), 12, ink, 650, "left");
  tx(w - 12, 17, w > (z.en ? 360 : 320) ? "Intel  ·  " + z.lab.littleEndian : z.lab.littleEndian, 11, mut, 500, "right");
  const dy = (h - 90) / 4;
  defs.forEach(([name, unit, k, offset], i) => {
    const y = 33 + (i + 0.5) * dy,
      c = cc[i];
    if (i === j) box(7, y - dy / 2 + 1, w - 14, dy - 2, 4, c + "16");
    box(13, y - 5, 3, 10, 1, c);
    tx(23, y, localText(name), 12, ink, i === j ? 650 : 500, "left");
    if (!z.en || w >= 300) tx(w * 0.45, y, "B" + 2 * i + "–B" + (2 * i + 1), 11, mut, 500, "center", true);
    tx(
      w - 13,
      y,
      (vals[i] * k + offset).toFixed(k === 1 ? 0 : k === 0.1 ? 1 : 2) + " " + unit,
      12.5,
      c,
      600,
      "right",
      true,
    );
  });
  const d = (w - 24) / 16;
  for (let i = 0; i < 16; i++) {
    const bit = (vals[j] >> (i < 8 ? 7 - i : 23 - i)) & 1;
    box(12 + i * d, h - 49, d - (i === 7 ? 4 : 1), 20, 2, bit ? cc[j] : lite);
    tx(12 + (i + 0.5) * d - 1, h - 38, bit, 11, bit ? z.bg : mut, 600, "center", true);
  }
  const formula =
    vals[j] + " × " + m + (b ? " − " + Math.abs(b) : "") + " = " + Number((vals[j] * m + b).toFixed(2)) + " " + u;
  tx(12, h - 14, w < 250 ? formula.replaceAll(" ", "") : formula, 11.5, ink, 500, "left", true);
}

const instruments = [
  tmCockpit,
  (z:Kit,s:TelemetryFrame,a:Appearance)=>tmVehicle(z,s,a,z.state.tires ? s.bike?.pressures ?? tmPressures(s.t) : s.bike?.speeds ?? tmWheelSpeeds(s)),
  tmTrack,
  tmAssist,
  tmBattery,
  tmCells,
  tmMotor,
  tmGauges,
  tmArm,
  tmRobot,
  tmAttitude,
  tmWrench,
  tmBus,
  tmDecode,
];

export function paint(
  p: CanvasRenderingContext2D,
  w: number,
  h: number,
  kind: number,
  sample: TelemetryFrame,
  selection: Selection,
  time: number,
  appearance: Appearance,
) {
  const z = tmKit(p, w, h, selection, time);
  p.save();
  try {
    p.clearRect(0, 0, w, h);
    if (kind < instruments.length) instruments[kind](z, sample, appearance);
    else plot(z, sample, kind);
    return z.speech.join(" ");
  } finally {
    p.restore();
  }
}
