import {lastScan, scanPeriodNs} from "./lidarCity.ts";

// Retain the current frame and a bounded lookahead. Behind a busy worker, repeated
// scrub requests replace the desired index instead of queueing every position.
export function frameCache<T extends {index:number}>(signal:AbortSignal, create:()=>Worker, generate:(index:number)=>T,
    onFrame?:(frame:T)=>void, ahead=1) {
  let worker:Worker | undefined;
  let running:number | undefined;
  let timeout:ReturnType<typeof setTimeout> | undefined;
  let wanted = -1;
  let waiting: {promise:Promise<void>; resolve:()=>void} | undefined;
  const frames = new Map<number, T>();

  function settle() {
    waiting?.resolve();
    waiting = undefined;
  }
  function stop() {
    clearTimeout(timeout);
    worker?.terminate();
    worker = undefined;
    running = undefined;
    settle();
  }
  function pump() {
    if (!worker || running !== undefined || wanted<0) return;
    let index=wanted;
    while (frames.has(index)) index++;
    if (index>lastScan || index>wanted+ahead) return;
    running = index;
    timeout = setTimeout(stop, 2500);
    try {worker.postMessage(index);} catch {stop();}
  }
  function select(index:number) {
    if (wanted===index) return;
    settle();
    wanted = index;
    for (const key of frames.keys()) if (key<index || key>index+ahead) frames.delete(key);
  }
  if (!signal.aborted && typeof Worker!=="undefined") {
    try {
      worker = create();
      worker.onmessage = ({data:frame}:MessageEvent<T>)=>{
        if (!worker || frame.index!==running) return;
        if ("failed" in frame) {stop(); return;}
        clearTimeout(timeout);
        running = undefined;
        if (frame.index>=wanted && frame.index<=wanted+ahead) {
          frames.set(frame.index,frame);
          onFrame?.(frame);
        }
        if (frames.has(wanted)) settle();
        pump();
      };
      worker.onerror = event => { event.preventDefault(); stop(); };
      worker.onmessageerror = stop;
    } catch {stop();}
  }
  signal.addEventListener("abort",()=>{ stop(); frames.clear(); },{once:true});

  const indexAt = (ns:number) => Math.min(lastScan,Math.floor(ns/scanPeriodNs));
  return {
    prewarm(ns:number) {
      if (!worker || !Number.isFinite(ns) || ns<0) return Promise.resolve();
      const index = indexAt(ns);
      select(index);
      pump();
      if (!worker || frames.has(index)) return Promise.resolve();
      if (!waiting) {
        let resolve!:()=>void;
        const promise = new Promise<void>(done=>{resolve=done;});
        waiting = {promise,resolve};
      }
      return waiting.promise;
    },
    read(ns:number) {
      if (signal.aborted || !Number.isFinite(ns) || ns<0) return;
      const index = indexAt(ns);
      select(index);
      // First paint, a forced publish or a platform without module workers.
      const frame = frames.get(index) ?? generate(index);
      frames.set(index,frame);
      settle();
      pump();
      return frame;
    },
  };
}
