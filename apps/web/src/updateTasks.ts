const captures = new Set<MediaRecorder>();
const listeners = new Set<() => void>();
export function subscribeCaptures(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function trackCapture(rec: MediaRecorder) {
  captures.add(rec);
  listeners.forEach(listener => listener());
  rec.addEventListener("stop", () => {
    captures.delete(rec);
    listeners.forEach(listener => listener());
  }, {once:true});
}
export function captureRunning() {
  return [...captures].some(rec=>rec.state!=="inactive");
}
