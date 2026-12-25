import { themeColor } from "../theme";
import type { ObjectRef } from "./parse";
import { emitStrokes, isLinked, type OverlayBatch, type Stroke, type Target } from "./overlayBatch";

type Accelerator = typeof import("./overlayGpu");
let driver: Accelerator | undefined;

export function subscribeAccelerator(redraw:()=>void) {
  let mounted = true;
  let release: (()=>void) | undefined;
  void import("./overlayGpu").then(module => {
    if (!mounted) return;
    driver = module;
    release = module.acquire(redraw);
  }).catch(()=>{ /* Keep the initial 2D frame if the optional chunk is unavailable. */ });
  return () => {
    mounted = false;
    release?.();
  };
}

function canvasStrokes(ctx:CanvasRenderingContext2D, emit:(stroke:Stroke)=>void) {
  let count=0, last="", width=0, alpha=0;
  emit((ax,ay,bx,by,w,color,opacity)=>{
    if (count===0 || count>=2048 || color!==last || Math.abs(w)!==width || alpha!==opacity) {
      if (count) ctx.stroke();
      ctx.beginPath();
      ctx.lineWidth = width = Math.abs(w);
      ctx.strokeStyle = last = color;
      ctx.globalAlpha = alpha = opacity;
      count=0;
    }
    if (w < 0) {
      ctx.moveTo(ax+bx,ay);
      ctx.arc(ax,ay,bx,0,2*Math.PI);
    } else {
      ctx.moveTo(ax,ay);
      ctx.lineTo(bx,by);
    }
    count++;
  });
  if (count) ctx.stroke();
  ctx.globalAlpha=1;
}

function focusOutline(ctx:CanvasRenderingContext2D,target:Target) {
  const {x,y,w,h}=target;
  ctx.strokeStyle=themeColor("--xv-focus");
  ctx.lineWidth=3;
  ctx.setLineDash([8,4]);
  if ("kind" in target && target.kind!=="rect") {
    const origin = target.points[0] ?? target;
    ctx.beginPath();
    ctx.arc(origin.x,origin.y,10,0,2*Math.PI);
    ctx.stroke();
  } else ctx.strokeRect(x-5,y-5,w+10,h+10);
  ctx.setLineDash([]);
}

export function paintOverlay(canvas:HTMLCanvasElement, batch:OverlayBatch, selected?:ObjectRef | null, focused?:Target) {
  const {width,height,targets} = batch;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const rect = canvas.getBoundingClientRect();
  const w = Math.round(rect.width * devicePixelRatio), h = Math.round(rect.height * devicePixelRatio);
  if (canvas.width!==w) canvas.width=w;
  if (canvas.height!==h) canvas.height=h;
  ctx.resetTransform();
  ctx.clearRect(0,0,w,h);
  if (!w || !h || !(width>0 && height>0)) return;

  ctx.setTransform(w/width,0,0,h/height,0,0);
  const ink = {color:themeColor("--xv-series-2"),selected:themeColor("--xv-series-1")};
  // Keep arbitrary polygon winding and font shaping with the browser's
  // native canvas implementation. The high-volume strokes share a GPU pass.
  if (!batch.lines) {
    ctx.globalAlpha=.35;
    for (const item of targets) {
      if (!("kind" in item) || item.kind!=="mask" || !item.points.length) continue;
      ctx.fillStyle=isLinked(item,selected) ? ink.selected : ink.color;
      ctx.beginPath();
      for (const p of item.points) ctx.lineTo(p.x,p.y);
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha=1;
  }
  const emit = (draw:Stroke) => emitStrokes(batch,ink,selected,draw);
  const backend = driver?.gpuStrokes(ctx,width,height,emit);
  if (!backend) canvasStrokes(ctx,emit);
  if (!batch.lines) {
    ctx.font="16px " + themeColor("--xv-font-mono","monospace");
    for (const item of targets) {
      if (!("kind" in item) || !item.label) continue;
      ctx.fillStyle=isLinked(item,selected) ? ink.selected : ink.color;
      ctx.fillText(item.label,item.x,Math.max(16,item.y-4));
    }
  }
  if (focused) focusOutline(ctx,focused);
  if (canvas.dataset.overlayBackend !== (backend ?? "2d")) canvas.dataset.overlayBackend=backend ?? "2d";
}
