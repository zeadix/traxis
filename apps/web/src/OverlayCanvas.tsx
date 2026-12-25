import { useLayoutEffect, useRef, useState } from "react";
import type { ObjectLink, ObjectRef } from "./scene/parse";
import { hitTarget, isLinked, type OverlayBatch, type Target } from "./scene/overlayBatch";
import { paintOverlay, subscribeAccelerator } from "./scene/overlayCanvas";
import { subscribeTheme } from "./theme";
import "./overlayCanvas.css";

type Props = ObjectLink & {batch:OverlayBatch};

// The canvases are transparent to pointer events, so drags, empty-space clicks
// and the wall's double-click behaviour keep reaching the image below them.
// One lookup checks layers front-to-back when 2D marks and 3D boxes overlap.
const handlers = new WeakMap<Element, (event:MouseEvent)=>boolean>();
const hosts = new WeakMap<Element,number>();
function pick(event:MouseEvent) {
  const host = event.currentTarget as HTMLElement;
  const layers = host.querySelectorAll(".xv-wireframes, .xv-sensor-overlay");
  for (let i=layers.length-1; i>=0; i--) {
    const layer=layers[i];
    if (layer.contains(event.target as Node)) return; // SVG handles its own events.
    if (handlers.get(layer)?.(event)) {
      event.stopPropagation();
      return;
    }
  }
}

function refOf(item:Target):ObjectRef {
  return {id:item.id!,channel:item.channel};
}

export function OverlayCanvas({batch,linkedObject,onLinkObject}:Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [cursor,move] = useState<ObjectRef | null>(null);
  const [focused,focus] = useState(false);
  const {targets,lines,width,height} = batch;
  const current = onLinkObject ? (cursor && targets.find(item=>isLinked(item,cursor))) ||
    (linkedObject && targets.find(item=>isLinked(item,linkedObject))) || targets.find(item=>item.id) : undefined;
  const toggle = (item:Target) => onLinkObject?.(isLinked(item,linkedObject) ? null : refOf(item));
  const redraw = useRef<()=>void>(()=>{});
  const focusedTarget = focused ? current : undefined;
  useLayoutEffect(()=>{
    const canvas = ref.current!;
    redraw.current = () => paintOverlay(canvas,{width,height,lines,targets},linkedObject,focusedTarget);
    redraw.current();
  },[width,height,lines,targets,linkedObject,focusedTarget]);
  useLayoutEffect(()=>{
    const canvas = ref.current!;
    if (current) handlers.set(canvas,event=>{
      const item = hitTarget(batch,canvas.getBoundingClientRect(),event.clientX,event.clientY,
        label=>canvas.getContext("2d")?.measureText(label).width ?? 0);
      if (!item) return false;
      if (event.type==="click") { move(refOf(item)); toggle(item); }
      return true;
    });
    return ()=>{ handlers.delete(canvas); };
  });
  useLayoutEffect(()=>{
    const canvas=ref.current!;
    const host=canvas.closest<HTMLElement>(".xv-wall-zoom") ?? canvas.parentElement!;
    const draw=()=>redraw.current();
    const observer=new ResizeObserver(draw);
    observer.observe(canvas);
    // ResizeObserver doesn't observe CSS scale changes in camera wall zoom.
    const zoom=new MutationObserver(draw);
    if (host.classList.contains("xv-wall-zoom")) zoom.observe(host,{attributeFilter:["style"]});
    window.addEventListener("resize",draw);
    const unsubscribe=subscribeTheme(draw);
    const release=subscribeAccelerator(draw);
    hosts.set(host,(hosts.get(host) ?? 0)+1);
    host.addEventListener("click",pick);
    host.addEventListener("dblclick",pick);
    return ()=>{
      observer.disconnect();
      zoom.disconnect();
      unsubscribe();
      release();
      window.removeEventListener("resize",draw);
      const remaining=(hosts.get(host) ?? 1)-1;
      if (remaining) hosts.set(host,remaining);
      else {
        hosts.delete(host);
        host.removeEventListener("click",pick);
        host.removeEventListener("dblclick",pick);
      }
    };
  },[]);

  return <canvas ref={ref} className={batch.lines ? "xv-wireframes" : "xv-sensor-overlay"}
    data-calibration={batch.calibration} data-target-count={targets.length}
    tabIndex={current ? 0 : undefined} role={current ? "button" : undefined}
    aria-label={current?.id} aria-pressed={current ? isLinked(current,linkedObject) : undefined}
    aria-keyshortcuts={current ? "ArrowLeft ArrowRight ArrowUp ArrowDown Home End" : undefined}
    onFocus={()=>focus(true)} onBlur={()=>focus(false)}
    onKeyDown={event=>{
      if (!current) return;
      const {key}=event;
      if (key===" " || key==="Enter") toggle(current);
      else {
        const next=key==="ArrowRight" || key==="ArrowDown" || key==="Home";
        if (!next && key!=="ArrowLeft" && key!=="ArrowUp" && key!=="End") return;
        let i=key==="Home" ? -1 : key==="End" ? targets.length : targets.indexOf(current);
        do { i=(i+(next ? 1 : -1)+targets.length)%targets.length; } while (!targets[i].id);
        move(refOf(targets[i]));
      }
      event.stopPropagation();
      event.preventDefault();
    }}
  />;
}
