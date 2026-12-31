import type { XvpPackage } from "./wasm";

// A key larger than a sparse page can occupy the third HD slot one tick
// early. This only schedules a resident lookup. Missing or malformed size
// hints must never interfere with ordinary demand decoding.
export function largeVideoKey(index: Pick<XvpPackage, "frame_range_for_frame">, key: number) {
  try {
    const {length} = JSON.parse(index.frame_range_for_frame(key));
    return Number.isSafeInteger(length) && length >= 64 * 1024;
  } catch { return false; }
}

// Per source, count submitted chunks until WebCodecs delivers the matching
// output. decodeQueueSize alone stops counting once the codec accepts input.
// Keep only timestamps, never another reference to a chunk or VideoFrame.
export class DecodePressure {
  private lanes = new Map<symbol, {pending:Map<number,number>; slow:number; quick:number}>();
  private drains = new Map<symbol, () => void>();
  private last = -Infinity;
  private since = -Infinity;
  private until = -Infinity;
  private firstSlowAt = Infinity;

  submit(view: symbol, decoder: Pick<VideoDecoder,"decode">, chunk: EncodedVideoChunk, now = performance.now()) {
    let lane = this.lanes.get(view);
    if (!lane) this.lanes.set(view, lane = {pending:new Map(),slow:-Infinity,quick:0});
    // Bound bookkeeping even if a decoder drops malformed or reordered PTS.
    const pending = lane.pending;
    if (pending.size >= 16) pending.delete(pending.keys().next().value!);
    pending.set(chunk.timestamp, now);
    this.firstSlowAt = Math.min(this.firstSlowAt, now + 100);
    try { decoder.decode(chunk); }
    catch (error) {
      pending.delete(chunk.timestamp);
      if (!pending.size) this.reset(view);
      throw error;
    }
  }

  output(view: symbol, pts: number, now = performance.now()) {
    const lane = this.lanes.get(view);
    const sent = lane?.pending.get(pts);
    if (!lane || sent === undefined) return;
    lane.pending.delete(pts);
    lane.quick = now - sent < 42 ? Math.min(24, lane.quick + 1) : 0;
    this.drains.get(view)?.();
    if (this.lanes.size < 6 || now - sent < 150 || now - sent > 1000) return;
    lane.slow = now;
    let slow = 0, pending = 1; // include the frame that just completed
    for (const {pending:queue, slow:at} of this.lanes.values()) {
      if (now - at <= 250) slow++;
      for (const [pts, submitted] of queue) {
        if (now - submitted <= 1000) break;
        queue.delete(pts);
      }
      pending += queue.size;
    }
    // A single slow camera or one delayed main-thread turn is not enough.
    if (slow < 4 || pending < 12) return;
    if (now - this.last > 400) this.since = now;
    else if (now - this.since >= 150) this.until = now + 1500;
    this.last = now;
  }

  // Two future pictures provide 67 ms at 30 fps. Return a surface to
  // the decoder after its recent outputs fit comfortably in that budget.
  // A dense wall needs a longer quiet period to avoid all lanes dropping
  // and then rebuilding their headroom after the same scheduling hiccup.
  needsThird(view: symbol, leadUs: number) {
    // Never shrink a short time window (e.g. 60 fps or variable-rate).
    return leadUs < 90_000 || (this.lanes.get(view)?.quick ?? 0) < (this.lanes.size >= 6 ? 24 : 8);
  }

  // Opening a third slot on every camera at once can double a wall's
  // decode submissions after one slow callback. Restore depth in thirds
  // and only behind an already decoded head. An established three-slot
  // pipeline can keep refilling at one submission per exposure.
  allowThird(view: symbol, exposure: number, readyHead: boolean, expanding: boolean, now = performance.now()) {
    if (!expanding || this.lanes.size < 6) return true;
    if (!readyHead || this.backedUp(view,now,16)) return false;
    let rank = 0;
    for (const lane of this.lanes.keys()) {
      if (lane === view) return (rank + exposure) % 3 === 0;
      rank++;
    }
    return true;
  }

  // WebCodecs can accept a whole burst (decodeQueueSize === 0) before
  // delivering a single output. Only pace dense sequential catch-up, never
  // a seek, a loop IDR, or an isolated decoder. A missing/reordered output
  // must not starve the decoder of further dependencies.
  // Pace a catch-up run before a fourth dependency can pile up. A pair of
  // fresh inputs is normal priming. A pair still outstanding a frame later
  // deserves a turn on the media thread, within the same shared deadline.
  backedUp(view: symbol, now = performance.now(), periodMs = Infinity) {
    if (this.lanes.size < 6) return false;
    const pending = this.lanes.get(view)?.pending;
    if (!pending || pending.size < 2) return false;
    let active = 0, oldest = 0;
    for (const start of pending.values()) {
      const age = now - start;
      if (age > 1000) continue;
      oldest = Math.max(oldest, age);
      active++;
    }
    return active >= 3 || (active === 2 && periodMs > 0 && oldest >= Math.max(16, periodMs));
  }

  // An empty WebCodecs input queue does not mean the requested output has
  // arrived. A lone speculative input must not keep the display gate closed.
  awaitingTarget(view: symbol, ptsUs: number, now: number) {
    if (this.lanes.size < 6) return false;
    const submitted = this.lanes.get(view)?.pending.get(ptsUs);
    return submitted !== undefined && now - submitted <= 1000;
  }

  // A burst already submitted to the codec can finish across two display
  // callbacks. Missing reads and expired inputs must not earn extra time.
  cohortInFlight(ptsUs: number, now = performance.now()) {
    let active = 0;
    for (const {pending} of this.lanes.values()) {
      const sent = pending.get(ptsUs);
      if (sent !== undefined && now - sent <= 220 && ++active >= 4) return true;
    }
    return false;
  }

  waitForOutput(view: symbol, superseded: Promise<void>, ms: number) {
    this.drains.get(view)?.();
    return new Promise<void>(resolve => {
      const done = () => {
        if (this.drains.get(view) !== done) return;
        this.drains.delete(view);
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.drains.set(view, done);
      void superseded.then(done, done);
    });
  }

  // Drain excess work, then restore the normal window before allowing a
  // third speculative frame again. Never delay demand or loop preparation.
  limit(now = performance.now()) {
    return now < this.until ? 1 : now < this.until + 1500 ? 2 : 3;
  }

  // A stalled decoder cannot report slow output until the backlog drains.
  // Count outstanding requests before reserving extra speculative surfaces.
  // Demand, seek, loop priming and other sources are never blocked here.
  speculativeLimit(now = performance.now()) {
    const normal = this.limit(now);
    // Nine cameras can ask several times in the same turn. Before the
    // earliest possible slow submission no lane can contribute a stall.
    // Cancellation and output only make this lower bound conservative.
    if (normal === 1 || this.lanes.size < 6 || now < this.firstSlowAt) return normal;
    let firstSlowAt = Infinity;
    let waiting = 0, late = 0;
    for (const {pending} of this.lanes.values()) {
      if (!pending.size) continue;
      let slow = false;
      for (const time of pending.values()) {
        const elapsed = now - time;
        if (elapsed > 1000) continue;
        firstSlowAt = Math.min(firstSlowAt, time + 100);
        waiting++;
        if (elapsed >= 100) slow = true;
      }
      if (slow) late++;
      if (late >= 4 && waiting >= 12) return 1;
    }
    this.firstSlowAt = firstSlowAt;
    return normal;
  }

  // When several cameras are stuck, an overdue *demand* frame is no longer
  // in DecodeWindow, but still consumes a decoder slot until output. Don't
  // enqueue an extra speculative chunk behind two such in-flight frames.
  // Keep compressed packet refill, demand and the loop IDR independent.
  availableAhead(view: symbol, now = performance.now(), readyHead = false) {
    const limit = this.speculativeLimit(now);
    if (this.lanes.size < 6) return limit;
    const pending = this.lanes.get(view)?.pending;
    // A decoded head is a retained surface, not work for the codec. When
    // another lane triggers backpressure, keep one input flowing on an
    // otherwise idle high-rate decoder. Recheck on every submission.
    if (readyHead && pending?.size === 0) return Math.min(3, limit + 1);
    if (pending && pending.size >= 2) {
      let active = 0, late = false;
      for (const start of pending.values()) {
        const age = now - start;
        if (age > 1000) continue;
        if (age >= 100) late = true;
        // A long display tick can enqueue several dependencies per camera
        // before any one of them crosses the slow-output threshold. Don't
        // pile speculative work on top of that catch-up burst.
        active++;
        if (active >= 3 || (limit === 1 && active >= 2 && late)) return 0;
      }
    }
    return limit;
  }

  // Reserve early IDR decoding for a rotating half of a dense wall.
  // Other lanes start one sample later and all retain the same deadline.
  // A backlog always wins over a third speculative surface.
  earlyKey(view:symbol, pts:number) {
    if (this.lanes.size<6) return true;
    let rank=0;
    for (const lane of this.lanes.keys()) {
      if(lane===view)return (rank+Math.floor(pts/1e6))%2===0;
      rank++;
    }
    return false;
  }

  reset(view: symbol) {
    this.drains.get(view)?.();
    this.lanes.delete(view);
    if (this.lanes.size < 6) this.last = this.since = this.until = -Infinity;
  }
}

/** Only the producer owns speculative frames. A decoder callback may arrive
 * before or after the clock requests its PTS. The latter goes to the surface
 * directly, the former stays here until the clock consumes that index.
 */
type Entry = {index: number; pts: number; frame?: VideoFrame; loop?: boolean};

export class DecodeWindow {
  private pending: Entry[] = [];
  private lateUntil = 0;
  noteLate() { this.lateUntil = performance.now() + 2000; }

  // The last tick of a lap may have exhausted the surface/latency
  // allowance. No further clock request will retry it before the wrap.
  probingLoop = false;
  private wake?: (loop: boolean) => void;
  get waitingForLoop() { return this.probingLoop || (this.hasLoopKey && !this.pending.at(-1)?.frame); }
  // A probe for a free decoder slot can use any output. After the wrap,
  // a previous-lap delta must not end the wait for the new keyframe.
  nextOutput(forLoopKey = false) {
    return new Promise<void>(resolve => {
      this.wake = loop => {
        if (forLoopKey && !loop) return;
        this.wake = undefined;
        resolve();
      };
    });
  }
  endProbe() {
    this.probingLoop = false;
    this.wake?.(true);
  }

  get hasLoopKey() { return !!this.pending.at(-1)?.loop; }

  canSubmit(index: number, pts: number, target: number, pixels: number, decoded = target,
    loopEndUs = 0, maxAhead = 3, extraSlot = false, staggerKey = false) {
    // Only an imminent wrap overrides backpressure. Preserve the 220 ms
    // horizon and the single-surface limit for large or unknown frames.
    const hdSlots = extraSlot || this.lateUntil > performance.now() ? 3 : 2;
    const lead = (loopEndUs || pts) - target;
    const earlyKey = staggerKey && maxAhead === 3 && lead <= 160_000 && !!this.firstReady;
    const limit = pixels > 0 && pixels <= 1920 * 1080
      ? earlyKey ? 4 : loopEndUs ? 3 : Math.min(maxAhead, hdSlots)
      : 1;
    const tail = this.pending.at(-1);
    // decodeQueueSize falls when the codec accepts input, often long before
    // the output callback. Count overdue frames in the same 220 ms budget.
    // This only limits speculative work. Demand and reordering still advance.
    const origin = Number.isFinite(decoded) ? Math.min(decoded, target) : target;
    // Only the scheduling distance crosses a loop. Keep the recorded PTS
    // on the chunk, pending entry and displayed frame.
    const scheduled = loopEndUs || pts;
    return !tail?.loop && this.pending.length < limit &&
      (loopEndUs ? pts < target : !tail || index === tail.index + 1) &&
      scheduled > (tail?.pts ?? target) && scheduled - origin <= 220_000;
  }

  submit(index: number, pts: number, decode: () => void, loop = false) {
    this.pending.push({ index, pts, loop });
    try { decode(); }
    catch (error) {
      this.pending.pop()?.frame?.close();
      throw error;
    }
  }

  get firstReady() { return this.pending[0]?.frame; }
  retain(frame: VideoFrame) {
    const entry = this.pending.find(item => item.pts === frame.timestamp);
    this.wake?.(!!entry?.loop);
    if (!entry) return false;
    entry.frame?.close();
    entry.frame = frame;
    return true;
  }

  // On a delayed natural wrap transfer the decoded IDR to the presenter.
  // Only the obsolete tail is released here. Do not leave cameras on
  // different laps while each decoder catches up to the requested delta.
  resumeLoop(index: number, gop: number) {
    const key = this.pending.at(-1);
    if (!key?.loop || !key.frame || key.index !== gop || index <= gop || index - gop > 16) return;
    this.pending.pop();
    this.clear();
    return {pts:key.pts, frame:key.frame};
  }

  // A long refresh may pass decoded samples and land on an input still
  // queued in WebCodecs. Transfer the newest due surface before take()
  // releases the superseded window. Never displace an exact ready frame.
  takeDueBefore(index: number, floor: number, target: number) {
    if (this.hasLoopKey) return;
    for (let i = this.pending.length - 1; i >= 0; --i) {
      const entry = this.pending[i];
      if (!entry.frame) continue;
      if (entry.index === index) return;
      if (entry.index < index && entry.pts > floor && entry.pts < target) {
        const frame = entry.frame;
        entry.frame = undefined;
        return frame;
      }
    }
  }

  take(index: number, wrapped = false) {
    // Decode order may end with [last, first]. A scrub to the start is
    // not permission to reuse the decoder across a timeline discontinuity.
    while (this.pending.length) {
      const entry = this.pending.shift()!;
      if (entry.index === index && entry.loop === wrapped) {
        if (!entry.frame) this.noteLate();
        return entry;
      }
      entry.frame?.close();
    }
    return undefined;
  }

  clear() {
    this.lateUntil = 0;
    this.endProbe();
    for (const entry of this.pending) entry.frame?.close();
    this.pending.length = 0;
  }
}
