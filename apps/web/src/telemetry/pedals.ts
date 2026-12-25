import type { Kit } from "./instruments";

// A suspended pedal, drawn in a 60 × 64 box. The travel comes entirely from
// the sample so a seek, a paused redraw and playback all land at the same pose.
function pedal(z: Kit, x: number, y: number, scale: number, brake: boolean, travel: number, accent: string) {
  const { p, box, line, circle, grad } = z;
  const width = brake ? 48 : 26;
  const height = brake ? 28 : 42;
  const cy = (brake ? 33 : 29) + travel * (brake ? 12 : 11);
  const depth = 1 - travel * 0.33;
  const tilt = (brake ? 0 : -0.11) * (1 - travel);
  const metal = grad(-6, 0, 6, 0, "#354867", "#9babc1", "#526681", "#263955");
  p.save();
  p.translate(x, y);
  p.scale(scale, scale);
  p.lineCap = "round";
  // Fixed pivot and hinged arm.
  const pivot = brake ? 6 : -5;
  line(pivot, 4, 0, cy, "#162640", 9);
  line(pivot, 4, 0, cy, metal, 6);
  circle(pivot, 4, 3.1, "#b4c3d9", "#1c2c44");
  circle(pivot, 4, 1.3, "#31435d");
  p.translate(0, cy);
  p.rotate(tilt);
  p.scale(1 - travel * 0.08, depth);
  const left = -width / 2, top = -height / 2;
  p.globalAlpha = 0.19 - travel * 0.09;
  box(left - 1, top + 6 - 3 * travel, width + 2, height, 6, "#14213d");
  p.globalAlpha = 1;
  box(left, top + 3 - travel * 2, width, height, 5, "#14213d");
  box(left, top, width, height, 5, grad(left, top, -left, -top, "#bed0e6", "#667e9c", "#e5effb", "#7287a1"), "#293b54", 1.4);
  box(left + 2.5, top + 2.5, width - 5, height - 5, 3, grad(0, top, 0, -top, "#425675", "#1b2942"));
  // A broad grooved brake and a long, narrower accelerator.
  for (let row = top + 7; row < -top - 7; row += 5) {
    line(left + 6, row + 1, -left - 6, row + 1, "#101d33", 2);
    line(left + 6, row, -left - 6, row, "#8da1bb", 1.25);
  }
  line(left + 6, -top - 5, -left - 6, -top - 5, "#758ba6", 2);
  if (travel > 0) line(left + 6, -top - 5, -left - 6, -top - 5, accent, 3);
  p.restore();
}

// A twist grip and hand lever share the same travel scale as the readouts.
function handControl(z:Kit, x:number, y:number, scale:number, brake:boolean, travel:number, accent:string) {
  const {p,box,line,circle,grad}=z;
  p.save();
  p.translate(x,y);
  p.scale(scale,scale);
  const edge="#17263f", metal="#88a1bf";
  line(-18,9,24,9,edge,12);
  if (brake) {
    p.save();
    p.translate(-19,-3);
    p.rotate(.32*travel);
    p.lineCap="round";
    line(0,0,12,-12,edge,6);
    line(12,-12,42,-14,edge,6);
    line(0,0,12,-12,metal,3);
    line(12,-12,42,-14,metal,3);
    circle(42,-14,3.5,travel?accent:metal,edge,1);
    p.restore();
  }
  box(-16,-1,42,20,4,grad(0,-1,0,19,"#304354","#6b829e","#253450","#16233a"),edge,1.5);
  for(let i=-10;i<24;i+=5) line(i,1,i,17,edge,1.6);
  if(!brake) line(-12,2+14*travel,22,2+14*travel,travel?accent:metal,2);
  box(-25,-9,13,31,4,metal,edge,1.5);
  circle(-19,-3,3,edge);
  box(-23,5,8,7,1.4,travel?accent:edge);
  p.restore();
}

export function drawPedals(z: Kit, top: number, gas?: number, brake?: number, hand=false) {
  const { w, h, ink, mut, rule, line, box, tx, lab } = z;
  const half = w / 2;
  const pad = Math.min(18, half * 0.055);
  const cy = (top + h) / 2;
  const scale = Math.min((h - top - 6) / 64, half / 157, 1.3);
  const slot = 60 * scale;
  const width = half - 2 * pad - slot;
  const stacked = width < (z.en ? 94 : 84);
  for (let i = 0; i < 2; i++) {
    const x = i * half + pad;
    const label = i ? lab.brake : lab.gas;
    const value = i ? brake : gas;
    const accent = i ? z.red : z.mint;
    if (value == null || !Number.isFinite(value)) {
      tx(x, cy, label + "  —", 12, mut, 550, "left");
      continue;
    }
    const travel = Math.max(0, Math.min(1, value / 100));
    if (hand) handControl(z,x+slot*.44,cy,scale,!!i,travel,accent);
    else pedal(z, x + slot * 0.43, cy - 30 * scale, scale, !!i, travel, accent);
    const l = x + slot;
    const bar = cy + (stacked ? 15 : 6);
    tx(l, cy - (stacked ? 16 : 9), label, stacked ? 11 : 12, mut, 550, "left");
    tx(stacked ? l : l + width, cy + (stacked ? 1 : -9), value.toFixed(1) + "%",
      stacked ? 12 : 14, travel ? accent : ink, 650, stacked ? "left" : "right", true);
    box(l, bar, width, 6, 2, rule);
    if (travel > 0) box(l, bar, width * travel, 6, 2, accent);
    for (let j = 1; j < 10; j++) line(l + (width * j) / 10, bar, l + (width * j) / 10, bar + 6, z.bg);
  }
}
