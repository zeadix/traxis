import type { SceneBuffers } from "./renderer";

/** Split once per immutable triangle stream. The environment stays at the front,
 * then depth-writing geometry, then translucent surfaces in source order. */
export function createTriangleBatches() {
  let previous: SceneBuffers["triangles"] | undefined;
  let batches: { data: Float32Array; opaqueEnd: number } | undefined;
  return (triangles: SceneBuffers["triangles"]) => {
    if (batches && triangles === previous) return batches;
    const { vertexData, vertexCount, transparent, transparentCount } = triangles;
    const opaqueEnd = vertexCount - transparentCount;
    previous = triangles;
    if (!transparentCount || transparent.indexOf(1) === opaqueEnd) {
      batches = {data: vertexData, opaqueEnd};
      return batches;
    }
    const data = new Float32Array(vertexData.length);
    let opaque = 0;
    let translucent = opaqueEnd;
    for (let i = 0; i < vertexCount; ) {
      const start = i;
      const flag = transparent[i];
      do { i += 3; } while (i < vertexCount && transparent[i] === flag);
      data.set(vertexData.subarray(start * 7, i * 7), (flag ? translucent : opaque) * 7);
      if (flag) translucent += i - start;
      else opaque += i - start;
    }
    batches = {data, opaqueEnd};
    return batches;
  };
}

/** Overlay segments can be appended after topic line widths were resolved. */
export function createLineWidths() {
  let previous: Float32Array | undefined;
  let extended: Float32Array | undefined;
  return ({widths, vertexCount}: SceneBuffers["lines"]) => {
    if (!widths?.length) return undefined;
    const count = vertexCount / 2;
    if (widths.length === count) return widths;
    if (widths === previous && extended?.length === count) return extended;
    extended = new Float32Array(count).fill(1);
    extended.set(widths.subarray(0, count));
    previous = widths;
    return extended;
  };
}
