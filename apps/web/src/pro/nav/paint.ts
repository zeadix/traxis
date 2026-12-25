import { localText } from "../../i18n.ts";
import { adaptColor, hexToRgb01, themeColor } from "../../theme";
import type { ProProps } from "../types";
import words from "./words.json";
import { clamp, num, rad, valid, wrap, type XY } from "./navigation";

export type Kit = ReturnType<typeof kit>;
export type Label = keyof typeof words;
export type Draw = (z: Kit, props: ProProps) => void;
export const fmt = (n: unknown, unit = "", digits = 1) => valid(n) ? n.toFixed(digits) + unit : "—";
export const deg = (n: unknown) => valid(n) ? fmt(wrap(n), "°") : "—";
export const tag = (s: unknown) => valid(s) ? String(s) : typeof s === "string" && s.trim() ? s.trim().slice(0, 32) : "—";

function shades(base: string, ratio: number) {
  const {r,g,b} = hexToRgb01(base);
  return "rgb(" + adaptColor(r,g,b,ratio).map(c => Math.round(c * 255)).join(",") + ")";
}

export function kit(p: CanvasRenderingContext2D, w: number, h: number, en: boolean) {
  const bg = themeColor("--xv-canvas-bg"), ink = themeColor("--xv-text"), muted = themeColor("--xv-canvas-label"),
    rule = themeColor("--xv-canvas-grid"), fill = themeColor("--xv-bg");
  const [blue, amber, mint, red] = ["--xv-series-1","--xv-series-2","--xv-series-3","--xv-series-4"].map(key => shades(themeColor(key), 4.5));
  const speech: string[] = [];
  const word = (key: Label) => (en ? localText(words[key][1]) : words[key][0]);
  const tx = (x: number, y: number, text: string, size = 12, color = ink, weight = 500,
              align: CanvasTextAlign = "center", max = w, read = true) => {
    if (read) speech.push(text);
    p.fillStyle = color;
    p.textBaseline = "middle";
    p.font = weight + " " + size + 'px system-ui,"Microsoft YaHei",sans-serif';
    p.textAlign = align;
    p.fillText(text, x, y, Math.max(1, max));
  };
  const box = (x: number, y: number, width: number, height: number, color: string | CanvasGradient,
               radius = 0, stroke?: string) => {
    p.beginPath();
    p.roundRect(x, y, width, height, radius);
    p.fillStyle = color;
    p.fill();
    if (stroke) { p.lineWidth = 1; p.strokeStyle = stroke; p.stroke(); }
  };
  const line = (x: number, y: number, u: number, v: number, color = rule, width = 1) => {
    p.beginPath();
    p.moveTo(x, y);
    p.lineTo(u, v);
    p.lineWidth = width;
    p.strokeStyle = color;
    p.stroke();
  };
  const poly = (xy: XY[], color: string, stroke?: string, width = 1) => {
    p.beginPath();
    xy.forEach(pt => p.lineTo(...pt));
    p.closePath();
    p.fillStyle = color;
    p.fill();
    if (stroke) { p.lineWidth = width; p.strokeStyle = stroke; p.stroke(); }
  };
  const circle = (x: number, y: number, r: number, color?: string, stroke?: string, width = 1) => {
    p.beginPath();
    p.arc(x,y,Math.max(0,r),0,Math.PI*2);
    if (color) { p.fillStyle = color; p.fill(); }
    if (stroke) { p.lineWidth = width; p.strokeStyle = stroke; p.stroke(); }
  };
  const metric = (x: number, y: number, width: number, label: string, value: string, color = ink, size = 17) => {
    tx(x, y - 10, label, 11, muted, 500, "center", width - 4);
    tx(x, y + 9, value, size, color, 650, "center", width - 4);
  };
  const strip = (items: [string, string, string?][], top = h - 47) => {
    const pitch = w / items.length;
    line(10, top, w-10, top);
    items.forEach(([k,v,c],i) => {
      if (i) line(i*pitch, top+9, i*pitch, top+39);
      metric((i+.5)*pitch, top+23, pitch-7, k, v, c, clamp(pitch / 6, 12, 17));
    });
  };
  const pointer = (x: number, y: number, size: number, angle: unknown, color: string) => {
    if (!valid(angle)) return circle(x, y, size*0.45, color, bg);
    p.save();
    p.translate(x,y);
    p.rotate(angle*rad);
    poly([[0,-size],[size*.62,size*.81],[0,size*.5],[-size*.62,size*.81]], color, bg, 1.25);
    p.restore();
  };
  return { p, w, h, bg, fill, ink, muted, rule, blue, mint, amber, red,
    word, speech, tx, box, line, poly, circle, metric, strip, pointer };
}

/** Record-time chart. Never connect missing samples or plot outside the current window. */
export function graph(z: Kit, props: ProProps, top: number, bottom: number,
  series: {read: (p: ProProps["data"]) => number | undefined; color: string}[], inverted = false) {
  const { history, t } = props;
  const {p, w, rule, muted, tx, line} = z;
  const left = 43, right = w-10, start = history[0]?.t ?? t;
  let lo = Infinity, hi = -Infinity;
  for (const {read} of series) for (const {data} of history) {
    const value = read(data);
    if (valid(value)) {lo = Math.min(lo,value); hi = Math.max(hi,value);}
  }
  if (!(lo <= hi)) {tx(w/2,(top+bottom)/2,z.word("noHistory"),12,muted);return;}
  if (inverted) lo = Math.min(lo, 0);
  const pad = Math.max((hi-lo)*.1, .5);
  hi += pad;
  if (!inverted) lo -= pad;
  const x = (s: number) => left + (right - left) * (s - start) / Math.max(.001, t - start);
  const y = (v: number) => inverted ? top + (v-lo)/(hi-lo)*(bottom-top) : bottom - (v-lo)/(hi-lo)*(bottom-top);
  const n = clamp(Math.floor((bottom-top)/22), 1, 5);
  for (let i = 0; i <= n; i++) {
    const v = lo + (hi-lo)*i/n;
    line(left, y(v), right, y(v), rule);
    tx(left-6, y(v), fmt(v), 10.5, muted, 500, "right", left-9, false);
  }
  for (const step of right-left<140?[0,1]:[0,.5,1]) {
    const time = start + step*(t-start);
    line(x(time),top,x(time),bottom,rule);
    tx(x(time),bottom+11,fmt(time,"s"),10.5,muted,500,step===1?"right":"center",Math.min(60,(right-left)*.55),false);
  }
  series.forEach(({read,color},i) => {
    p.save();
    p.beginPath();
    p.rect(left,top,right-left,bottom-top);
    p.clip();
    if (i > 0) p.setLineDash([5,4]);
    p.beginPath();
    let previous: number | undefined;
    for (const row of history) {
      const v = num(read(row.data));
      if (v == null) { previous = undefined; continue; }
      const u = x(row.t), b = y(v);
      if (previous == null || row.t - previous > 1) {
        p.moveTo(u,b);
        p.lineTo(u+.5,b);
      } else p.lineTo(u,b);
      previous = row.t;
    }
    p.strokeStyle = color;
    p.lineWidth = 2;
    p.stroke();
    p.restore();
  });
}

export function compass(z: Kit, x: number, y: number, r: number) {
  const {circle, muted, rule, tx, line, blue} = z;
  circle(x,y,r,z.bg,rule,2);
  for (let n = 0; n < 360; n += 5) {
    const a = n*rad, major = n%30===0;
    const point = (length: number): XY => [x + length*Math.sin(a), y - length*Math.cos(a)];
    line(...point(r-2), ...point(r-(major?10:5)), major ? muted : rule, major ? 1.5 : 1);
    if (n%90===0 || major && r >= 90) {
      const label = n%90===0 ? "NESW"[n/90] : String(n);
      tx(...point(r-19), label, n%90===0?12:10, n===0?blue:muted, 650, "center", 24, false);
    }
  }
  // Needles stay inside the text ring. The outer marker still touches its tick.
  return r - (r >= 90 ? 32 : 27);
}
