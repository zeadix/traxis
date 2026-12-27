import type {FrameXform} from "./parse";
import {CHUNK_POINTS, pointsBounds, type PointChunk} from "./pointcloud.ts";

export interface CloudGeometry {
  vertexData: Float32Array;
  /** Bounds travel with their immutable XYZ snapshot. Recoloring preserves them, cropping does not. */
  chunks?: PointChunk[];
}

function measure(vertices: Float32Array) {
  const chunks: PointChunk[] = [];
  for (let i = 0; i < vertices.length; i += CHUNK_POINTS * 7) {
    const chunk = vertices.subarray(i, i + CHUNK_POINTS * 7);
    chunks.push({start: i / 7, count: chunk.length / 7, ...pointsBounds(chunk)});
  }
  return chunks;
}

/** Transform directly from the immutable local scan. Bound the same rounded
 * coordinates that picking and the GPU will see, without a second XYZ pass. */
export function mapCloud(points: Float32Array, transform?: FrameXform) {
  if (!transform) return {vertexData: points, chunks: measure(points)};
  const {m, t} = transform;
  const [xx, xy, xz, yx, yy, yz, zx, zy, zz] = m;
  const [tx, ty, tz] = t;
  const vertexData = new Float32Array(points.length);
  // Copy the RGBA words intact, including signed zero and NaN payloads.
  const source = new Uint32Array(points.buffer, points.byteOffset, points.length);
  const target = new Uint32Array(vertexData.buffer);
  const chunks: PointChunk[] = [];
  for (let base = 0; base < points.length; base += CHUNK_POINTS * 7) {
    const end = Math.min(base + CHUNK_POINTS * 7, points.length);
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = base; i < end; i += 7) {
      const x = points[i], y = points[i+1], z = points[i+2];
      const u = Math.fround(xx*x + xy*y + xz*z + tx);
      const v = Math.fround(yx*x + yy*y + yz*z + ty);
      const w = Math.fround(zx*x + zy*y + zz*z + tz);
      vertexData[i] = u;
      vertexData[i+1] = v;
      vertexData[i+2] = w;
      target[i+3] = source[i+3];
      target[i+4] = source[i+4];
      target[i+5] = source[i+5];
      target[i+6] = source[i+6];
      if (u < minX) minX = u;
      if (u > maxX) maxX = u;
      if (v < minY) minY = v;
      if (v > maxY) maxY = v;
      if (w < minZ) minZ = w;
      if (w > maxZ) maxZ = w;
    }
    chunks.push({start: base / 7, count: (end - base) / 7, min: [minX,minY,minZ], max: [maxX,maxY,maxZ]});
  }
  return {vertexData, chunks};
}

export function joinVertices(parts: Float32Array[]) {
  if (parts.length === 1) return parts[0];
  const data = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let base = 0;
  for (const part of parts) {
    data.set(part, base);
    base += part.length;
  }
  return data;
}

/** Retain each scan's chunk boundaries and original order for LOD and picking. */
export function combinePoints(parts: CloudGeometry[]) {
  if (parts.length === 1) {
    const {vertexData, chunks} = parts[0];
    return {vertexData, vertexCount: vertexData.length / 7, chunks: chunks ?? measure(vertexData)};
  }
  const vertexData = joinVertices(parts.map(part => part.vertexData));
  const chunks: PointChunk[] = [];
  let base = 0;
  for (const part of parts) {
    for (const chunk of part.chunks ?? measure(part.vertexData)) {
      chunks.push({...chunk, start: base + chunk.start});
    }
    base += part.vertexData.length / 7;
  }
  return {vertexData, vertexCount: vertexData.length / 7, chunks};
}
