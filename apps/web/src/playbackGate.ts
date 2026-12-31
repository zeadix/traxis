/**
 * 播放头闸门：视频面板在等帧时，播放头不往前走——画面跟上再走。
 *
 * 以前播放头纯按墙钟推进：带宽不够、播放中拖动时播放头跑到画面前面（实测领先画面 3 秒、
 * 落点越过目标 0.8 秒），用户看到的是「画面冻住、时间照走」。现在：
 * - 面板每轮取帧开始时 wait()，目标帧画出来后 ready()；
 * - 等超过 GRACE_MS 还没出画，播放循环这一拍不推进（tick 返回 true），出画即恢复；
 * - 不困死播放头：等的同时超过 STALL_MS 没有数据到达，或一共等了超过 MAX_HOLD_MS，
 *   放行并标 slow（界面提示「网络较慢」）；放行之后要等所有在等的面板都出过画才重新介入；
 * - 暂停态不介入：暂停时播放头本来就不动，画面随后跟上（开始播放时 App 调 reset）；
 * - 倍速高于 MAX_GATED_SPEED 不介入：高倍速是粗看模式，画面只出关键帧（N5），播放头按墙钟走——
 *   时间轴不能漂移。否则 4 路相机 16× 时解码跟不上，闸门会把播放头拖到 8×。
 *
 * 「有数据到达」由取数层上报（noteBytes：主线程的 RangeLoader 直接报，帧 worker 节流后转报）。
 * 面板、播放循环、取数层都只跟这个模块打交道，互相不依赖。
 */
const GRACE_MS = 120;
/** 高于这个倍速不挡播放头（见文件头的说明） */
const MAX_GATED_SPEED = 4;
const STALL_MS = 5000;
const MAX_HOLD_MS = 10_000;

export interface GateSnapshot {
  /** 正在挡着播放头 */
  holding: boolean;
  /** 在等的视频轨（等了超过宽限时间的那些） */
  waiting: number[];
  /** 因为迟迟没有数据而放行过；所有面板都出过画之后清除 */
  slow: boolean;
}

const IDLE: GateSnapshot = { holding: false, waiting: [], slow: false };

// Reconcile only short, local decoder jitter. A network stall, seek, rate
// change or long pause must not make subsequent footage race to catch up.
export class DecoderDrift {
  private debt = 0;
  private episode = 0;
  reset() {
    this.debt = this.episode = 0;
  }
  hold(ms: number, submitted: boolean) {
    this.episode += ms;
    if (!submitted || this.episode > 250) {
      this.debt = 0;
      this.episode = Infinity;
    } else {
      this.debt = Math.min(250, this.debt + ms);
    }
  }
  resume(delta: number, waiting: boolean) {
    if (waiting) return 0;
    this.episode = 0;
    // Never add more than 2 ms per display tick or exceed 1.04x. Do not
    // accelerate through a long frame when the main thread is already busy.
    if (delta > 50) return 0;
    const correction = Math.min(delta * 0.04, 2, this.debt);
    this.debt -= correction;
    return correction;
  }
}

class PlaybackGate {
  private drift = new DecoderDrift();
  private loopFrames = new Set<{readonly waitingForLoop: boolean}>();
  private deadline = 0;

  watchLoop(frame: {readonly waitingForLoop: boolean}) {
    if (frame.waitingForLoop) this.loopFrames.add(frame);
  }

  // Cover in-memory probes and resident keys waiting on a decoder slot.
  // Never wait for a network fetch or an unmounted producer. Bound the wait
  // across all cameras together and keep short local holds recoverable.
  deferLoop(now: number, elapsed: number, speed: number) {
    for (const frame of this.loopFrames) {
      if (!frame.waitingForLoop) continue;
      this.deadline ||= now + GRACE_MS;
      if (now >= this.deadline) break;
      if (speed === 1) this.drift.hold(elapsed, true);
      return true;
    }
    this.clearLoop();
    return false;
  }

  clearLoop() {
    this.loopFrames.clear();
    this.deadline = 0;
  }
  /** 视图 → 轨道与开始等待的时间（同一个面板重复登记不刷新） */
  private waiting = new Map<symbol, {
    track: number; since: number; submitted: boolean;
    targetUs?: number; previousUs?: number; requestedAt?: number;
  }>();
  private lastByteAt = 0;
  private holdSince = 0;
  private released = false;
  private slow = false;
  private last = IDLE;
  private listeners = new Set<(s: GateSnapshot) => void>();

  /** 界面订阅：状态变了才通知（等帧登记本身不触发渲染）。 */
  subscribe(fn: (s: GateSnapshot) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  hasPendingFrames(): boolean {
    return this.waiting.size > 0;
  }

  /** 视频面板：这一轮开始取帧。 */
  wait(trackId: number, view: symbol, targetUs?: number): void {
    const previous = this.waiting.get(view);
    if (previous) {
      previous.submitted = false;
      previous.previousUs = previous.targetUs;
      previous.targetUs = targetUs;
      previous.requestedAt = targetUs === undefined ? undefined : performance.now();
    } else this.waiting.set(view, {track: trackId, since: performance.now(), submitted:false, targetUs});
  }

  // A busy wall can stay exactly one exposure behind for many ticks. Once
  // that exposure actually paints, measure the still-outstanding request
  // from its issue time. A repeated, stale or missing paint buys no time.
  paintedPrevious(view: symbol, timestampUs: number) {
    const pending = this.waiting.get(view);
    if (!pending || pending.previousUs !== timestampUs || pending.targetUs === undefined ||
        pending.requestedAt === undefined || pending.targetUs <= timestampUs ||
        pending.targetUs - timestampUs > 41_000) return;
    pending.since = pending.requestedAt;
    pending.previousUs = undefined;
    this.settle();
  }

  submitted(view: symbol) {
    const pending = this.waiting.get(view);
    if (pending) pending.submitted = true;
  }

  /** 视频面板：目标帧画出来了（或者这一轮放弃 / 出错 / 面板卸载）。 */
  ready(view: symbol, painted = false): void {
    if (!this.waiting.delete(view)) return;
    if (!painted) this.drift.reset();
    this.settle();
  }

  /** 取数层：有数据到达。 */
  noteBytes(): void {
    this.lastByteAt = performance.now();
  }

  /** 开始播放 / 换包：清空重来（暂停期间的等帧不算）。 */
  reset(): void {
    this.waiting.clear();
    this.clearLoop();
    this.drift.reset();
    this.holdSince = 0;
    this.released = false;
    this.slow = false;
    this.publish(IDLE);
  }

  /** Only subtract the part of this interval actually spent beyond the grace period.
   * A delayed rAF tick can cover both normal playback and a short wait. */
  elapsed(speed: number, from: number, to: number): number {
    const delta = Math.max(0, to - from);
    if (speed !== 1 || delta === 0 || delta > 500) this.drift.reset();
    if (!this.tick(speed)) {
      return delta + this.drift.resume(delta, this.waiting.size > 0);
    }
    let until = to;
    let local = true;
    for (const {since, submitted} of this.waiting.values()) {
      if (since + GRACE_MS < to && !submitted) local = false;
      until = Math.min(until, since + GRACE_MS);
    }
    const elapsed = Math.max(0, until - from);
    if (speed === 1 && delta > 0 && delta <= 500) this.drift.hold(delta - elapsed, local);
    return elapsed;
  }

  /** 播放循环每一拍调用：true = 这一拍不推进。只在播放中调用。 */
  tick(speed: number): boolean {
    if (speed > MAX_GATED_SPEED) {
      if (this.waiting.size > 0) this.reset();
      return false;
    }
    const now = performance.now();
    const stuck: number[] = [];
    for (const {track, since} of this.waiting.values()) if (now - since > GRACE_MS && !stuck.includes(track)) stuck.push(track);
    if (stuck.length === 0) {
      this.holdSince = 0;
      this.publish(IDLE);
      return false;
    }
    if (this.released) {
      this.publish({ holding: false, waiting: stuck, slow: this.slow });
      return false;
    }
    if (!this.holdSince) {
      this.holdSince = now;
      this.lastByteAt = now;
    }
    if (now - this.lastByteAt > STALL_MS || now - this.holdSince > MAX_HOLD_MS) {
      this.released = true;
      this.slow = true;
      this.holdSince = 0;
      this.publish({ holding: false, waiting: stuck, slow: true });
      return false;
    }
    this.publish({ holding: true, waiting: stuck, slow: false });
    return true;
  }

  /** 一路面板出画之后：还有在等的就保持现状，没有了就回到不介入。 */
  private settle(): void {
    const now = performance.now();
    for (const {since} of this.waiting.values()) {
      if (now - since > GRACE_MS) return;
    }
    this.holdSince = 0;
    this.released = false;
    this.slow = false;
    this.publish(IDLE);
  }

  private publish(s: GateSnapshot): void {
    if (s.holding === this.last.holding && s.slow === this.last.slow && s.waiting.join() === this.last.waiting.join()) return;
    this.last = s;
    for (const fn of this.listeners) fn(s);
  }
}

export const playbackGate = new PlaybackGate();
