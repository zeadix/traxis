import { luminance } from "./appearance.ts";

/**
 * H4：文字图集构建（WebGPU/WebGL2 渲染器共用）。
 * R 通道（白字 on 黑底）；18px monospace 顺序排布；mapping 与 parse.ts 的 text quad 顺序一一对应。
 */
export function buildAtlas(
  labels: string[], width: number, height: number,
): { data: Uint8Array; rows: number; placed: number; dropped: number; mapping: { u0: number; v0: number; u1: number; v1: number }[] } {
  const off = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(width, height) : document.createElement("canvas");
  off.width = width;
  off.height = height;
  // Every rebuild immediately reads the mask back for an R8 texture. A GPU
  // canvas would drain the same command queue as all the camera uploads.
  const ctx = off.getContext("2d", {willReadFrequently:true}) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  ctx.fillStyle = "rgba(0,0,0,1)";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "rgba(255,255,255,1)";
  ctx.textBaseline = "top";
  const FONT = 18;
  ctx.font = `${FONT}px ui-monospace, monospace`;
  const placed: { u0: number; v0: number; u1: number; v1: number }[] = [];
  let x = 1, y = 1, rowH = FONT + 2;
  let dropped = 0;
  for (const text of labels) {
    const m = ctx.measureText(text);
    const w = Math.ceil(m.width) + 2;
    const h = rowH;
    if (x + w > width && w<width) { x = 1; y += rowH; }
    if (w>=width || y + h > height) { dropped++; placed.push({ u0: 0, v0: 0, u1: 0, v1: 0 }); continue; }
    ctx.fillText(text, x + 1, y + 1);
    placed.push({ u0: x / width, v0: y / height, u1: (x + w) / width, v1: (y + h) / height });
    x += w;
  }
  const rows = Math.min(height, y + rowH + 1);
  const img = ctx.getImageData(0, 0, width, rows);
  // 取 R 通道（白字 on 黑底）
  const data = new Uint8Array(width * rows);
  for (let i = 0, j = 0; i < img.data.length; i += 4, j++) data[j] = img.data[i];
  return { data, rows, placed: labels.length - dropped, dropped, mapping: placed };
}

type Mapping=ReturnType<typeof buildAtlas>["mapping"];
const runs=new WeakMap<Float32Array,{mapping:Mapping;backing:boolean;vertices:Float32Array}>();
const corners=[0,1,2,0,2,3] as const;

// Pick the plate by foreground luminance. A single label can cross the bright
// horizon, a model and a dark road without having to sample the frame.
export function labelPlate(r:number,g:number,b:number) {
  const lightness=luminance({r,g,b});
  if(lightness < .179) return [1,1,1] as const;
  return lightness < .25 ? [0,0,0] as const : [24/255,32/255,45/255] as const;
}

/** Convert each logical four-corner label into two independent GPU triangles.
 * The atlas UV selects glyphs. Pixel offsets are independent of atlas packing.
 * Both renderers use a square atlas and a CSS-pixel viewport. */
export function textTriangles(src:Float32Array,mapping:Mapping,backing=false) {
  const prior=runs.get(src);
  if(prior?.mapping===mapping && prior.backing===backing)return prior.vertices;
  const count=Math.min(mapping.length,Math.floor(src.length/44));
  const vertices=new Float32Array(count*(backing?12:6)*11);
  let at=0;
  for(let q=0;q<count;q++){
    const {u0,u1,v0,v1}=mapping[q];
    if(v1<=v0 || u1<=u0)continue;
    const ratio=(u1-u0)/(v1-v0);
    if(backing) {
      // Negative UV selects a solid fill in the same draw call. Keep the
      // original atlas capacity, source opacity and glyph size unchanged.
      const i=q*44;
      const [r,g,b]=labelPlate(src[i+5],src[i+6],src[i+7]);
      const w=src[i+9]*ratio/2+4, h=src[i+10]/2+2;
      for(const corner of corners) {
        vertices.set([src[i],src[i+1],src[i+2],-1,-1,r,g,b,src[i+8],
          corner===0||corner===3?-w:w,corner<2?h:-h],at);
        at+=11;
      }
    }
    for(const corner of corners){
      const i=(q*4+corner)*11;
      const left=corner===0||corner===3,top=corner<2;
      for(let k=0;k<9;k++)vertices[at+k]=src[i+k];
      vertices[at+3]=left?u0:u1;
      vertices[at+4]=top?v0:v1;
      vertices[at+9]=(left?-.5:.5)*src[i+9]*ratio;
      vertices[at+10]=(top?.5:-.5)*src[i+10];
      at+=11;
    }
  }
  const result=vertices.subarray(0,at);
  runs.set(src,{mapping,backing,vertices:result});
  return result;
}
