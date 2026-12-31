import type { CloudGeometry } from "./cloudGeometry";
import type { CloudStyle, RGBA } from "./appearance.ts";
import { normalizeChannel, readNumeric, TURBO_LUT, type PointCloudResult, type PointColorMode } from "./pointcloud.ts";

type Palette = NonNullable<CloudStyle["palette"]>;
type Options = CloudStyle & {tint: RGBA; original: boolean};
export interface CloudLegend {topic?: string; field: string; palette: Palette; range?: [number, number]}
export interface CloudFrame extends CloudGeometry {
  topic?: string;
  fields?: PointCloudResult["fields"];
  range?: PointCloudResult["range"];
  mode?: PointColorMode;
  colorField?: string;
  marker?: boolean;
  markerSource?: Float32Array;
  ros?: {id:number; time:number; stamp:number; inspected?:boolean};
}
export interface PaintedCloud {
  vertexData: Float32Array;
  size?: number;
  legend?: CloudLegend;
}
function ramp(stops: number[][]) {
  const table = new Float32Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const x = i * (stops.length - 1) / 255, k = Math.min(stops.length - 2, Math.floor(x));
    for (let c = 0; c < 3; c++) table[i * 3 + c] = (stops[k][c] + (stops[k+1][c] - stops[k][c]) * (x - k)) / 255;
  }
  return table;
}
const tables = {
  turbo: TURBO_LUT,
  viridis: ramp([[68,1,84],[71,44,122],[59,82,139],[44,114,142],[33,145,140],[40,174,128],[94,201,98],[173,220,48],[253,231,37]]),
  icefire: ramp([[20,34,91],[25,112,180],[119,202,218],[245,246,229],[248,161,83],[202,61,41],[105,11,40]]),
  mono: ramp([[28,35,47],[246,249,253]]),
};
export function legendGradient(palette: Palette) {
  const lut = tables[palette];
  return "linear-gradient(90deg," + Array.from({length: 17}, (_, i) => {
    const j = Math.round(i * 255 / 16) * 3;
    return "rgb(" + [0,1,2].map(k => Math.round(lut[j + k] * 255)).join(",") + ")";
  }).join(",") + ")";
}

// Local XYZ-only imports and sources without access to raw bytes have no auxiliary scalar channels.
// For a normalized cloud, read the original local coordinates before pose/TF.
function scalar(frame: CloudFrame, field: string): ((i: number) => number) | undefined {
  const {fields, vertexData} = frame;
  if (field === "<distance>") {
    const x = scalar(frame, "x"), y = scalar(frame, "y"), z = scalar(frame, "z");
    if (!x || !y) return;
    return i => Math.hypot(x(i), y(i), z ? z(i) : 0);
  }
  if (fields) {
    const f = fields.fields.find(f => f.name === field);
    if (f) return i => readNumeric(fields.view, fields.base(i) + f.offset, f.type, fields.littleEndian);
    return;
  }
  const axis = ["x","y","z"].indexOf(field);
  if (axis >= 0) return i => vertexData[i * 7 + axis];
}
function fieldRange(read: (i: number) => number, count: number, options: Options): [number, number] | undefined {
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < count; i += Math.max(1, Math.floor(count / 65536))) {
    const value = read(i);
    if (Number.isFinite(value)) {
      min = Math.min(min, value); max = Math.max(max, value);
      // A fixed scale still needs a valid sample for the legend, but no
      // second scan of all finite values before the actual coloring pass.
      if (options.min != null && options.max != null) break;
    }
  }
  if (!Number.isFinite(min)) return;
  min = options.min ?? min;
  max = options.max ?? max;
  if (max <= min) {
    if (options.max != null) min = max - 1;
    else max = min + 1;
  }
  return [min, max];
}

// Only the current single-scan display can borrow these buffers. The
// immutable geometry, exports, accumulated trails and cached paint results
// never alias them. The active scene may still be picked or redrawn if a
// replacement draw is abandoned, so it must not be the write target.
export class DisplayPaintBuffers {
  private slots: Array<ArrayBuffer | undefined> = [];

  clear() { this.slots.length = 0; }

  copy(source: Float32Array, active?: Float32Array) {
    if (source.byteLength > 4 * 1024 * 1024) return source.slice();
    const slot = active && this.slots[0] === active.buffer ? 1 : 0;
    let buffer = this.slots[slot];
    if (!buffer || buffer.byteLength < source.byteLength || buffer === source.buffer)
      this.slots[slot] = buffer = new ArrayBuffer(source.byteLength);
    // GPU uploads and point selection key immutable packets by view identity.
    const view = new Float32Array(buffer, 0, source.length);
    view.set(source);
    return view;
  }
}

export function paintCloud(frame: CloudFrame, options: Options,
  display?: DisplayPaintBuffers, active?: Float32Array): PaintedCloud {
  const {vertexData: source, fields, topic} = frame;
  const {tint, size, palette = "turbo"} = options;
  const result: PaintedCloud = {vertexData: source, size};
  if (options.original) return {vertexData:frame.markerSource ?? source, size};
  if (!source.length || (frame.marker && options.mode !== "field")) return result;
  const auto = !options.mode || options.mode === "auto";
  const mode = auto ? frame.mode : options.mode;
  const field = auto ? frame.colorField : options.field || "z";
  const copy = () => display ? display.copy(source,active) : source.slice();
  let data = source;
  if (mode === "flat") {
    data = copy();
    for (let j = 0; j < data.length; j += 7) {
      data[j+3] = tint.r; data[j+4] = tint.g; data[j+5] = tint.b;
    }
  } else if (mode === "field" && field) {
    const read = scalar(frame, field);
    const useOriginal = frame.mode === mode && frame.colorField === field && palette === "turbo" &&
      options.min === undefined && options.max === undefined && frame.range;
    const range = useOriginal || (read && fieldRange(read, source.length / 7, options));
    result.legend = {topic, field, palette, range};
    if (read && range && !useOriginal) {
      const table = tables[palette], scale = 255 / (range[1] - range[0]);
      data = copy();
      for (let j = 0; j < data.length; j += 7) {
        const value = read(j / 7);
        if (!Number.isFinite(value)) continue;
        const k = Math.floor(Math.max(0, Math.min(255, (value - range[0]) * scale))) * 3;
        data[j+3] = table[k]; data[j+4] = table[k+1]; data[j+5] = table[k+2];
      }
    }
  } else if (!fields && (mode === "packed" || mode === "rgba-separate")) {
    result.legend = {topic, field:mode === "packed" ? "rgb/rgba" : "red, green, blue", palette};
  } else if (fields && mode !== frame.mode && (mode === "packed" || mode === "rgba-separate")) {
    const find = (name: string) => fields.fields.find(f => f.name === name);
    const packed = find("rgb") ?? find("rgba");
    const channels = ["red","green","blue","alpha"].map(find);
    if (mode === "packed" && packed && [5,6].includes(packed.type)) {
      data = copy();
      for (let j = 0; j < data.length; j += 7) {
        const v = fields.view.getUint32(fields.base(j / 7) + packed.offset, fields.littleEndian ?? true);
        data[j+3] = ((v >> 16) & 255)/255; data[j+4] = ((v >> 8) & 255)/255; data[j+5] = (v & 255)/255;
        data[j+6] = packed.name === "rgba" ? (v >>> 24) / 255 : 1;
      }
    } else if (mode === "rgba-separate" && channels.slice(0,3).every(Boolean)) {
      data = copy();
      for (let j = 0; j < data.length; j += 7) {
        const base = fields.base(j / 7);
        for (let c = 0; c < 4; c++) {
          const f = channels[c];
          data[j+3+c] = f ? normalizeChannel(readNumeric(fields.view, base + f.offset, f.type, fields.littleEndian), f.type) : 1;
        }
      }
    } else result.legend = {topic, field: mode === "packed" ? "rgb/rgba" : "red, green, blue", palette};
  }
  if (!frame.marker && tint.a !== 1) {
    if (data === source) data = copy();
    for (let i = 6; i < data.length; i += 7) data[i] *= tint.a;
  }
  return {...result, vertexData:data};
}
