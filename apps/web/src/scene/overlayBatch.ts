import type { ObjectRef } from "./parse";
import type { Projection } from "./projection";

type Point = {x: number; y: number};
export interface Primitive {
  id?: string;
  label?: string;
  type?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  points?: Point[];
  dx?: number;
  dy?: number;
}

export type Mark = {
  channel: number;
  id?: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  points: Point[];
  kind: "mask" | "flow" | "path" | "rect";
};
type Box = Projection["boxes"][number];
export type Target = Mark | Box;
export type OverlayBatch = {
  width: number;
  height: number;
  targets: Target[];
  lines?: Projection["lines"];
  calibration?: string;
};

// A projected wire box normally contributes 12 line elements and a hit target.
// Count primitives, not only messages: even a single long trajectory can be dense.
export const BATCH_AT = 128;
export function denseMarks(items: Primitive[]) {
  let count = 0;
  for (const item of items) {
    if (!item) continue;
    count += 3 + (Array.isArray(item.points) ? item.points.length : 0);
    if (count >= BATCH_AT) return true;
  }
  return false;
}

export function normalizeMarks(items: Primitive[], channel: number): Mark[] {
  const result: Mark[] = [];
  // Same source limits as the small SVG overlay, before choosing a backend.
  for (const m of items.slice(0, 2000)) {
    if (!m || typeof m !== "object") continue;
    const id = m.id != null ? String(m.id) : undefined;
    const points = Array.isArray(m.points)
      ? m.points.slice(0, 2048).filter(p => Number.isFinite(p?.x) && Number.isFinite(p?.y)) : [];
    const x = Number(m.x ?? points[0]?.x ?? 0), y = Number(m.y ?? points[0]?.y ?? 0);
    const kind = m.type === "mask" || m.type === "flow" ? m.type : points.length ? "path" : "rect";
    const w = kind === "flow" ? Number(m.dx ?? 0) : Math.max(0, Number(m.w) || 0);
    const h = kind === "flow" ? Number(m.dy ?? 0) : Math.max(0, Number(m.h) || 0);
    if (![x,y,w,h].every(Number.isFinite)) continue;
    result.push({id, channel, label: String(m.label ?? id ?? ""), points, x, y, w, h, kind});
  }
  return result;
}

export function isLinked(box: Target, selected?: ObjectRef | null) {
  return !!box.id && selected?.channel === box.channel && selected.id === box.id;
}

function near(x:number, y:number, a:Point, b:Point, tolerance:number) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const at = Math.max(0, Math.min(1, ((x-a.x)*dx + (y-a.y)*dy) / (dx*dx + dy*dy || 1)));
  return (x-a.x-at*dx)**2 + (y-a.y-at*dy)**2 <= tolerance**2;
}

function contains(box: Target, x:number, y:number, tolerance:number) {
  if (!("kind" in box) || box.kind === "rect") {
    return x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h;
  }
  if (box.kind === "flow") return near(x,y,box,{x:box.x + box.w, y:box.y + box.h},tolerance);
  const {points,kind} = box;
  let inside = false;
  for (let i=0; i<points.length; i++) {
    const a = points[i], b = points[i+1] ?? (kind === "mask" ? points[0] : a);
    if (near(x,y,a,b,tolerance)) return true;
    if (kind === "mask" && (a.y > y) !== (b.y > y) && x < (b.x-a.x)*(y-a.y)/(b.y-a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function hitTarget(batch: OverlayBatch, rect: Pick<DOMRect, "left"|"top"|"width"|"height">, clientX:number, clientY:number,
  measureLabel?:(label:string)=>number) {
  if (!rect.width || !rect.height) return;
  const x = (clientX - rect.left) * batch.width / rect.width;
  const y = (clientY - rect.top) * batch.height / rect.height;
  if (x<0 || y<0 || x>batch.width || y>batch.height) return;
  const tolerance = Math.max(4, 3*batch.width/rect.width, 3*batch.height/rect.height);
  // Match the last-painted object's precedence in SVG.
  for (let i=batch.targets.length-1; i>=0; i--) {
    const item = batch.targets[i];
    if (!item.id) continue;
    if (contains(item,x,y,tolerance)) return item;
    if (measureLabel && "label" in item && item.label && x>=item.x) {
      const baseline=Math.max(16,item.y-4);
      if (y>=baseline-16 && y<=baseline && x-item.x<=measureLabel(item.label)) return item;
    }
  }
}

type Ink = {color:string; selected:string};
export type Stroke = (ax:number,ay:number,bx:number,by:number,width:number,color:string,opacity:number)=>void;
export function emitStrokes(batch: OverlayBatch, ink:Ink, selected: ObjectRef | null | undefined, stroke:Stroke) {
  if (batch.lines) {
    for (const l of batch.lines) stroke(l.x1,l.y1,l.x2,l.y2,2,l.c,.9);
  }
  for (const item of batch.targets) {
    const active = isLinked(item,selected);
    if (!active && "c" in item) continue;
    const {x,y,w,h} = item;
    const width = active ? 4 : 2;
    const color = "c" in item ? item.c : active ? ink.selected : ink.color;
    if ("c" in item || item.kind === "rect") {
      if ("c" in item) stroke(x,y+h/2,x+w,y+h/2,h,color,.22);
      stroke(x,y,x+w,y,width,color,1);
      stroke(x+w,y,x+w,y+h,width,color,1);
      stroke(x+w,y+h,x,y+h,width,color,1);
      stroke(x,y+h,x,y,width,color,1);
      continue;
    }
    // Negative stroke width encodes a ring, with radius stored in bx.
    if (item.kind === "flow") {
      stroke(x,y,x+w,y+h,width,color,1);
      stroke(x,y,2,0,-width,color,1);
      continue;
    }
    const {points} = item;
    for (let i=0; i<points.length; i++) {
      const a=points[i], b=points[i+1] ?? (item.kind === "mask" ? points[0] : undefined);
      if (b) stroke(a.x,a.y,b.x,b.y,width,color,1);
      if (item.kind === "path") stroke(a.x,a.y,3,0,-width,color,1);
    }
  }
}
