import { getSharedDevice, onSharedDeviceLost } from "../gpu/video-pipeline";
import { hexToRgb01 } from "../theme";
import type { Stroke } from "./overlayBatch";

// One shared staging canvas for the entire wall. Copy each completed draw into
// its tile synchronously before the next one reuses the same GPU buffers.
interface Surface {
  kind: "webgpu" | "webgl2";
  canvas: HTMLCanvasElement;
  draw(count: number, first: boolean, width: number, height: number): void;
  dispose(): void;
}
const stride = 9; // xy, xy, signed width, rgba. One instance per segment or ring.
const capacity = 8192;
const data = new Float32Array(stride * capacity);

function staging() {
  const canvas = document.createElement("canvas");
  canvas.className = "xv-overlay-staging";
  return canvas;
}

// Extrude strokes in the calibration plane, then apply the same non-uniform
// scaling as SVG preserveAspectRatio=none. Rings use a square with a cutout.
const wgsl = `
struct Varying {
  @builtin(position) position: vec4f,
  @location(0) ink: vec4f,
  @location(1) ring: vec4f,
}
@group(0) @binding(0) var<uniform> size: vec2f;
@vertex fn vs(@builtin(vertex_index) i: u32, @location(0) xy: vec4f,
              @location(1) w: f32, @location(2) ink: vec4f) -> Varying {
  let s = f32(i & 1u);
  let t = f32(i >> 1u) * 2. - 1.;
  let d = xy.zw - xy.xy;
  let radius = select(0., xy.z, w < 0.);
  let halfWidth = abs(w) * .5;
  let normal = vec2f(-d.y, d.x) / max(length(d), .00001);
  let offset = select(vec2f(0., t), vec2f(s*2.-1.,t), w < 0.) * (radius + halfWidth + 1.);
  let p = xy.xy + select(d*s + normal*offset.y, offset, w < 0.);
  var out: Varying;
  out.position = vec4f((p / size * 2. - 1.) * vec2f(1.,-1.), 0.,1.);
  out.ink = ink;
  out.ring = vec4f(offset,radius,halfWidth);
  return out;
}
@fragment fn fs(in: Varying) -> @location(0) vec4f {
  let dist = abs(length(in.ring.xy) - in.ring.z) - in.ring.w;
  let alpha = in.ink.a * clamp(.5 - dist/max(fwidth(dist), .0001), 0., 1.);
  return vec4f(in.ink.rgb * alpha, alpha);
}`;

type BufferHandle = { destroy(): void };
interface Device {
  limits: { maxTextureDimension2D: number };
  createShaderModule(desc: unknown): unknown;
  createRenderPipelineAsync(desc: unknown): Promise<{getBindGroupLayout(i:number): unknown}>;
  createBuffer(desc: unknown): BufferHandle;
  createBindGroup(desc: unknown): unknown;
  createCommandEncoder(): {
    beginRenderPass(desc: unknown): {
      setPipeline(pipeline: unknown): void;
      setVertexBuffer(slot:number, buffer:unknown): void;
      setBindGroup(slot:number, group:unknown): void;
      draw(vertices:number, instances:number): void;
      end(): void;
    };
    finish(): unknown;
  };
  queue: {
    writeBuffer(buffer:unknown, offset:number, src:Float32Array, start?:number, count?:number): void;
    submit(commands: unknown[]): void;
  };
}

async function webgpu(fail:()=>void):Promise<Surface | null> {
  if (!navigator.gpu) return null;
  const shared = await getSharedDevice();
  if (!shared) return null;
  const device = shared as unknown as Device;
  const canvas = staging();
  const context = canvas.getContext("webgpu");
  if (!context) return null;
  const format = navigator.gpu.getPreferredCanvasFormat();
  const module = device.createShaderModule({code:wgsl});
  const blend = {srcFactor:"one",dstFactor:"one-minus-src-alpha",operation:"add"};
  let vertices:BufferHandle | undefined, size:BufferHandle | undefined;
  let lost = false;
  const unsubscribe = onSharedDeviceLost(()=>{ lost = true; fail(); });
  const dispose = () => {
    unsubscribe();
    vertices?.destroy();
    size?.destroy();
    context.unconfigure();
  };
  try {
    const pipeline = await device.createRenderPipelineAsync({
      layout:"auto", primitive:{topology:"triangle-strip"},
      vertex:{module, entryPoint:"vs", buffers:[{
        arrayStride:stride*4, stepMode:"instance", attributes:[
          {format:"float32x4", offset:0, shaderLocation:0},
          {format:"float32", offset:16, shaderLocation:1},
          {format:"float32x4", offset:20, shaderLocation:2},
        ],
      }]},
      fragment:{module,entryPoint:"fs",targets:[{format,blend:{color:blend,alpha:blend}}]},
    });
    if (lost) throw Error("Device lost");
    context.configure({device:shared, format, alphaMode:"premultiplied"});
    vertices = device.createBuffer({size:data.byteLength,usage:0x20|0x08}); // VERTEX | COPY_DST
    size = device.createBuffer({size:8,usage:0x40|0x08}); // UNIFORM | COPY_DST
    const group = device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:size}}]});
    const dimensions = new Float32Array(2);
    return {
      kind:"webgpu", canvas, dispose,
      draw(count,first,width,height) {
        if (Math.max(canvas.width,canvas.height)>device.limits.maxTextureDimension2D) throw Error("Texture too large");
        const queue = device.queue;
        dimensions[0]=width;
        dimensions[1]=height;
        if (first) queue.writeBuffer(size,0,dimensions);
        queue.writeBuffer(vertices,0,data,0,count*stride);
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({colorAttachments:[{
          view:context.getCurrentTexture().createView(),loadOp:first?"clear":"load",storeOp:"store",clearValue:[0,0,0,0],
        }]});
        pass.setPipeline(pipeline);
        pass.setBindGroup(0,group);
        pass.setVertexBuffer(0,vertices);
        pass.draw(4,count);
        pass.end();
        queue.submit([encoder.finish()]);
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

const vertex = `#version 300 es
layout(location=0) in vec4 xy;
layout(location=1) in float w;
layout(location=2) in vec4 ink;
uniform vec2 size;
out vec4 color;
out vec4 ring;
void main() {
  float s = float(gl_VertexID & 1);
  float t = float(gl_VertexID >> 1) * 2. - 1.;
  vec2 d = xy.zw - xy.xy;
  float radius = w < 0. ? xy.z : 0.;
  float halfWidth = abs(w) * .5;
  vec2 normal = vec2(-d.y,d.x) / max(length(d),.00001);
  vec2 offset = vec2(w < 0. ? s*2.-1. : 0.,t) * (radius + halfWidth + 1.);
  vec2 p = xy.xy + (w < 0. ? offset : d*s + normal*offset.y);
  gl_Position = vec4((p / size * 2. - 1.) * vec2(1.,-1.),0.,1.);
  color = ink;
  ring = vec4(offset, radius, halfWidth);
}`;
const fragment = `#version 300 es
precision highp float;
in vec4 color;
in vec4 ring;
out vec4 pixel;
void main() {
  float dist = abs(length(ring.xy) - ring.z) - ring.w;
  float alpha = color.a * clamp(.5 - dist/max(fwidth(dist),.0001),0.,1.);
  pixel = vec4(color.rgb * alpha, alpha);
}`;

function webgl2(fail:()=>void):Surface | null {
  const canvas = staging();
  const gl = canvas.getContext("webgl2",{alpha:true,depth:false,antialias:false,premultipliedAlpha:true});
  if (!gl) return null;
  const program = gl.createProgram(), buffer = gl.createBuffer();
  const dispose = () => {
    canvas.removeEventListener("webglcontextlost",fail);
    gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
    if (!gl.isContextLost()) gl.getExtension("WEBGL_lose_context")?.loseContext();
  };
  try {
    if (!program || !buffer) throw Error("No GL buffer");
    for (const [type,code] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]] as const) {
      const shader = gl.createShader(type);
      if (!shader) throw Error("No GL shader");
      gl.shaderSource(shader,code);
      gl.compileShader(shader);
      gl.attachShader(program,shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program) ?? "GL link");
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
    gl.bufferData(gl.ARRAY_BUFFER,data.byteLength,gl.DYNAMIC_DRAW);
    for (const [i,n,start] of [[0,4,0],[1,1,4],[2,4,5]]) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i,n,gl.FLOAT,false,stride*4,start*4);
      gl.vertexAttribDivisor(i,1);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    const dimensions = gl.getUniformLocation(program,"size");
    canvas.addEventListener("webglcontextlost",fail);
    return {
      kind:"webgl2", canvas, dispose,
      draw(count,first,width,height) {
        if (gl.isContextLost() || gl.drawingBufferWidth !== canvas.width || gl.drawingBufferHeight !== canvas.height) throw Error("GL unavailable");
        if (first) {
          gl.viewport(0,0,canvas.width,canvas.height);
          gl.uniform2f(dimensions,width,height);
          gl.clear(gl.COLOR_BUFFER_BIT);
        }
        gl.bufferSubData(gl.ARRAY_BUFFER,0,data,0,count*stride);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,count);
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

const listeners = new Set<()=>void>();
let surface: Surface | null = null;
let generation = 0;
function repaint() {
  for (const redraw of listeners) redraw();
}
function downgrade() {
  if (!surface) return;
  const tryGL = surface.kind === "webgpu";
  surface.dispose();
  surface = null;
  if (tryGL) {
    try { surface = webgl2(downgrade); } catch { /* The 2D layer remains available. */ }
  }
  queueMicrotask(repaint);
}

export function acquire(redraw:()=>void) {
  listeners.add(redraw);
  if (listeners.size===1) {
    const current = ++generation;
    void webgpu(()=>{ if (generation===current) downgrade(); }).catch(()=>null).then(gpu=>{
      if (generation!==current) { gpu?.dispose(); return; }
      try { surface = gpu ?? webgl2(downgrade); } catch { surface = null; }
      if (surface) repaint();
    });
  } else if (surface) redraw();
  return () => {
    listeners.delete(redraw);
    if (!listeners.size) {
      generation++;
      surface?.dispose();
      surface = null;
    }
  };
}

function rgb(color:string) {
  if (color.startsWith("#")) return hexToRgb01(color);
  const [r,g,b] = color.slice(4,-1).split(",").map(n=>Number(n)/255);
  return {r,g,b};
}

export function gpuStrokes(ctx:CanvasRenderingContext2D, width:number,height:number, emit:(stroke:Stroke)=>void) {
  const renderer = surface;
  if (!renderer) return;
  const stage = renderer.canvas;
  try {
    if (stage.width!==ctx.canvas.width) stage.width=ctx.canvas.width;
    if (stage.height!==ctx.canvas.height) stage.height=ctx.canvas.height;
    let count=0, first=true, last="", ink={r:0,g:0,b:0};
    const flush = () => {
      renderer.draw(count,first,width,height);
      first=false;
      count=0;
    };
    emit((ax,ay,bx,by,w,color,opacity)=>{
      if (color!==last) { ink=rgb(color); last=color; }
      let i=count++*stride;
      data[i++]=ax; data[i++]=ay; data[i++]=bx; data[i++]=by; data[i++]=w;
      data[i++]=ink.r; data[i++]=ink.g; data[i++]=ink.b; data[i]=opacity;
      if (count===capacity) flush();
    });
    if (count) flush();
    if (!first) ctx.drawImage(stage,0,0,width,height);
    return renderer.kind;
  } catch {
    downgrade();
    return;
  }
}
