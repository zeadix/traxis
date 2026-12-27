import type { Reading } from "./sample";

// Diagnostics can be shared externally. Never copy dataset strings, source
// addresses, rendered values, topic names, panel titles or raw error text.
const allowed = new Set(["webgpu","webgl2","2d","worker","svg","webcodecs","native","pending"]);
function renderer(name?: string) {
  return name && allowed.has(name) ? name : undefined;
}
function snapshot(rows: Reading[], atMs:number, maxFrameGapMs:number, longFrames:number) {
  return {
    atMs: Math.round(atMs), maxFrameGapMs: Math.round(maxFrameGapMs), longFrames,
    total:rows.length,
    surfaces:rows.slice(0,128).map(row=>({
      kind:row.kind, backend:renderer(row.backend), decoder:renderer(row.decoder),
      software:row.software, waiting:row.waiting,
      fps:row.fps, contentHz:row.contentHz, submitMs:row.submitMs, gpuMs:row.gpuMs,
    })),
  };
}

export function createTrace() {
  const samples:ReturnType<typeof snapshot>[] = [];
  let last:number|undefined;
  let peak=0, slow=0;
  return {
    frame(now:number) {
      if(last!==undefined){
        const gap=now-last;
        peak=Math.max(peak,gap);
        if(gap>50) slow++;
      }
      last=now;
    },
    pause() {
      last=undefined;
      peak=slow=0;
    },
    sample(rows:Reading[], at:number) {
      samples.push(snapshot(rows,at,peak,slow));
      if(samples.length>60) samples.shift();
      peak=slow=0;
    },
    json() {
      return JSON.stringify({format:"traxis.render.v1",longFrameThresholdMs:50,samples});
    }
  };
}

export function downloadTrace(trace:ReturnType<typeof createTrace>) {
  const link=document.createElement("a");
  const url=URL.createObjectURL(new Blob([trace.json()],{type:"application/json"}));
  try {
    link.href=url;
    link.download="traxis-render.json";
    link.click();
  } finally {
    window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
}
