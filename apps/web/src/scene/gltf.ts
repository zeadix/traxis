/**
 * GLB 静态场景解析：节点层级、多网格、法线与基础材质参数。
 * 不支持 Draco/meshopt 压缩、PBR 贴图、动画、蒙皮——覆盖 ModelPrimitive 常见用法。
 */

export interface GltfMesh {
  zUp?: boolean;
  groups?: {start:number;count:number;color:[number,number,number,number];metallic?:number;roughness?:number;unlit?:boolean}[];
  normals?:Float32Array;
  /** COLOR_0 multiplied by the base material, RGBA per expanded vertex. */
  colors?:Float32Array;
  positions: Float32Array;
  indices: Uint32Array;
  color: [number, number, number, number];
  vertexCount: number;
  triangleCount: number;
}

const COMPONENT: Record<number, { size: number; read: (dv: DataView, off: number) => number }> = {
  5120: { size: 1, read: (dv, o) => dv.getInt8(o) },
  5121: { size: 1, read: (dv, o) => dv.getUint8(o) },
  5122: { size: 2, read: (dv, o) => dv.getInt16(o, true) },
  5123: { size: 2, read: (dv, o) => dv.getUint16(o, true) },
  5125: { size: 4, read: (dv, o) => dv.getUint32(o, true) },
  5126: { size: 4, read: (dv, o) => dv.getFloat32(o, true) },
};

const TYPE_COUNT: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

type Gltf = Record<string, unknown>;

function readAccessor(gltf: Gltf, bin: Uint8Array, index: number, arity: number|"color"): { data: Float32Array; count: number; width:number } | null {
  const accessors = gltf.accessors as Gltf[] | undefined;
  const views = gltf.bufferViews as Gltf[] | undefined;
  const acc = accessors?.[index];
  if (!acc) return null;
  const bvIndex = acc.bufferView as number | undefined;
  if (bvIndex === undefined) return null;
  const bv = views?.[bvIndex];
  if (!bv) return null;
  const comp = COMPONENT[acc.componentType as number];
  const ncomp = TYPE_COUNT[acc.type as string];
  if (!comp) return null;
  const count = acc.count as number;
  const ct = acc.componentType as number;
  if(acc.sparse || (bv.buffer??0)!==0 || !Number.isSafeInteger(count) || count<1 || count>3_000_000)return null;
  if(arity==="color"){
    if((ncomp!==3&&ncomp!==4) || (ct===5126 ? !!acc.normalized :
      ![5121,5123].includes(ct)||acc.normalized!==true))return null;
  }else if(ncomp!==arity || acc.normalized || (arity===3 ? ct!==5126 : ![5121,5123,5125].includes(ct)))return null;
  const offset=Number(acc.byteOffset??0);
  if(!Number.isSafeInteger(offset)||offset<0)return null;
  const start=bv.byteOffset??0, length=bv.byteLength;
  if(typeof start!=="number"||!Number.isSafeInteger(start)||start<0||typeof length!=="number"||
     !Number.isSafeInteger(length)||length<1||start+length>bin.byteLength)return null;
  const base=start+offset;
  const stride = (bv.byteStride as number | undefined) ?? comp.size * ncomp;
  const need = stride * Math.max(0, count - 1) + comp.size * ncomp;
  if (![base,need,stride].every(Number.isSafeInteger) || base<0 || stride<comp.size*ncomp ||
      base + need > bin.byteLength || base+need>start+length) return null;
  const dv = new DataView(bin.buffer, bin.byteOffset + base, need);
  const out = new Float32Array(count * ncomp);
  const divisor=acc.normalized?(ct===5121?255:65535):1;
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < ncomp; c++) out[i * ncomp + c] = comp.read(dv, i * stride + c * comp.size)/divisor;
  }
  return { data: out, count, width:ncomp };
}

type Node = {mesh?:number; children?:number[]; matrix?:number[]; translation?:number[]; rotation?:number[]; scale?:number[]};
const unit = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
function nodeMatrix(node:Node) {
  for(const [v,n] of [[node.matrix,16],[node.rotation,4],[node.translation,3],[node.scale,3]] as const){
    if(v!==undefined&&(!Array.isArray(v)||v.length!==n||!v.every(Number.isFinite)))throw Error("node transform");
  }
  if(node.matrix){
    if(node.rotation||node.translation||node.scale||node.matrix[3]||node.matrix[7]||node.matrix[11]||
       node.matrix[15]!==1)throw Error("invalid affine transform");
    return node.matrix;
  }
  const rotation=node.rotation??[0,0,0,1],len=Math.hypot(...rotation);
  if(!Number.isFinite(len)||len<1e-8)throw Error("invalid quaternion");
  const [x,y,z,w]=rotation.map(n=>n/len);
  const [a,b,c] = node.scale ?? [1,1,1];
  return [
    a*(1-2*(y*y+z*z)),a*2*(x*y+z*w),a*2*(x*z-y*w),0,
    b*2*(x*y-z*w),b*(1-2*(x*x+z*z)),b*2*(y*z+x*w),0,
    c*2*(x*z+y*w),c*2*(y*z-x*w),c*(1-2*(x*x+y*y)),0,
    ...(node.translation ?? [0,0,0]),1,
  ];
}
function multiply(a:number[],b:number[]) {
  return unit.map((_,i)=>{
    const r=i%4,c=i-r;
    return a[r]*b[c]+a[r+4]*b[c+1]+a[r+8]*b[c+2]+a[r+12]*b[c+3];
  });
}

// Inverse transpose of the linear node transform, including mirrored instances.
function normalMatrix(m:number[]){
  const [a,b,c,d,e,f,g,h,i]=[m[0],m[4],m[8],m[1],m[5],m[9],m[2],m[6],m[10]];
  const co=[e*i-f*h,f*g-d*i,d*h-e*g,c*h-b*i,a*i-c*g,b*g-a*h,b*f-c*e,c*d-a*f,a*e-b*d];
  const sign=Math.sign(a*co[0]+b*co[1]+c*co[2]);
  return {co:co.map(n=>n*sign),mirrored:sign<0};
}
function factor(v:number|undefined, fallback:number){
  return Number.isFinite(v)?Math.max(0,Math.min(1,v!)):fallback;
}

/** Flatten the active scene only. Repeated mesh instances keep their own node transforms. */
function flatten(json:Gltf,bin:Uint8Array):GltfMesh|null {
  const nodes = json.nodes as Node[] | undefined;
  const meshes=json.meshes as {primitives:{mode?:number;indices?:number;material?:number;attributes:{POSITION?:number; NORMAL?:number; COLOR_0?:number}}[]}[];
  const materials=json.materials as {extensions?:Gltf;alphaMode?:string;alphaCutoff?:number;pbrMetallicRoughness?:{baseColorFactor?:number[];metallicFactor?:number;roughnessFactor?:number}}[]|undefined;
  const chunks:{positions:Float32Array;indices:Uint32Array;normals?:Float32Array;colors?:Float32Array}[]=[];
  const groups:NonNullable<GltfMesh["groups"]>=[];
  let vertices=0,count=0;
  const add=(mesh:number,m:number[])=>{
    if(!Number.isInteger(mesh)||!meshes[mesh])throw Error("invalid mesh");
    const {co,mirrored}=normalMatrix(m);
    for(const p of meshes[mesh].primitives) {
      if(p.mode!=null && p.mode!==4)throw Error("triangle mode");
      if(p.attributes.POSITION==null)throw Error("POSITION");
      const v=readAccessor(json,bin,p.attributes.POSITION,3);
      const idx=p.indices==null?undefined:readAccessor(json,bin,p.indices,1);
      if(!v || idx===null)throw Error("accessor");
      const n=idx?.count??v.count;
      if(!n || n%3 || vertices+v.count>1_000_000 || count+n>3_000_000 || groups.length>=4096)throw Error("mesh budget");
      const positions=new Float32Array(v.data.length);
      for(let i=0;i<positions.length;i+=3){
        for(let a=0;a<3;a++)positions[i+a]=m[a]*v.data[i]+m[a+4]*v.data[i+1]+m[a+8]*v.data[i+2]+m[a+12];
      }
      if(!positions.every(Number.isFinite))throw Error("POSITION");
      const indices=new Uint32Array(n);
      for(let i=0;i<n;i++){
        const j=idx?.data[i]??i;
        if(j>=v.count)throw Error("index");
        indices[i]=vertices+j;
      }
      // Mirroring reverses triangle orientation while the inverse-transpose
      // normal still points outward. Keep both consistent after flattening.
      if(mirrored)for(let i=0;i<n;i+=3){
        const temp=indices[i+1];indices[i+1]=indices[i+2];indices[i+2]=temp;
      }
      let normals:Float32Array|undefined;
      if(p.attributes.NORMAL!=null){
        const values=readAccessor(json,bin,p.attributes.NORMAL,3);
        if(!values||values.count!==v.count||!values.data.every(Number.isFinite))throw Error("NORMAL");
        normals=new Float32Array(positions.length);
        for(let i=0;i<normals.length;i+=3){
          const x=values.data[i],y=values.data[i+1],z=values.data[i+2];
          for(let row=0;row<3;row++)normals[i+row]=co[row*3]*x+co[row*3+1]*y+co[row*3+2]*z;
          const len=Math.hypot(normals[i],normals[i+1],normals[i+2]);
          if(len>0)for(let j=0;j<3;j++)normals[i+j]/=len;
        }
      }
      const material=p.material==null?undefined:materials?.[p.material];
      if(p.material!=null&&(!Number.isInteger(p.material)||!material))throw Error("invalid material");
      const pbr=material?.pbrMetallicRoughness;
      const rgba=pbr?.baseColorFactor??[1,1,1,1];
      if(!Array.isArray(rgba)||rgba.length!==4||!rgba.every(Number.isFinite))throw Error("baseColorFactor");
      const mode=material?.alphaMode??"OPAQUE";
      const alpha=(a:number)=>mode==="BLEND"?a:mode==="MASK"&&a<(material?.alphaCutoff??.5)?0:1;
      const color:GltfMesh["color"]=[factor(rgba[0],1),factor(rgba[1],1),factor(rgba[2],1),alpha(factor(rgba[3],1))];
      let colors:Float32Array|undefined;
      if(p.attributes.COLOR_0!=null){
        const values=readAccessor(json,bin,p.attributes.COLOR_0,"color");
        if(!values||values.count!==v.count||!values.data.every(Number.isFinite))throw Error("COLOR_0");
        colors=new Float32Array(4*v.count);
        for(let i=0;i<v.count;i++){
          const off=i*values.width;
          for(let k=0;k<3;k++)colors[4*i+k]=color[k]*factor(values.data[off+k],1);
          colors[4*i+3]=alpha(factor(rgba[3],1)*(values.width===4?factor(values.data[off+3],1):1));
        }
      }
      groups.push({start:count,count:n,color,metallic:factor(pbr?.metallicFactor,0),roughness:factor(pbr?.roughnessFactor,1),
        unlit:material?.extensions?.KHR_materials_unlit!=null});
      chunks.push({positions,indices,normals,colors});
      vertices+=v.count;count+=n;
    }
  };
  if(nodes||json.scenes){
    const seen=new Set<number>();
    function visit(id:number,parent:number[],depth:number){
      if(!Number.isInteger(id)||!nodes?.[id]||seen.has(id)||depth>64||seen.size>=8192)throw Error("invalid tree");
      seen.add(id);
      const node=nodes![id], m=multiply(parent,nodeMatrix(node));
      if(node.mesh!=null)add(node.mesh,m);
      for(const child of node.children??[])visit(child,m,depth+1);
    }
    const scenes=json.scenes as {nodes?:number[]}[]|undefined;
    if(!nodes?.length)return null;
    const children=new Set(nodes.flatMap(n=>n.children??[]));
    const roots=scenes?.length?scenes[Number(json.scene??0)].nodes??[]:nodes.map((_,i)=>i).filter(i=>!children.has(i));
    for(const id of roots)visit(id,unit,0);
  }else meshes.forEach((_,i)=>add(i,unit));
  if(!count)return null;
  const positions=new Float32Array(vertices*3),indices=new Uint32Array(count);
  const normals=chunks.some(c=>c.normals)?new Float32Array(vertices*3):undefined;
  const colors=chunks.some(c=>c.colors)?new Float32Array(vertices*4):undefined;
  let offset=0;
  chunks.forEach((chunk,i)=>{
    if(colors){
      const start=offset/3*4;
      if(chunk.colors)colors.set(chunk.colors,start);
      else for(let j=0;j<chunk.positions.length/3;j++)colors.set(groups[i].color,start+4*j);
    }
    if(chunk.normals)normals?.set(chunk.normals,offset);
    positions.set(chunk.positions,offset);offset+=chunk.positions.length;
    indices.set(chunk.indices,groups[i].start);
  });
  return {positions,normals,colors,indices,color:groups[0].color,groups,vertexCount:vertices,triangleCount:count/3};
}

/** 解析 glb（自包含二进制）；不支持外部 .bin。 */
export function parseGlb(bytes: Uint8Array): GltfMesh | null {
  try {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.byteLength < 12 || dv.getUint32(0, true) !== 0x46546c67 ||
        dv.getUint32(4,true)!==2 || dv.getUint32(8,true)!==bytes.byteLength) return null;
    let json: Gltf | null = null;
    let bin: Uint8Array | null = null;
    let off = 12;
    while (off + 8 <= bytes.byteLength) {
      const len = dv.getUint32(off, true);
      const type = dv.getUint32(off + 4, true);
      if (off + 8 + len > bytes.byteLength) break;
      const data = bytes.subarray(off + 8, off + 8 + len);
      if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(data)) as Gltf;
      else if (type === 0x004e4942) bin = data;
      off += 8 + len + ((4 - (len % 4)) % 4);
    }
    if (!json || !bin || off!==bytes.byteLength) return null;

    return flatten(json, bin);
  } catch {
    return null;
  }
}

const pending = new Map<string,Promise<GltfMesh|null>>();
const cache = new Map<string, GltfMesh | null>();

export function getCachedModel(key: string): GltfMesh | null | undefined {
  return cache.get(key);
}

type ModelData = string | number[] | Uint8Array;

/** 内嵌字节统一转 Uint8Array：兼容 base64 字符串与 JSON 字节数组两种编码。 */
function dataToBytes(data: ModelData): Uint8Array | null {
  if (typeof data === "string") {
    try {
      const bin = atob(data);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    } catch {
      return null;
    }
  }
  if (data instanceof Uint8Array) return data;
  if (Array.isArray(data)) return Uint8Array.from(data);
  return null;
}

const fingerprints=new WeakMap<object,string>();
export function modelKey(model: { url?: string; data?: ModelData }): string | null {
  const { data } = model;
  if (data) {
    // All GLBs of the same size commonly have identical headers and footers.
    // Include the interior and memoize the result for immutable scene messages.
    const ref=typeof data==="string"?model:data;
    const previous=fingerprints.get(ref);
    if(previous)return previous;
    let a=2166136261,b=5381;
    for(let i=0;i<data.length;i++){
      const c=typeof data==="string"?data.charCodeAt(i):data[i];
      a=Math.imul(a^c,16777619);
      b=Math.imul(b,33)^c;
    }
    const key=`data:${data.length}:${a}:${b}`;
    fingerprints.set(ref,key);
    return key;
  }
  if (model.url) return `url:${model.url}`;
  return null;
}

/** 加载模型（内嵌 base64 或 URL），失败缓存 null。 */
export async function loadModel(model: { url?: string; data?: ModelData }): Promise<GltfMesh | null> {
  const key = modelKey(model);
  if (!key) return null;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const loading=pending.get(key);
  if (loading) return loading;
  const job=readModel(model,key).finally(()=>pending.delete(key));
  pending.set(key,job);
  return job;
}

const maxBytes=64*1024*1024;
async function fetchModel(url:string){
  const response=await fetch(url,{signal:AbortSignal.timeout(30000),credentials:"omit"});
  if(!response.ok || !response.body || Number(response.headers.get("Content-Length"))>maxBytes){
    await response.body?.cancel();
    return null;
  }
  const reader=response.body.getReader();
  const chunks:Uint8Array[]=[];
  let size=0;
  for(;;){
    const {value,done}=await reader.read();
    if(done)break;
    size+=value.length;
    if(size>maxBytes){await reader.cancel();return null;}
    chunks.push(value);
  }
  const bytes=new Uint8Array(size);
  let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  return bytes;
}

async function readModel(model:{url?:string;data?:ModelData},key:string){
  let bytes: Uint8Array | null = null;
  try {
    if (model.data) {
      if(model.data.length<=maxBytes*(typeof model.data==="string"?4/3:1))bytes = dataToBytes(model.data);
    } else if (model.url) {
      bytes=await fetchModel(model.url);
    }
  } catch {
    bytes = null;
  }
  const mesh = bytes ? parseGlb(bytes) : null;
  cache.set(key, mesh);
  let size=0;
  for(const [index,[id,item]] of [...cache.entries()].reverse().entries()){
    size+=(item?.positions.byteLength??0)+(item?.indices.byteLength??0)+
      (item?.normals?.byteLength??0)+(item?.colors?.byteLength??0);
    if(size>96*1024*1024 || index>=64)cache.delete(id);
  }
  return mesh;
}
