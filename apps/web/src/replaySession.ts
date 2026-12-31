import { DecodePressure } from "./decodeWindow.ts";
import type { FrameSource, VideoFramePacket } from "./frame-source";
import type { MosaicNode } from "./dock/types";

export function visibleLeaves(tree: MosaicNode<string> | null): string[] {
  if (!tree) return [];
  if (typeof tree === "string") return [tree];
  if (tree.type === "tabs") return tree.tabs.length ? [tree.tabs[tree.activeTabIndex] ?? tree.tabs[0]] : [];
  return tree.children.flatMap(visibleLeaves);
}

// EncodedVideoChunk is immutable and decode() does not consume it. Keep only
// inputs already read for short, dense recordings. No decoded surfaces or
// additional reads. A long recording still uses the sliding packet window.
export class LoopChunks {
  private readonly lanes = new Map<symbol, {bytes:number; chunks:Map<number,EncodedVideoChunk>}>();
  private bytes = 0;
  private count = 0;

  get(view: symbol, index: number, ptsUs: number) {
    const chunk = this.lanes.get(view)?.chunks.get(index);
    return chunk?.timestamp === ptsUs ? chunk : undefined;
  }

  put(view: symbol, index: number, chunk: EncodedVideoChunk) {
    const size = chunk.byteLength;
    const lane = this.lanes.get(view) ?? {bytes:0, chunks:new Map<number,EncodedVideoChunk>()};
    if (!(size > 0) || lane.chunks.has(index) || this.count >= 2048 ||
        lane.bytes + size > 8 * 1024 * 1024 || this.bytes + size > 40 * 1024 * 1024) return;
    this.lanes.set(view, lane);
    lane.chunks.set(index, chunk);
    lane.bytes += size;
    this.bytes += size;
    this.count++;
  }

  release(view: symbol) {
    const lane = this.lanes.get(view);
    if (!lane) return;
    this.bytes -= lane.bytes;
    this.count -= lane.chunks.size;
    this.lanes.delete(view);
  }
}

// A source owns one startup queue. A broken camera must not starve historical data.
export class ReplaySession {
  readonly chunks = new LoopChunks();
  readonly pressure = new DecodePressure();
  private tracks = new Map<number, TrackViews>();
  private wrap?: FramePresentation;
  private startup?: FramePresentation;
  private clockTime?: number;
  alignedPtsNs?: number;
  get waitingForSibling() {
    const pts = this.alignedPtsNs;
    return pts !== undefined && !!this.ticks.get(pts)?.almostReady;
  }
  private ticks = new Map<number,FramePresentation>();
  private late?: FramePresentation;

  // The target can move from the codec to a sibling batch between successive
  // drain checks. Neither transition is a paint or starts another grace period.
  awaitingPresentation(view: symbol, track: TrackViews, ptsUs: number, until: number, now = performance.now()) {
    return now < until && (track.batch?.holding(track, ptsUs) ||
      this.pressure.awaitingTarget(view, ptsUs, now) || this.pressure.backedUp(view, now));
  }

  // All listeners of a clock tick run before decoder microtasks. Only group
  // identical source PTS, never a nearby asynchronous exposure. A slow lane
  // cannot hold the next clock sample.
  joinTick(track: TrackViews, clock: number, ptsNs: number, current: () => boolean) {
    if (this.clockTime !== clock) this.releaseTicks(ptsNs);
    if (!track.active || track.batch) return;
    this.clockTime = clock;
    let tick = this.ticks.get(ptsNs);
    if (!tick) {
      tick = new FramePresentation({}, current, () => {
        if (this.late === tick) this.late = undefined;
        else this.ticks.delete(ptsNs);
      }, 12, Math.trunc(ptsNs/1000));
      this.ticks.set(ptsNs,tick);
    }
    tick.join(track);
    if (tick.size >= 6) this.alignedPtsNs = ptsNs;
  }

  releaseTicks(nextPtsNs?: number) {
    this.late?.finish(true);
    for (const [pts, tick] of this.ticks) {
      // Keep the exact cohort for stragglers across one adjacent exposure.
      // Both exposures share the surface budget and the earlier deadline.
      const delta = nextPtsNs === undefined ? 0 : nextPtsNs - pts;
      if (pts === this.alignedPtsNs && delta >= 30e6 && delta <= 41e6 && tick.handover(this.pressure)) {
        this.ticks.delete(pts);
        this.late = tick;
      } else tick.finish(true);
    }
    this.clockTime = undefined;
    this.alignedPtsNs = undefined;
  }

  // Register after the mount effects have joined their tracks, before the
  // first packet read. Two views of one track still have just one decoder.
  joinStartup(track: TrackViews) {
    if (!track.active || track.displayedPts !== undefined || track.batch) return false;
    for (const other of this.tracks.values()) {
      if (other === track || !other.active) continue;
      // Nine independent range reads can span several network round trips.
      // Start the limit with the first decoded frame and release on Play.
      this.startup ??= new FramePresentation({}, () => true, () => { this.startup = undefined; }, 400);
      this.startup.join(track);
      return true;
    }
    return false;
  }

  cancelStartup(track: TrackViews) {
    if (!this.startup || track.batch !== this.startup) return false;
    this.startup.remove(track, true);
    return true;
  }

  releaseStartup() { this.startup?.finish(true); }

  // One speculative queue per source. Never hold a VideoFrame here. The
  // owner borrows its live head only when the browser grants idle time.
  private uploads = new Map<symbol, (remaining: number) => void>();
  private idle?: number;
  queueUpload(view: symbol, stage: (remaining: number) => void) {
    if (typeof requestIdleCallback !== "function") return;
    this.uploads.set(view, stage);
    this.schedule();
  }
  cancelUpload(view: symbol) {
    this.uploads.delete(view);
    if (!this.uploads.size && this.idle !== undefined) {
      cancelIdleCallback(this.idle);
      this.idle = undefined;
    }
  }
  private schedule() {
    if (this.idle !== undefined || !this.uploads.size) return;
    this.idle = requestIdleCallback(deadline => {
      try {
        // Re-check the browser budget after each synchronous texture copy.
        // Yield to input and pending decodes even on a long idle deadline.
        let count = Math.min(3, this.uploads.size);
        for (const [view, stage] of this.uploads) {
          const remaining = deadline.timeRemaining();
          if (remaining < 1 || !count--) break;
          this.uploads.delete(view);
          stage(remaining);
        }
      } finally {
        this.idle = undefined;
        this.schedule();
      }
    });
  }

  // Register synchronously during the shared tick. Actual decoder work runs
  // after every subscriber has seen the same LoopWindow object.
  joinLoop(track: TrackViews, tick: object, current: () => boolean) {
    if (this.wrap?.tick !== tick) {
      this.wrap?.finish(false);
      this.wrap = new FramePresentation(tick, current, () => { this.wrap = undefined; }, 220);
    }
    this.wrap.join(track);
  }
  private prefixes?: {pending: number; ready: Promise<void>; release(): void};

  // Only a speculative read waits for sibling cameras. Never delay demand
  // reads, the decoder or the clock. A failed or stalled track cannot hold
  // the shared network window open past the startup grace interval.
  beginPrefix() {
    if (!this.prefixes) {
      let resolve!: () => void;
      const ready = new Promise<void>(r => { resolve = r; });
      const release = () => {
        clearTimeout(timer);
        if (this.prefixes?.ready === ready) this.prefixes = undefined;
        resolve();
      };
      const timer = setTimeout(release, 120);
      this.prefixes = {pending:0, ready, release};
    }
    const batch = this.prefixes;
    batch.pending++;
    let done = false;
    return () => {
      if (!done && --batch.pending === 0) batch.release();
      done = true;
      return batch.ready;
    };
  }

  track(id: number) {
    let views = this.tracks.get(id);
    if (!views) this.tracks.set(id, views = new TrackViews());
    return views;
  }
  // The loop may start in the middle of a GOP. Only subscriptions on this
  // frame source count. A preview wall must not wake all original tracks.
  warmLoop(source: Pick<FrameSource, "warmVideo">, index: () => Record<number, number>) {
    if (!source.warmVideo) return;
    let frames: Record<number, number> | undefined;
    for (const [id, views] of this.tracks) {
      if (!views.active) continue;
      frames ??= index();
      const frame = frames[id];
      if (Number.isSafeInteger(frame) && frame >= 0)
        void source.warmVideo(frame).catch(() => { /* retry on demand */ });
    }
  }
  private shown = new Set<number>();
  private listeners = new Set<() => void>();
  presented(track: number) {
    if (this.shown.has(track)) return;
    this.shown.add(track);
    for (const check of this.listeners) check();
  }
  afterFirstFrames(ids: number[], resume: () => void) {
    const cancel = () => {
      clearTimeout(timer);
      this.listeners.delete(check);
    };
    const finish = () => { cancel(); resume(); };
    const check = () => { if (ids.every(id => this.shown.has(id))) finish(); };
    const timer = setTimeout(finish, 1500);
    this.listeners.add(check);
    check();
    return cancel;
  }
}
const sessions = new WeakMap<FrameSource, ReplaySession>();
export function sessionFor(source: FrameSource) {
  let session = sessions.get(source);
  if (!session) sessions.set(source, session = new ReplaySession());
  return session;
}

// Only views driven by the same source, track and workspace clock can share.
// A single retained frame allows late subscribers to join even while paused.
interface Output {
  receive(frame: VideoFrame, origin?: object): void;
  // Synchronous sinks may read the retained frame until this call returns.
  // Other consumers keep the original transfer-of-ownership contract.
  borrow?(frame: VideoFrame): boolean;
  promote(): void;
  error(message: string): void;
}
// Coordinate cold starts and the first presentation after a natural wrap. Hold
// ownership of the frames, not the decoders or the clock. Release in order,
// including any deltas that arrived while a sibling was still decoding.
class FramePresentation {
  private queues = new Map<TrackViews, {frame:VideoFrame; codec?:string}[]>();
  private waiting = 0;
  private bytes = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private trailing = false;
  private inFlight = false;
  readonly tick: object;
  private readonly current: () => boolean;
  private readonly done: () => void;
  private readonly waitMs: number;
  private readonly expectedUs?: number;
  constructor(tick: object, current: () => boolean, done: () => void, waitMs: number, expectedUs?: number) {
    this.tick = tick;
    this.current = current;
    this.done = done;
    this.waitMs = waitMs;
    this.expectedUs = expectedUs;
  }

  get size() { return this.queues.size; }
  get almostReady() { return this.size >= 6 && this.waiting > 0 && this.waiting <= 2; }

  handover(pressure: DecodePressure) {
    if (this.size < 6 || !this.current()) return false;
    this.trailing = true;
    this.inFlight = this.expectedUs !== undefined && pressure.cohortInFlight(this.expectedUs);
    for (const track of this.queues.keys()) {
      track.batch = undefined;
      track.prior = this;
    }
    // Keep a partial batch's original 40 ms deadline. With no frame yet
    // the short timer starts on the first output, not on the clock tick.
    // Another tick, a newer cohort nearing completion or teardown ends it sooner.
    return true;
  }

  holding(track: TrackViews, ptsUs = this.expectedUs) {
    return this.expectedUs === ptsUs && !!this.queues.get(track)?.length && this.current();
  }

  // A fast lane alone need not break up an almost complete exposure.
  // Only overlap exact adjacent cohorts of the same cameras. No new timer:
  // the previous exposure keeps its original deadline and cannot hold
  // publication once the new exposure also has at most two cameras left.
  canOverlap(prior: FramePresentation, ptsUs: number) {
    if ((!prior.almostReady && !prior.inFlight) || this.size !== prior.size ||
        this.expectedUs !== ptsUs || this.waiting <= 2) return false;
    for (const track of this.queues.keys()) if (track.prior !== prior) return false;
    return true;
  }

  precedes(ptsUs: number) { return this.expectedUs !== undefined && this.expectedUs < ptsUs; }

  join(track: TrackViews) {
    if (this.queues.has(track)) return;
    this.queues.set(track, []);
    this.waiting++;
    track.batch = this;
  }

  accept(track: TrackViews, frame: VideoFrame, codec?: string) {
    if (!this.current()) {
      this.finish(false);
      return false;
    }
    if (this.expectedUs !== undefined && frame.timestamp !== this.expectedUs) return false;
    const queue = this.queues.get(track)!;
    if (!queue.length) this.waiting--;
    queue.push({frame,codec});
    // Count retained decoder surfaces, not the RGBA render target. I420
    // uses 1.5 bytes per coded pixel. Round to 2 for padding, and retain
    // the conservative RGBA estimate for unknown or opaque surfaces.
    const area = Math.max(frame.displayWidth * frame.displayHeight,
      (frame.codedWidth || 0) * (frame.codedHeight || 0));
    this.bytes += area * (frame.format === "I420" ? 2 : 4);
    const budget = 144 * 1024 * 1024;
    if (track.prior && track.prior !== this &&
        (this.almostReady || this.bytes + track.prior.bytes >= budget)) track.prior.finish(true);
    // A missing camera must never stall a whole lap. Don't build another
    // decode window or pin a large set of high-resolution surfaces.
    // At 15 Hz the third output can arrive only 133 ms into the 220 ms
    // handoff. Allow a delayed sibling one more frame within the same
    // session-wide memory and time limits.
    const newerBytes = this.trailing ? track.batch?.bytes ?? 0 : 0;
    if (!this.waiting || queue.length >= 4 || this.bytes + newerBytes >= budget) this.finish(true);
    // Most batches finish in the current turn.
    else if (this.timer === undefined) {
      // A completely late cohort gets up to one additional display turn
      // only if several of its exact inputs were in flight at handover.
      const dense = this.expectedUs !== undefined && this.size >= 6;
      const timeout = dense && !this.trailing ? 40 : this.inFlight ? 24 : this.waitMs;
      this.timer = setTimeout(() => this.finish(true), timeout);
    }
    return true;
  }

  remove(track: TrackViews, deferReady = false) {
    const queue = this.queues.get(track)!;
    if (track.prior === this) track.prior = undefined;
    else track.batch = undefined;
    this.queues.delete(track);
    if (!queue.length) this.waiting--;
    for (const {frame} of queue) frame.close();
    if (this.waiting) return;
    // A seek reaches siblings in subscription order. Let them cancel
    // their old targets in the same turn before presenting any survivors.
    if (deferReady && this.queues.size) {
      queueMicrotask(() => {
        if (!this.waiting && this.queues.size) this.finish(true);
      });
    } else this.finish(true);
  }

  finish(show: boolean) {
    clearTimeout(this.timer);
    this.done();
    for (const track of this.queues.keys()) {
      if (track.prior === this) track.prior = undefined;
      else track.batch = undefined;
    }
    for (const [track, queue] of this.queues) {
      for (const {frame,codec} of queue) {
        if (show && this.current()) track.publish(frame,codec);
        else frame.close();
      }
    }
    this.queues.clear();
  }
}

export class TrackViews {
  batch?: FramePresentation;
  prior?: FramePresentation;
  private views = new Set<Output>();
  get active() { return this.views.size > 0; }
  private latest?: VideoFrame;
  codec?: string;
  /** Borrow the paused frame without replaying a GOP or sharing ownership. */
  get displayedPts() { return this.latest?.timestamp; }
  currentFrame() { return this.latest?.clone(); }
  /** A forward resync must not repaint an older keyframe over an already displayed frame. */
  canPreviewKeyframe(keyUs: number, targetUs: number) {
    const shown = this.latest?.timestamp;
    return shown === undefined || shown < keyUs || targetUs < shown;
  }
  private failure = "";
  join(view: Output) {
    this.views.add(view);
    if (this.views.size === 1) view.promote();
    else {
      if (this.latest) view.receive(this.latest.clone());
      if (this.failure) view.error(this.failure);
    }
    return () => {
      const leader = this.views.values().next().value === view;
      if (!this.views.delete(view) || !leader) return;
      this.prior?.remove(this);
      this.batch?.remove(this);
      const next = this.views.values().next().value;
      if (next) next.promote();
      else {
        this.latest?.close();
        this.latest = undefined;
        this.codec = undefined;
        this.failure = "";
      }
    };
  }
  publish(frame: VideoFrame, codec?: string) {
    if (!this.views.size) { frame.close(); return; }
    if (this.prior?.accept(this, frame, codec)) return;
    // A catch-up dependency can be older than both active exposures. Only
    // a newer picture may end the handover. A seek invalidates the prior in
    // accept() before this comparison, so it can still display an earlier PTS.
    if (this.prior?.precedes(frame.timestamp)) {
      if (!this.batch?.canOverlap(this.prior,frame.timestamp)) this.prior.finish(true);
    } else if (this.prior && this.latest && frame.timestamp <= this.latest.timestamp) {
      frame.close();
      return;
    }
    if (this.batch?.accept(this, frame, codec)) return;
    this.latest?.close();
    this.latest = frame;
    this.codec = codec;
    this.failure = "";
    for (const view of this.views) {
      if (!view.borrow?.(frame)) view.receive(frame.clone(),frame);
    }
  }
  fail(message: string) {
    this.prior?.remove(this);
    this.batch?.remove(this);
    this.failure = message;
    for (const view of this.views) view.error(message);
  }
}

// Single consumer, decode order only. Packets belong to the current decoder,
// never the package cache. A miss (jump/loop) invalidates the rest of the run.
export class PacketWindow {
  private first = -1;
  private packets: VideoFramePacket[] = [];
  private loading?: {first: number; batch: Promise<VideoFramePacket[]>};

  // If the clock advances during a worker round trip, the next request can
  // still consume the same compressed run. Only its owner may detach bytes.
  pending(first: number) {
    return this.loading?.first === first ? this.loading.batch : undefined;
  }

  start(first: number, read: () => Promise<VideoFramePacket[]>, append = false) {
    const current = this.pending(first);
    if (current) return current;
    const batch = read();
    this.loading = {first, batch};
    const finish = () => {
      if (this.loading?.batch === batch) this.loading = undefined;
    };
    // A continuation may arrive before the first playback tick. Append
    // only to its own contiguous run, under the same byte and packet caps.
    void batch.then(list => {
      if (append && this.loading?.batch === batch && first === this.first + this.packets.length)
        this.fill(this.first, this.packets.concat(list));
      finish();
    }, finish);
    return batch;
  }

  clear() {
    this.loading = undefined;
    this.first = -1;
    this.packets = [];
  }

  fill(first: number, packets: VideoFramePacket[]) {
    const tail = this.loading;
    this.clear();
    let bytes = 0;
    this.first = first;
    for (const packet of packets) {
      bytes += packet.bytes.byteLength;
      if (bytes > 1024 * 1024 || this.packets.length >= 7) break;
      this.packets.push(packet);
    }
    if (tail?.first === first + this.packets.length && tail.first > first) this.loading = tail;
  }

  take(index: number) {
    if (!this.packets.length) return;
    if (index !== this.first) {
      this.clear();
      return;
    }
    this.first++;
    return this.packets.shift();
  }
}
