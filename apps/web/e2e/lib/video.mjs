/**
 * 「视频出画面了」的判定，给 e2e 共用。
 *
 * VideoPanel 只在画帧的时候把画布设成帧的显示尺寸；没画过帧的画布还是浏览器默认的 300×150。
 * 所以「画布尺寸不是 300×150」就等于「画过至少一帧」——不认具体的帧尺寸，
 * 以前各处写死的 832 是一份真实录制的帧宽，换个样例就全挂。
 */

/** 在页面里执行：按面板类型与已绘制帧的 PTS 统计相机画布。函数源码会被序列化，不能引用模块作用域。 */
export function countShownVideoCanvases() {
  return [...document.querySelectorAll('[data-panel-type="video"] [data-xv-video] canvas[data-pts-us]')]
    .filter(canvas => canvas.width !== 300 || canvas.height !== 150).length;
}

/** 在页面里执行：至少 n 块相机画布出了画面。 */
export function atLeastShownVideoCanvases(n) {
  return [...document.querySelectorAll('[data-panel-type="video"] [data-xv-video] canvas[data-pts-us]')]
    .filter(canvas => canvas.width !== 300 || canvas.height !== 150).length >= n;
}

export const shownVideoCanvases = (page) => page.evaluate(countShownVideoCanvases);

/**
 * 等到至少 n 块相机画布出了画面。等到返回 true，超时返回 false（不抛：由调用方的断言说话）。
 * 不传 n 时按页面里相机面板的数量算（全都出画面）。
 */
export const waitForVideos = (page, n, timeout = 120_000) =>
  page
    .waitForFunction(
      (want) => {
        const tiles = [...document.querySelectorAll('[data-panel-type="video"]')];
        const need = want > 0 ? want : tiles.length;
        return need > 0 && tiles.filter(t => {
          const canvas = t.querySelector("[data-xv-video] canvas[data-pts-us]");
          return canvas && (canvas.width !== 300 || canvas.height !== 150);
        }).length >= need;
      },
      n ?? 0,
      { timeout },
    )
    .then(() => true, () => false);
