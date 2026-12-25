/**
 * The public drive fixture starts all four 15 Hz streams at the same time.
 * Measure canvas PTS rather than counting bytes or waiting for network idle.
 * Runs in the page with playback paused at the start of the recording.
 */
export async function seekDrive(frame) {
  const canvas = document.querySelector("canvas.xv-timeline");
  const rect = canvas.getBoundingClientRect();
  const tracks = [...document.querySelectorAll("[data-xv-video] canvas[data-pts-us]")];
  if (tracks.length !== 4) throw new Error("Expected four decoded cameras before seeking");
  const duration = parseFloat(document.querySelector(".xv-player__dur").textContent.replace("/", ""));
  const target = frame / 15;
  const expected = tracks.map((c) => Number(c.dataset.ptsUs) + Math.round(target * 1e6));
  const times = [null, null, null, null];
  const start = performance.now();
  // Click inside the frame interval so rounding a coordinate cannot hit the previous frame.
  canvas.dispatchEvent(
    new PointerEvent("pointerdown", {
      clientX: rect.left + (rect.width * (target + 0.02)) / duration,
      clientY: rect.top + rect.height / 2,
      bubbles: true,
    }),
  );
  while (performance.now() - start < 5000) {
    await new Promise(requestAnimationFrame);
    for (const [i, c] of tracks.entries()) {
      if (Math.abs(Number(c.dataset.ptsUs) - expected[i]) <= 1) times[i] ??= Math.round(performance.now() - start);
    }
    if (times.every((ms) => ms !== null))
      return { frame, firstMs: Math.min(...times), allMs: Math.max(...times), times };
  }
  throw new Error(
    "Seek missed expected PTS. " +
      JSON.stringify({
        expected,
        head: document.querySelector(".xv-player__time")?.textContent,
        rect,
        tracks: tracks.map((c) => [c.isConnected, c.dataset.ptsUs]),
        actual: [...document.querySelectorAll("[data-xv-video] canvas")].map((c) => c.dataset.ptsUs),
      }),
  );
}
