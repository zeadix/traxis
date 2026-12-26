// Run inside Playwright on the nine-camera synthetic drive, paused at t=0.
// Check the actual displayed PTS after a burst of real timeline pointer events.
export async function seekBurst() {
  const selector = "[data-camera] [data-xv-video] canvas[data-pts-us]";
  const views = () => Array.from(document.querySelectorAll(selector));
  const start = views();
  const bases = start.map(c => Number(c.dataset.ptsUs));
  const duration = parseFloat(document.querySelector(".xv-player__dur").textContent.replace("/",""));
  if (start.length!==9 || new Set(bases).size!==1 || duration<13)
    throw Error("Expected a paused nine-camera synthetic drive longer than 13 seconds");
  const frames = [172,19,90,55,128,2,130,38,99,61,173,14,140,75,7,111,29,180,41,79];
  const target = bases[0] + Math.round(frames.at(-1) * 1e6 / 15);
  const timeline = document.querySelector("canvas.xv-timeline");
  const begun = performance.now();
  const clicks = [];
  for (const frame of frames) {
    if (clicks.length) await new Promise(resolve => setTimeout(resolve,45));
    const r = timeline.getBoundingClientRect();
    clicks.push(performance.now());
    timeline.dispatchEvent(new PointerEvent("pointerdown", {
      bubbles:true, clientX:r.left + r.width * (frame / 15 + .025) / duration, clientY:r.top + r.height / 2,
    }));
  }
  const last = clicks.at(-1);
  const times = Array(9).fill(null);
  const errors = () => views().map(c => Math.round(Number(c.dataset.ptsUs)-target));
  const all = values => values.length===9 && values.every(us=>Math.abs(us)<=1);
  while (performance.now()-last<15000) {
    await new Promise(requestAnimationFrame);
    const observed = errors();
    for (const [i, us] of observed.entries()) if (Math.abs(us)<=1) times[i] ??= Math.round(performance.now()-last);
    if (!all(observed)) continue;
    const completed = Math.round(performance.now()-last);
    // Give superseded worker responses and idle decoder flushes time to arrive.
    await new Promise(resolve=>setTimeout(resolve,500));
    if (!all(errors())) throw Error("A stale camera replaced a successful final seek");
    return {
      count:frames.length, frame:frames.at(-1), burstMs:Math.round(last-begun),
      firstMs:Math.min(...times), allMs:completed, times, residualUs:errors(),
    };
  }
  throw Error("Missed target " + JSON.stringify({
    head:document.querySelector(".xv-player__time")?.textContent, actualMinusExpectedUs:errors(), times,
  }));
}
