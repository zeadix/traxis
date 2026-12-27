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
  private wake?: () => void;
  get waitingForLoop() { return this.probingLoop || (this.hasLoopKey && !this.pending.at(-1)?.frame); }
  nextOutput() { return new Promise<void>(resolve => { this.wake = resolve; }); }
  endProbe() {
    this.probingLoop = false;
    this.wake?.();
    this.wake = undefined;
  }

  get hasLoopKey() { return !!this.pending.at(-1)?.loop; }

  canSubmit(index: number, pts: number, target: number, pixels: number, decoded = target, loopEndUs = 0) {
    // A late callback or a resident loop IDR can use one more HD surface,
    // within the same 220 ms horizon. Large frames still get one.
    const limit = pixels > 0 && pixels <= 1920 * 1080 ? (loopEndUs || this.lateUntil > performance.now() ? 3 : 2) : 1;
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

  retain(frame: VideoFrame) {
    this.wake?.();
    const entry = this.pending.find(item => item.pts === frame.timestamp);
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
