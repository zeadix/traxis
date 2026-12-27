import type { ChannelLike } from "../panels/registry";
import type { Signals } from "./types";
import { previousNs } from "../robot/robotData.ts";
import type { Packet, Batch, Stamp } from "./historyBatch";
import { historyQueue, type HistoryQueue } from "./historyQueue.ts";

const RANGE_NS = 10e9;
const MAX_POINTS = 1200;
type Options = {
  t0: number; channels: ChannelLike[]; settings: Signals; primary: number | null; maxAge: number;
  read: (channel: ChannelLike, ns: number) => Packet | undefined;
  publish: (points: Stamp[], full: boolean) => void;
};

/** Keep fetching a short forward movement instead of restarting a ten-second
 * history scan at every playhead tick. Reverse seeks invalidate it immediately. */
export function createHistoryReader(options: Options, queue: HistoryQueue = historyQueue) {
  const { t0, channels, settings, primary, maxAge, read, publish } = options;
  const release = queue.retain();
  let previous: Stamp[] = [];
  let desired = -1, running = -1;
  let frame = 0, epoch = 0;
  let cancel: (() => void) | undefined;
  let closed = false;

  function invalidate() {
    epoch++;
    cancel?.();
    cancel = undefined;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    running = -1;
  }
  function begin(at: number) {
    const current = ++epoch;
    running = at;
    const start = Math.max(t0, at - RANGE_NS);
    const backwards: Stamp[] = [];
    const active = channels.map(channel => read(channel, at));
    const collect = () => {
      frame = 0;
      if (current !== epoch) return;
      const deadline = performance.now() + 3;
      const frames: Batch["frames"] = [];
      const counted = new Set<Packet>();
      let bytes = 0, finished = false, reuse = false;
      do {
        let ns = -1;
        for (const packet of active) if (packet && packet.ns > ns) ns = packet.ns;
        if (ns < start || ns < 0) { finished = true; break; }
        if (previous.at(-1)?.ns === ns) { finished = reuse = true; break; }
        const packets: Packet[] = [];
        for (let i = 0; i < active.length; i++) {
          const packet = active[i];
          if (!packet) continue;
          if (ns - packet.ns <= maxAge) {
            packets.push(packet);
            if (!counted.has(packet)) {
              counted.add(packet);
              bytes += packet.type === "json" ? packet.bytes.byteLength :
                packet.type === "decoded" ? 0 : packet.text.length * 2;
            }
          }
          if (packet.ns === ns) {
            const next = read(channels[i], previousNs(ns));
            active[i] = next && next.ns < ns ? next : undefined;
          }
        }
        frames.push({ ns, packets });
        if (backwards.length + frames.length >= MAX_POINTS) { finished = true; break; }
      } while (frames.length < 96 && bytes < 512 * 1024 && performance.now() < deadline);

      const accept = (points: Stamp[]) => {
        if (current !== epoch) return;
        cancel = undefined;
        backwards.push(...points);
        if (reuse) {
          for (let i = previous.length - 1; i >= 0 && previous[i].ns >= start && backwards.length < MAX_POINTS; i--) {
            backwards.push(previous[i]);
          }
        }
        if (!finished) {
          // Keep a complete prior trace in view until the replacement is ready.
          if (!previous.length || previous.at(-1)!.ns < start || previous[0].ns > at) {
            publish(backwards.slice().reverse(), false);
          }
          frame = requestAnimationFrame(collect);
          return;
        }
        running = -1;
        const next = backwards.reverse();
        if (!next.length || next.length !== previous.length || next[0] !== previous[0] || next.at(-1) !== previous.at(-1)) {
          previous = next;
          publish(next, true);
        }
        if (desired !== at) begin(desired);
      };
      if (!frames.length) return accept([]);
      cancel = queue.run({ frames, settings, primary, t0, maxAge }, accept);
    };
    collect();
  }

  return {
    seek(at: number) {
      if (closed || !Number.isFinite(at)) return;
      if (running >= 0 && (at < desired || at - desired > 0.5e9)) invalidate();
      desired = at;
      if (running < 0) begin(at);
    },
    dispose() {
      if (closed) return;
      closed = true;
      invalidate();
      previous = [];
      release();
    },
  };
}
