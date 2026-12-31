// Both inspectors read the timestamp of the displayed image, never decoder input.
export function frameTimeUs(el?: HTMLElement | null) {
  const raw = el?.dataset.ptsUs;
  return raw?.trim() ? Number(raw) : NaN;
}
export function offsetMs(frameUs: number, headNs: number) {
  return (frameUs * 1000 - headNs) / 1e6;
}
export function spreadMs(firstUs: number, lastUs: number, count: number) {
  return count >= 2 ? (lastUs - firstUs) / 1000 : null;
}

// Average several PTS intervals so rounded 30 fps timestamps and isolated
// duplicate samples cannot change the renderer from one frame to the next.
export function highRateTrack(pkg: {
  frame_count(track: number): number;
  frame_first(track: number): number;
  frame_pts(index: number): number;
}, track: number) {
  const intervals = Math.min(8, pkg.frame_count(track) - 1);
  if (intervals < 4) return false;
  const first = pkg.frame_first(track);
  const span = pkg.frame_pts(first + intervals) - pkg.frame_pts(first);
  return span > 0 && span <= intervals * 40_000_000;
}

// After a short decoder stall, restore the normal sensor cadence once the
// wall has sustained twelve timely display ticks. A seek, another late
// refresh or a blocked playhead starts the observation over.
export class WallRecovery {
  private ticks = 0;
  ready(deltaMs: number, advancing: boolean) {
    if (!advancing || deltaMs <= 0 || deltaMs > 34) this.ticks = 0;
    else this.ticks++;
    return this.ticks >= 12;
  }
}

// Match uniform sources exactly. Dense mixed-rate recordings use the existing
// 100 ms panel budget on the recording clock, without accumulating rAF drift.
// Under pressure leave the existing wall-clock backoff in control.
export function panelSample(elapsedNs: number, periodNs: number | undefined,
  speed: number, tracks: number, constrained: boolean) {
  if (periodNs && speed <= 1) return Math.floor(elapsedNs / periodNs);
  if (tracks >= 6 && speed === 1 && !constrained) return Math.floor(elapsedNs / 100_000_000);
}
