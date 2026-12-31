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

/** GPU swap chains may discard the back buffer after presentation. Inspect the composited frame. */
export async function displayedPixels(canvas, { digest = false } = {}) {
  const png = await canvas.screenshot({
    animations: "disabled",
    style: "[data-camera] header, [data-xv-video] > :not(canvas) { visibility: hidden !important; }",
  });
  return canvas.evaluate(async (el, {data,digest}) => {
    const bitmap = await createImageBitmap(new Blob([data], {type:"image/png"}));
    try {
      const ctx = new OffscreenCanvas(el.width, el.height).getContext("2d");
      ctx.drawImage(bitmap, 0, 0, el.width, el.height);
      const pixels = new Uint32Array(ctx.getImageData(0, 0, el.width, el.height).data.buffer);
      let nonZero = 0;
      for (const pixel of pixels) if (pixel & 0xffffff) nonZero++;
      const result = {width:el.width, height:el.height, pts:el.dataset.ptsUs, nonZero, colors:new Set(pixels).size};
      if (digest) {
        // Use the full composited image, without resampling or PNG metadata.
        const full = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
        full.drawImage(bitmap, 0, 0);
        const rgba = full.getImageData(0, 0, bitmap.width, bitmap.height).data;
        result.sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", rgba)),
          byte => byte.toString(16).padStart(2,"0")).join("");
      }
      return result;
    } finally {
      bitmap.close();
    }
  }, {data:new Uint8Array(png),digest});
}
