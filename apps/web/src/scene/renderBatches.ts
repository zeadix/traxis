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

type GroundGrid = {vertexData: Float32Array; widths: Float32Array; axisStart: number};

/** Ground lines have z=0 and are drawn as antialiased quads. Reject only
 * segments whose endpoints are outside the same expanded clip plane. Keep
 * the original vertices for every crossing, including near-plane crossings,
 * so the shader still interpolates the original opacity and line width. */
export function createVisibleGrid() {
  let source: GroundGrid | undefined;
  let visible: GroundGrid | undefined;
  let width = 0, height = 0;
  const matrix = new Float32Array(16);
  return (grid: GroundGrid, mvp: Float32Array, w: number, h: number) => {
    // Changes to the scene's far plane don't move the ground in screen space.
    if (visible && grid === source && w === width && h === height &&
        mvp.every((v, i) => i % 4 === 2 || v === matrix[i])) return visible;
    source = grid;
    matrix.set(mvp);
    width = w;
    height = h;
    // The widest ground line is 0.8 CSS px, with an extra pixel on each side.
    const sx = 1 + 4 / w, sy = 1 + 4 / h;
    const {vertexData: data, widths, axisStart} = grid;
    const code = (i: number) => {
      const x = data[i], y = data[i + 1];
      const cx = x * mvp[0] + y * mvp[4] + mvp[12];
      const cy = x * mvp[1] + y * mvp[5] + mvp[13];
      const cw = x * mvp[3] + y * mvp[7] + mvp[15];
      // Guard against float32 cancellation when the map origin is far away.
      const eps = 1e-5 * (1 + Math.abs(x) + Math.abs(y) + Math.abs(mvp[15]));
      const dx = (cw + eps) * sx + eps, dy = (cw + eps) * sy + eps;
      return (cw + eps < 0.05 ? 1 : 0) | (cx > dx ? 2 : 0) | (cx < -dx ? 4 : 0)
        | (cy > dy ? 8 : 0) | (cy < -dy ? 16 : 0);
    };
    const vertices = new Float32Array(data.length);
    const strokes = new Float32Array(widths.length);
    let n = 0;
    for (let i = 0; i < axisStart * 7; i += 14) {
      if ((data[i + 6] === 0 && data[i + 13] === 0) || (code(i) & code(i + 7))) continue;
      for (let j = 0; j < 14; ++j) vertices[n * 14 + j] = data[i + j];
      strokes[n++] = widths[i / 14];
    }
    // The world axes have different depth and width settings and remain intact.
    const axes = data.subarray(axisStart * 7);
    vertices.set(axes, n * 14);
    visible = {vertexData: vertices.subarray(0, n * 14 + axes.length), widths: strokes.subarray(0, n), axisStart: n * 2};
    return visible;
  };
}
