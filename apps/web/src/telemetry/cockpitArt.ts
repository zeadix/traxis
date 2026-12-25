import type { Kit } from "./instruments";
import { tmD } from "./model";

// Paths are constant. Construct them only when a canvas is actually in use.
const paths = new Map<string, Path2D>();
function path(d: string) {
  let shape = paths.get(d);
  if (!shape) {
    shape = new Path2D(d);
    paths.set(d, shape);
  }
  return shape;
}

// Seven segments, clockwise from the top, with the centre bar last.
const segments = [
  "M2 1H30L24 7H8Z",
  "M31 2V26L28 29L25 26V8Z",
  "M28 31L31 34V58L25 52V34Z",
  "M2 59L8 53H24L30 59Z",
  "M4 31L7 34V52L1 58V34Z",
  "M1 2L7 8V26L4 29L1 26Z",
  "M5 30L8 27H24L27 30L24 33H8Z",
];
const masks = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f];

function digit(p: CanvasRenderingContext2D, character: string) {
  const mask = character === "-" ? 0x40 : masks[Number(character)];
  const opacity = p.globalAlpha;
  for (let i = 0; i < segments.length; i++) {
    p.globalAlpha = mask & (1 << i) ? opacity : opacity * 0.06;
    p.fill(path(segments[i]));
  }
  p.globalAlpha = opacity;
}

export function drawDigital(z: Kit, x: number, y: number, r: number, speed: number) {
  const { p, ink, blue, rule, bg, grad, tx, box } = z;
  const value = Number.isFinite(speed) ? speed.toFixed(1) : "—";
  z.speech.push(value);
  if (r <= 0) return;
  p.save();
  p.translate(x, y);
  p.scale(r / 100, r / 100);
  const bezel = path(
    "M-60 -62H60Q72 -62 77 -50L88 -26Q91 -20 91 -12V30Q91 38 83 43L63 56Q57 60 50 60" +
    "H-50Q-57 60 -63 56L-83 43Q-91 38 -91 30V-12Q-91 -20 -88 -26L-77 -50Q-72 -62 -60 -62Z",
  );
  p.fillStyle = bg;
  p.fill(bezel);
  p.strokeStyle = grad(0, -62, 0, 60, z.mut, rule, z.mut);
  p.lineWidth = 2.5;
  p.stroke(bezel);

  // Use the same fixed 0–100 km/h scale as the analogue dial. Only the bar saturates.
  const max = 100;
  const bars = r < 62 ? 20 : 40;
  const pitch = 136 / bars;
  const level = Number.isFinite(speed) ? (Math.abs(speed) / max) * bars : 0;
  for (let i = 0; i < bars; i++) {
    const top = i % (bars / 4) === 0 || i === bars - 1 ? -42 : -38;
    box(-68 + i * pitch, top, pitch - 1.2, -28 - top, 0.6, rule);
    const active = Math.min(1, level - i);
    if (active > 0) box(-68 + i * pitch, top, (pitch - 1.2) * active, -28 - top, 0.6, blue);
  }
  if (r >= 72) {
    // Keep decorative tick labels out of the live spoken reading.
    p.fillStyle = z.mut;
    p.font = "600 11px ui-monospace,monospace";
    p.textAlign = "center";
    p.textBaseline = "middle";
    for (let i = -1; i <= 1; i++) p.fillText(String(((i + 1) * max) / 2), i * 61, -50);
  }

  const [whole, tenth] = value.split(".");
  if (tenth) {
    const width = whole.length * 40 + 36;
    p.save();
    p.translate(0, -22);
    p.scale(Math.min(1, 152 / width), 0.88);
    p.transform(1, 0, -0.08, 1, 2.4 - width / 2, 0);
    p.fillStyle = ink;
    for (const ch of whole) {
      digit(p, ch);
      p.translate(40, 0);
    }
    box(-4, 51, 8, 8, 1, ink);
    p.translate(10, 15);
    p.scale(0.75, 0.75);
    digit(p, tenth);
    p.restore();
  } else {
    z.line(-14, 3, 14, 3, ink, 5);
  }
  tx(0, 44, "km/h", Math.min(18, Math.max(13, 1000 / r)), ink, 600);
  for (const side of [-1, 1]) z.line(side * 29, 44, side * 58, 44, rule, 1.75);
  p.restore();
}

function steering(p: CanvasRenderingContext2D, x: number, y: number, r: number, steer: number) {
  p.save();
  p.translate(x, y);
  p.scale(r / 100, r / 100);
  p.rotate(-steer * tmD);
  p.lineJoin = p.lineCap = "round";
}

export function drawSquare(z: Kit, x: number, y: number, r: number, steer: number) {
  if (r <= 0 || !Number.isFinite(steer)) return;
  const { p, box, grad, line, circle, poly } = z;
  steering(p, x, y, r, steer);
  const edge = z.dark ? "#95a8bf" : "#17233d";
  const alloy = grad(0, -24, 0, 51, "#8194b1", "#e1ecfb", "#536887", "#b6c7dd");
  const graphite = grad(0, -70, 0, 70, "#5c7191", "#293a55", "#18263f", "#394d6a");
  box(-75, -62, 150, 124, 27, null, edge, 21);
  box(-75, -62, 150, 124, 27, null, graphite, 18);
  box(-75, -62, 150, 124, 27, null, "#192740", 1);
  box(-4, -72, 8, 19, 1, "#54e5c6");
  for (const side of [-1, 1]) {
    p.save();
    p.scale(side, 1);
    // Shift paddles, spokes and textured palm grips.
    box(40, -42, 13, 47, 6, alloy, "#18263e", 1.5);
    line(44, -32, 49, -32, "#223451", 1.6);
    if (side === 1) line(46.5, -34.5, 46.5, -29.5, "#223451", 1.6);
    p.fillStyle = graphite;
    p.fill(path("M12 -15L70 -21V22L40 20L22 60H7L15 24Z"));
    poly([[24, 14], [67, 13], [67, 17], [39, 19], [22, 57], [17, 57]], alloy);
    box(33, -13, 28, 22, 6, "#101f36", "#617796", 1.2);
    circle(42, -2, 5, "#2a3c56", alloy, 1.2);
    line(51, -6, 56, -6, "#9fb2cb", 2.6);
    line(51, 1, 56, 1, side === 1 ? "#54e5c6" : "#9fb2cb", 2.6);
    box(64, -32, 22, 65, 9, grad(64, 0, 86, 0, "#17263f", "#354962", "#15223b"), edge, 1.2);
    for (let j = -23; j <= 23; j += 5) line(70, j, 79, j + 2, "#566882", 1.3);
    p.restore();
  }
  box(-32, -25, 64, 52, 18, alloy, "#17263e", 2);
  box(-29, -22, 58, 46, 15, grad(0, -22, 0, 24, "#425675", "#1b2840"));
  poly([[-15, -7], [-7, -7], [8, 3], [15, 3], [15, 8], [7, 8], [-8, -2], [-15, -2]], "#b4bafe");
  poly([[-15, 8], [-7, 8], [8, -2], [15, -2], [15, -7], [7, -7], [-8, 3], [-15, 3]], "#57dac2");
  p.restore();
}

export function drawHandlebar(z: Kit, x: number, y: number, r: number, steer: number) {
  if (r <= 0 || !Number.isFinite(steer)) return;
  const { p, box, grad, line, circle } = z;
  steering(p, x, y, r, steer);
  const edge = z.dark ? "#96abc3" : "#17233d";
  const metal = grad(0, -14, 0, 33, "#627993", "#dceafa", "#778daa", "#344663", "#8a9ab1");
  const tube = path("M-64 -4H-46C-29 -4 -34 20 -12 20H12C34 20 29 -4 46 -4H64");
  for (const side of [-1, 1]) {
    p.save();
    p.scale(side, 1);
    p.strokeStyle = z.mut;
    p.lineWidth = 2.8;
    p.stroke(path("M45 -6C28 -34 8 -38 5 10"));
    p.restore();
  }
  p.lineWidth = 14;
  p.strokeStyle = edge;
  p.stroke(tube);
  p.lineWidth = 11;
  p.strokeStyle = metal;
  p.stroke(tube);
  box(-21, 7, 42, 28, 8, metal, edge, 1.5);
  circle(0, 21, 9, "#16253d", "#8299b5", 1.4);
  circle(0, 21, 6, "#657a93");
  line(-2, 22, 2, 20, "#17263e", 2);
  for (const side of [-1, 1]) {
    p.save();
    p.scale(side, 1);
    box(11, 5, 10, 31, 4, metal, "#233653", 1);
    for (const bolt of [11, 30]) circle(16, bolt, 2, "#1c2b41", "#bbcbdd", 1);
    // Levers pivot at the inside of each control housing, ahead of the grips.
    const lever = path("M38 -10Q45 -28 57 -29L89 -26");
    p.lineWidth = 6;
    p.strokeStyle = edge;
    p.stroke(lever);
    p.lineWidth = 3.5;
    p.strokeStyle = "#9cacc0";
    p.stroke(lever);
    circle(89, -26, 3.7, "#abbdce", edge, 1.4);
    p.translate(44, -5);
    p.rotate(0.18);
    box(11, -10, 41, 20, 6, grad(0, -10, 0, 10, "#24334b", "#50627a", "#17253c", "#2f405d"), edge, 1.4);
    for (let i = 19; i <= 45; i += 4) line(i, -7, i, 7, "#101e31", 1.6);
    box(48, -9, 5, 18, 2, metal, "#16223a", 1);
    box(11, -13, 5, 26, 2, metal, "#16223a", 1);
    box(-8, -15, 20, 30, 5, grad(0, -15, 0, 15, "#526881", "#1a2a44", "#364662"), edge, 1.3);
    circle(-4, -11, 3, "#aebed2", "#16223a", 1);
    box(-3, -5, 10, 6, 1.5, side === 1 ? "#ed675f" : "#adc1d8");
    line(-1, 8, 5, 8, "#b8c7da", 2.5);
    p.restore();
  }
  p.restore();
}
