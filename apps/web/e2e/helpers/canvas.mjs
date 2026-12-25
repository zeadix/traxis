/**
 * H4 测试助手：后端无关的画布像素读取。
 * WebGL2 画布用 readPixels（preserveDrawingBuffer 已在渲染器开启，帧外可读），
 * Canvas2D 画布用 getImageData。行序统一翻成左上起（与 2D 一致）。
 */
export function addCanvasHelper(page) {
  page.addInitScript(() => {
    window.__readCanvas = (c) => {
      const g = c.getContext("webgl2");
      if (g) {
        const d = new Uint8Array(c.width * c.height * 4);
        g.readPixels(0, 0, c.width, c.height, g.RGBA, g.UNSIGNED_BYTE, d);
        const flipped = new Uint8Array(d.length);
        const row = c.width * 4;
        for (let y = 0; y < c.height; y++) {
          flipped.set(d.subarray((c.height - 1 - y) * row, (c.height - y) * row), y * row);
        }
        return flipped;
      }
      return c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    };
  });
}
