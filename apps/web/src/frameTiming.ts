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
