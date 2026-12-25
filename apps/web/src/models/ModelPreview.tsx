import {memo, useEffect, useRef, useState} from "react";
import {createSceneRenderer2D} from "../scene/renderer2d";
import {sceneAppearance} from "../scene/skinEnvironment";
import {subscribeTheme} from "../theme";
import {Button} from "../ui/Button";
import {previewModel} from "./assets";
import type {ModelBinding,ModelSpec} from "./types";
import {label} from "./controlText";

const initial = () => ({yaw:-.96,pitch:.4,zoom:1});

// Only visible thumbnails allocate geometry. A pointer move only updates the
// preview camera, never the panel's clock, playback view or renderer statistics.
export const ModelPreview = memo(function ModelPreview({spec,binding,small=false}: {spec:ModelSpec;binding?:ModelBinding;small?:boolean}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const [error,setError]=useState(false);
  const view=useRef(initial());
  const drag=useRef<{pointer:number;x:number;y:number} | null>(null);
  const draw=useRef(()=>{});
  useEffect(()=>{
    const el=canvas.current;
    if(!el) return;
    let scene:ReturnType<typeof previewModel> | undefined;
    let renderer:ReturnType<typeof createSceneRenderer2D> = null;
    let frame=0,visible=false;
    let surface=sceneAppearance({backdrop:"soft"}).environment;
    function paint() {
      frame=0;
      if(!el || !el.clientWidth || !el.clientHeight || !visible)return;
      try {
        scene ??= previewModel(spec,binding);
        renderer ??= createSceneRenderer2D(el);
        if(!renderer || !scene) {setError(true);return;}
        const {yaw,pitch,zoom}=view.current;
        const aspect=el.clientWidth/el.clientHeight;
        const diagonal=Math.hypot(...(binding?.size??spec.size));
        const radius=scene.radius===1 && diagonal>0 ? Math.min(1,diagonal/2) : scene.radius;
        const distance=Math.max(.12, radius*(small ? 1.93 : 1.77)/Math.min(aspect,1)/zoom);
        renderer.render({...scene,showGrid:false,appearance:surface}, {yaw,pitch,dist:distance,mode2D:false});
        setError(false);
        if(small) {
          renderer.destroy();
          renderer=null;
          scene=undefined;
        }
      } catch { setError(true); }
    }
    const redraw=()=>{ if(visible && !frame)frame=requestAnimationFrame(paint); };
    draw.current=redraw;
    const subscribe=subscribeTheme(()=>{
      surface=sceneAppearance({backdrop:"soft"}).environment;
      scene=undefined;
      redraw();
    });
    const resize=new ResizeObserver(redraw);
    resize.observe(el);
    const observer=new IntersectionObserver(([entry])=>{
      visible=entry.isIntersecting;
      redraw();
    });
    observer.observe(el);
    return ()=>{
      subscribe();
      resize.disconnect();
      observer.disconnect();
      cancelAnimationFrame(frame);
      renderer?.destroy();
      draw.current=()=>{};
    };
  },[spec,binding,small]);
  const orbit=(dx:number,dy:number,zoom=1)=>{
    const current=view.current;
    current.yaw+=dx;
    current.pitch=Math.min(1.5,Math.max(-1.5,current.pitch+dy));
    current.zoom=Math.min(3,Math.max(.55,current.zoom*zoom));
    draw.current();
  };
  const reset=()=>{view.current=initial(); draw.current();};
  return <span className="xv-model-preview" data-small={small}>
    <canvas ref={canvas} data-model-preview={small?"thumb":"active"} tabIndex={small?undefined:0}
      aria-hidden={small||undefined} aria-label={small?undefined:label("orbit")} role={small?undefined:"img"}
      onKeyDown={e=>{
        if (small)return;
        switch(e.key){
          case "ArrowLeft": orbit(-.2,0);break;
          case "ArrowRight": orbit(.2,0);break;
          case "ArrowUp": orbit(0,.15);break;
          case "ArrowDown": orbit(0,-.15);break;
          case "+": case "=": orbit(0,0,1.2);break;
          case "-": orbit(0,0,1/1.2);break;
          case "Home": reset(); break;
          default:return;
        }
        e.preventDefault();
        e.stopPropagation();
      }}
      onPointerDown={e=>{
        if(small || e.button!==0 || !e.isPrimary)return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current={pointer:e.pointerId,x:e.clientX,y:e.clientY};
      }}
      onPointerMove={e=>{
        const start=drag.current;
        if(!start || e.pointerId!==start.pointer)return;
        orbit((start.x-e.clientX)*.016,(e.clientY-start.y)*.013);
        start.x=e.clientX; start.y=e.clientY;
      }}
      onLostPointerCapture={()=>{drag.current=null;}}/>
    {error && <small role="status">{label("previewError")}</small>}
    {!small && <span className="xv-model-orbit">
      <span>{label("drag")}</span>
      <Button icon="minus" size="sm" variant="ghost" title={label("zoomOut")} onClick={()=>orbit(0,0,1/1.2)}/>
      <Button icon="plus" size="sm" variant="ghost" title={label("zoomIn")} onClick={()=>orbit(0,0,1.2)}/>
      <Button icon="target" size="sm" variant="ghost" title={label("center")} onClick={reset}/>
    </span>}
  </span>;
});
