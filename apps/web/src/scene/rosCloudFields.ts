import { MAX_POINTS, type PackedField, type PointFields } from "./pointcloud.ts";

// ROS PointField numbers have the opposite signedness order to NumericType.
const types = [0,2,1,4,3,6,5,7,8];
const sizes = [0,1,1,2,2,4,4,4,8];
const decoder = new TextDecoder("utf-8",{fatal:true});

/**
 * Expose the original ROS2 CDR PointCloud2 fields without copying point bytes.
 * The row, sampling and f32 validity rules mirror xv_wasm_pointcloud2. Never
 * associate fields with vertices if the two decoders disagree on their count.
 */
export function rosCloudFields(bytes: Uint8Array, vertexCount: number): PointFields | undefined {
  if (!Number.isInteger(vertexCount) || vertexCount<=0 || vertexCount>MAX_POINTS ||
      bytes.length<16 || bytes[0]!==0 || bytes[1]>3) return;
  try {
    const cdr = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const le = bytes[1]===1 || bytes[1]===3;
    let pos = 12; // encapsulation + Header.stamp
    const u32 = () => {
      pos += (4-pos%4)%4;
      const value = cdr.getUint32(pos,le);
      pos += 4;
      return value;
    };
    const frameLength = u32();
    if (!frameLength || bytes[pos+frameLength-1]!==0) return;
    pos += frameLength;
    const height = u32(), width = u32(), fieldCount = u32();
    if (!width || !height || fieldCount<3 || fieldCount>64) return;
    const named = new Map<string,PackedField>();
    let required = 0;
    for (let i=0;i<fieldCount;i++) {
      const length = u32();
      if (!length || pos+length>bytes.length) return;
      let end = pos+length;
      while (end>pos && bytes[end-1]===0) end--;
      const name = decoder.decode(bytes.subarray(pos,end));
      pos += length;
      const offset = u32(), rosType = cdr.getUint8(pos++);
      const count = u32();
      if (!types[rosType] || !count) return;
      required = Math.max(required,offset+sizes[rosType]*count);
      // PCL stores packed RGB bits in a nominal FLOAT32, including NaN bit patterns.
      const type = rosType===7 && (name==="rgb" || name==="rgba") ? 5 : types[rosType];
      named.set(name,{name,offset,type});
    }
    const littleEndian = cdr.getUint8(pos++)===0;
    const step = u32(), row = u32(), length = u32();
    if (step<required || row<width*step || row*height!==length || pos+length>bytes.length) return;
    const x=named.get("x"), y=named.get("y"), z=named.get("z");
    if (!x || !y || !z) return;
    const fields=[...named.values()];
    const total = width*height, samples = Math.min(total,MAX_POINTS);
    if (vertexCount>samples) return;
    const view = new DataView(bytes.buffer,bytes.byteOffset+pos,length);
    const padding = row-width*step;
    const base = samples===total && !padding ? (i:number)=>i*step : (i:number)=>{
      const index = samples===total ? i : Math.floor(i*total/samples);
      return index*step+Math.floor(index/width)*padding;
    };
    // Integer coordinates are always finite. Dense layouts need no offset table.
    if (x.type<7 && y.type<7 && z.type<7) {
      return vertexCount===samples ? {fields,view,base,littleEndian} : undefined;
    }
    const offsets = vertexCount<samples ? new Uint32Array(vertexCount) : undefined;
    const valid = (at:number, field:PackedField) => field.type<7 || Number.isFinite(
      field.type===7 ? view.getFloat32(at+field.offset,littleEndian)
        : Math.fround(view.getFloat64(at+field.offset,littleEndian)));
    let kept = 0;
    for (let i=0;i<samples;i++) {
      const at = base(i);
      if (!valid(at,x) || !valid(at,y) || !valid(at,z)) {
        if (!offsets) return;
        continue;
      }
      if (kept>=vertexCount) return;
      if (offsets) offsets[kept]=at;
      kept++;
    }
    if (kept!==vertexCount) return;
    return {fields,view,littleEndian,base:offsets ? i=>offsets[i] : base};
  } catch {
    // Truncated headers, invalid UTF-8 and detached buffers have no safe mapping.
    return;
  }
}
