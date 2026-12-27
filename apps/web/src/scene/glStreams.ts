/** Context-local VBO ownership. Every upload also leaves its buffer bound,
 * including on a cache hit before a vertexAttribPointer call. A typed view
 * identifies an immutable packet, not its possibly reused backing storage. */
export function createGlStreams(gl: WebGL2RenderingContext) {
  const owned = new Set<WebGLBuffer>();
  const last = new Map<WebGLBuffer, {data: WeakRef<Float32Array>; first: number; length: number}>();
  function create() {
    const vbo = gl.createBuffer();
    if (!vbo) throw Error("WebGL2 buffer allocation failed");
    owned.add(vbo);
    return vbo;
  }
  function upload(vbo: WebGLBuffer, data: Float32Array, first = 0, length = data.length - first) {
    if (!length) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    const prev = last.get(vbo);
    if (prev?.data.deref() === data && prev.first === first && prev.length === length) return;
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW, first, length);
    last.set(vbo, {data: new WeakRef(data), first, length});
  }
  function empty(vbo: WebGLBuffer) {
    if (!last.delete(vbo)) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, 0, gl.DYNAMIC_DRAW);
  }
  function destroy() {
    for (const vbo of owned) gl.deleteBuffer(vbo);
    owned.clear();
    last.clear();
  }
  return {create, upload, empty, destroy};
}
