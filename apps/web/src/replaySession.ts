import type { FrameSource, VideoFramePacket } from "./frame-source";
import type { MosaicNode } from "./dock/types";

export function visibleLeaves(tree: MosaicNode<string> | null): string[] {
  if (!tree) return [];
  if (typeof tree === "string") return [tree];
  if (tree.type === "tabs") return tree.tabs.length ? [tree.tabs[tree.activeTabIndex] ?? tree.tabs[0]] : [];
  return tree.children.flatMap(visibleLeaves);
}

// A source owns one startup queue. A broken camera must not starve historical data.
export class ReplaySession {
  private tracks = new Map<number, TrackViews>();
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
  receive(frame: VideoFrame): void;
  promote(): void;
  error(message: string): void;
}
export class TrackViews {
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
    this.latest?.close();
    this.latest = frame;
    this.codec = codec;
    this.failure = "";
    for (const view of this.views) view.receive(frame.clone());
  }
  fail(message: string) {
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
