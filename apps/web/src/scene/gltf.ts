import type {GltfMesh} from "./glbParser.ts";
export type {GltfMesh} from "./glbParser.ts";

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
  const mesh = bytes ? (await import('./glbParser.ts')).parseGlb(bytes) : null;
  cache.set(key, mesh);
  let size=0;
  for(const [index,[id,item]] of [...cache.entries()].reverse().entries()){
    size+=(item?.positions.byteLength??0)+(item?.indices.byteLength??0)+
      (item?.normals?.byteLength??0)+(item?.colors?.byteLength??0);
    if(size>96*1024*1024 || index>=64)cache.delete(id);
  }
  return mesh;
}
