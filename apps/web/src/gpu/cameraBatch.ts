/** Group visible still images requested for the same playback tick. Only
 * nearly simultaneous sensor samples can wait for one another. The timeout
 * starts with the first decoded frame, never on the underlying player. */
type Slot = { paint?: () => void };
type Batch = { tick: number; epoch: number; min: number; max: number; slots: Set<Slot>; timer?: ReturnType<typeof setTimeout> };
const pools = new WeakMap<object, Set<Batch>>();
export function joinCameraBatch(source: object, tick: number, stamp: number, epoch: number) {
  let pool = pools.get(source);
  if (!pool) pools.set(source, pool = new Set());
  let batch: Batch | undefined;
  for (const candidate of pool) {
    if (candidate.tick === tick && candidate.epoch === epoch &&
        Math.max(candidate.max,stamp) - Math.min(candidate.min,stamp) <= 1_000_000) {
      batch = candidate;
      break;
    }
  }
  if (!batch) {
    batch = { tick, epoch, min: stamp, max: stamp, slots: new Set() };
    pool.add(batch);
  }
  const group = batch;
  const slot: Slot = {};
  group.slots.add(slot);
  group.min = Math.min(group.min,stamp);
  group.max = Math.max(group.max,stamp);
  function flush() {
    clearTimeout(group.timer);
    pool!.delete(group);
    const ready = [...group.slots];
    group.slots.clear();
    for (const item of ready) item.paint?.();
  }
  function drain() {
    for (const item of group.slots) if (!item.paint) return;
    flush();
  }
  return {
    ready(paint: () => void) {
      if (!group.slots.has(slot)) return paint(); // late after the deadline
      slot.paint = paint;
      if (!group.timer) group.timer = setTimeout(flush, 6);
      drain();
    },
    cancel() {
      if (group.slots.delete(slot)) drain();
    },
  };
}
