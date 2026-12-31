import {trackCapture} from "./updateTasks";
import {highRateTrack} from "./frameTiming";
import {useMediaSurface} from "./gpu/useMediaSurface";
import { DecodeWindow, largeVideoKey } from "./decodeWindow";
import { PacketWindow, sessionFor } from "./replaySession";
import type { XvpPackage } from "./wasm";
/**
 * Video playback via WebCodecs and the shared media surface.
 * J2：片段导出——MediaRecorder 实时录制画布为 WebM（播放中录制，启动/停止切换）。
 *
 * GOP 对齐解码（规范设计意图）：
 * - seek 到任意帧 -> 从所属 GOP 的关键帧顺序解码到目标帧；
 * - WebCodecs 约束：configure/reset 后首个 chunk 必须是关键帧；
 * - 小端长度前缀 NAL -> 大端（AVCC/HVCC 格式要求）。
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Icon } from "./ui/Icon";
import { Button } from "./ui/Button";
import { profAsync } from "./perf";
import { videoConfig, toBigEndianLengths } from "./codec-config";
import { onSharedDeviceLost, prepareMediaCapture } from "./gpu/video-pipeline";
import type { FrameSource, VideoFramePacket } from "./frame-source";
import { playbackGate } from "./playbackGate";
import { isKeyframesOnly, subscribeKeyframesOnly } from "./videoMode";
import { getPlayheadValue, playheadLoop, seekGeneration, subscribePlayhead } from "./playheadStore";
import { getLocale, subscribeLang, t } from "./i18n";
import { visualFeedback } from "./scene/feedback";
import { errorText, holdNetFault, isNetError, onRetryAll, releaseNetFault } from "./netError";
import { netErrorPresentation } from "./netErrorText";

export interface VideoPanelProps {
  mediaRenderer?: unknown;
  wallSource?: FrameSource;
  denseWall?: boolean;
  onPlaybackError?: (reason: string) => void;
  sourceShiftNs?: number;
  pkg?: XvpPackage;
  source: FrameSource;
  trackId: number;
  frameIndex: number;
  /** 播放状态：播放中绝不 flush（保持流连续、零 reset）；暂停时仅在解码器滞留帧时补一次空闲 flush */
  playing?: boolean;
}

/** 把解码错误翻译成用户能懂的原因与建议（B5：错误不再以原始异常文字压在画面上）。
 *  取数链路的失败（HTTP 状态、断网）不归这里管，见 netError.ts。 */
export function decodeErrorPresentation(msg: string): { reason: string; suggestion?: string } {
  if (/WebCodecs/.test(msg)) return { reason: t("video.errorWebCodecs"), suggestion: t("video.errorWebCodecsHint") };
  if (/HEVC|hevc|h265/i.test(msg)) {
    return { reason: t("video.errorHevc"), suggestion: t("video.errorHevcHint") };
  }
  if (/Decoding|decode|Encoding/i.test(msg)) {
    return { reason: t("video.errorDecode"), suggestion: t("video.errorDecodeHint") };
  }
  return { reason: visualFeedback(msg) };
}

/** 只出关键帧的模式下，播放头跳了这么远（4 秒）才算真正的跳转、才取代在途的那一轮 */
const KEY_SEEK_US = 4e6;

function videoChunk(packet: VideoFramePacket, timestamp: number) {
  const data = toBigEndianLengths(packet.bytes, packet.exclusive);
  // Browsers that don't implement transfer ignore the optional dictionary key.
  const init = {type: packet.isKey ? "key" as const : "delta" as const,
    timestamp, data, transfer:[data.buffer]};
  return new EncodedVideoChunk(init);
}

/** W2：取数失败的退避重试——先按 400ms 起翻倍自己重发，连续取不到满 1.5 秒才出遮罩交给用户 */
const NET_RETRY_BASE_MS = 400;
const NET_RETRY_MAX_MS = 2000;
const NET_FAIL_MS = 1500;

// One WASM frame-table lookup per clock tick for all visible cameras.
const positions = new WeakMap<XvpPackage, { time: number; frames: Record<number, number> }>();
function frameAt(pkg: XvpPackage, time: number, trackId: number) {
  let pos = positions.get(pkg);
  if (pos?.time !== time) {
    pos = { time, frames: JSON.parse(pkg.seek_video(time)) };
    positions.set(pkg, pos);
  }
  return pos.frames[trackId];
}
// WebCodecs reports microseconds. Retain the source PTS for projection, so
// truncating a timestamp cannot move a scene lookup to the previous sample.
// Decoder clones share the track and therefore the same bounded time map.
const sourcePts = new WeakMap<object, Map<number,number>>();

// During playback the shared clock feeds the decode queue directly. All
// package-backed video views can keep their controls stable between frames.
// Availability, paused seeks, shift changes and non-package readers still
// need the exact fallback prop.
export const VideoPanel = memo(VideoPanelView, (a, b) =>
  a.source === b.source && a.pkg === b.pkg && a.trackId === b.trackId &&
  a.mediaRenderer === b.mediaRenderer && a.wallSource === b.wallSource && a.denseWall === b.denseWall &&
  a.onPlaybackError === b.onPlaybackError && a.sourceShiftNs === b.sourceShiftNs &&
  a.playing === b.playing && (a.frameIndex === b.frameIndex ||
    (a.playing === true && !!a.pkg && a.frameIndex >= 0 && b.frameIndex >= 0)));

function VideoPanelView({ mediaRenderer, wallSource, denseWall, onPlaybackError, pkg, source, trackId, frameIndex: fallback, playing = false, sourceShiftNs=0 }: VideoPanelProps) {
  // Language changes are independent of the playback clock.
  useSyncExternalStore(subscribeLang, getLocale);
  const [view] = useState(() => Symbol("video-view"));
  const session = sessionFor(source);
  const { pressure } = session;
  const group = session.track(trackId);
  const joinedGroup = useRef<typeof group | null>(null);
  // After a decoder is reused across a wrap, reject delayed outputs from
  // the old tail. Advance the ceiling before decode(), including sync codecs.
  const ceiling = useRef(Infinity);
  const rememberPts = (ns: number) => {
    const us=Math.trunc(ns/1000);
    ceiling.current = Math.max(ceiling.current, us);
    let times=sourcePts.get(group);
    if (!times) { times=new Map(); sourcePts.set(group,times); }
    if (times.size>=128) times.delete(times.keys().next().value!);
    times.set(us,ns);
    return us;
  };
  const chunks = denseWall && source.video_frame_batch && pkg && pkg.frame_count(trackId) <= 240
    ? session.chunks : undefined;
  const encodePacket = (index: number, packet: VideoFramePacket, us = rememberPts(packet.pts)) => {
    const chunk = videoChunk(packet, us);
    if (playingRef.current) chunks?.put(view, index, chunk);
    return chunk;
  };
  const submit = useRef<(index: number) => void>(() => {});
  const requested = useRef(-1);
  const requestedGeneration = useRef(-1);
  const lateDemand = useRef<number | undefined>(undefined);
  // The normal target and decoder reorder path always paint immediately.
  // Only rescue an otherwise obsolete picture when the last presentation
  // is already getting old. A full wall may have just painted between ticks.
  const lastPaint = useRef(-Infinity);
  const needsProgress = () => performance.now() - lastPaint.current >= 100;
  const [packets] = useState(() => new PacketWindow());
  const [ahead] = useState(() => new DecodeWindow());
  const pendingWrap = useRef<{
    marker: NonNullable<ReturnType<typeof playheadLoop>>;
    generation: number;
    deadline: number;
  } | undefined>(undefined);
  const framePixels = useRef(0);
  const discardAhead = () => { pendingWrap.current = undefined; ahead.clear(); };
  const decoderRef = useRef<VideoDecoder | null>(null);
  const configRef = useRef<VideoDecoderConfig | null>(null);
  const lastFrameRef = useRef<number>(-1);
  const minOutputPtsRef = useRef(Number.NEGATIVE_INFINITY);
  const catchingUpRef = useRef(false);
  const lastDecodedPtsRef = useRef(Number.NEGATIVE_INFINITY);
  const lastTargetPtsRef = useRef(Number.NEGATIVE_INFINITY);
  const playingRef = useRef(playing);
  playingRef.current = playing;
  /** N5：高倍速只出关键帧（播放中且倍速 > 4，见 videoMode）。面板上标「仅关键帧」 */
  const [keyOnly, setKeyOnly] = useState(isKeyframesOnly());
  const keyOnlyRef = useRef(keyOnly);
  /** 这一轮的目标帧时间戳（微秒）：不早于它的画面出来，播放头闸门才放行 */
  const wantPtsRef = useRef(0);
  const paintedRun = useRef(-1);
  const drainTimer = useRef<number | null>(null);
  const cancelDrain = () => {
    if (drainTimer.current !== null) window.clearTimeout(drainTimer.current);
    drainTimer.current = null;
  };
  const [painted, setPainted] = useState<HTMLCanvasElement>();
  const [errorMsg, setErrorMsg] = useState("");
  /** W2：点「重试」时递增，让取帧的 effect 对同一帧再跑一遍 */
  const [retrySeq, setRetrySeq] = useState(0);
  /** W2：取数失败的退避重试状态。blocked = 已交给用户（遮罩 + 状态栏），解除前不再取数；
   *  held = 在状态栏的集中提示里占着一笔 */
  const netFailRef = useRef({ count: 0, since: 0, timer: 0 as ReturnType<typeof setTimeout> | null, blocked: false, held: false });
  /** 当前错误是否来自解码链路：只有解码器真正吐帧（恢复的确凿证据）才清除；
   *  喂入成功不算——解码错误经 error 回调异步上报，提交数据后立即清空会把遮罩抹掉。录制等 UI 错误不受帧输出影响。 */
  const decoderErrRef = useRef(false);
  const setDecoderError = (msg: string) => {
    onPlaybackError?.(msg);
    decoderErrRef.current = true;
    setErrorMsg(msg);
  };
  const setUiError = (msg: string) => {
    decoderErrRef.current = false;
    setErrorMsg(msg);
  };
  const presented = (canvas: HTMLCanvasElement, timestamp:number) => {
    lastPaint.current = performance.now();
    if (!canvas.dataset.ptsUs) setPainted(canvas);
    if (group.codec && canvas.dataset.mediaCodec !== group.codec) canvas.dataset.mediaCodec = group.codec;
    canvas.dataset.ptsNs = String((sourcePts.get(group)?.get(timestamp) ?? timestamp*1000) - sourceShiftNs);
    canvas.dataset.ptsUs = String(timestamp - sourceShiftNs / 1000);
    if (sourceShiftNs) canvas.dataset.sourcePtsUs = String(timestamp);
    if (timestamp >= wantPtsRef.current) {
      cancelDrain();
      paintedRun.current = decodeRunRef.current;
      playbackGate.ready(view, true);
    } else playbackGate.paintedPrevious(view, timestamp);
    sessionFor(source).presented(trackId);
    if(wallSource && wallSource!==source) sessionFor(wallSource).presented(trackId);
  };
  const highRate = useMemo(() => !!denseWall && !!pkg && highRateTrack(pkg, trackId), [denseWall, pkg, trackId]);
  const {canvasRef, canvasKey, present, stage, borrow} = useMediaSurface({
    kind: "video", source: group, preference: mediaRenderer, wall: wallSource, denseWall, highRate,
    // A joining mirror gets its initial frame from join() itself.
    current: () => joinedGroup.current === group ? group.currentFrame() : undefined,
    displayed: presented,
    error: error => setUiError(String(error)),
  });
  const stageReady = () => {
    if (!stage.current || !ahead.firstReady) return;
    session.queueUpload(view, remaining => {
      if (playingRef.current && !group.batch && ahead.firstReady)
        stage.current?.(ahead.firstReady, remaining);
    });
  };
  const decode = (decoder: VideoDecoder, chunk: EncodedVideoChunk) => {
    try {
      if (pkg && playingRef.current && !keyOnlyRef.current) pressure.submit(view, decoder, chunk);
      else decoder.decode(chunk);
    } catch (error) {
      session.chunks.release(view);
      throw error;
    }
  };
  const outputFrame = (frame: VideoFrame) => {
    pressure.output(view, frame.timestamp);
    if (frame.timestamp > ceiling.current) {
      frame.close();
      return;
    }
    if (decoderErrRef.current) {
      decoderErrRef.current = false;
      setErrorMsg("");
    }
    // A primed IDR belongs to the next lap, so its PTS is below the
    // presentation floor of the current lap. Retain before applying it.
    if (ahead.hasLoopKey && ahead.retain(frame)) {
      stageReady();
      lastDecodedPtsRef.current = Math.max(lastDecodedPtsRef.current, frame.timestamp);
      return;
    }
    lastDecodedPtsRef.current = frame.timestamp;
    // 关键帧到目标帧之间的输出仅用于重建解码状态，不应显示。
    if (frame.timestamp < minOutputPtsRef.current) {
      // At most one previously requested picture may be outstanding when
      // the clock advances again. It cannot release the current target or
      // lower the floor for all the remaining catch-up dependencies.
      if (lateDemand.current === frame.timestamp && playingRef.current && !keyOnlyRef.current &&
          requestedGeneration.current === seekGeneration() && !needsKeyRef.current &&
          frame.timestamp > (group.displayedPts ?? -Infinity) && frame.timestamp < wantPtsRef.current && needsProgress()) {
        lateDemand.current = undefined;
        group.publish(frame, configRef.current?.codec);
        return;
      }
      frame.close();
      return;
    }
    framePixels.current = frame.displayWidth * frame.displayHeight;
    if (ahead.retain(frame)) {
      stageReady();
      return;
    }
    // Do not repaint an older callback after a delayed decoder catches up.
    // An actual seek or wrap explicitly resets this presentation floor.
    minOutputPtsRef.current = frame.timestamp;
    group.publish(frame, configRef.current?.codec);
  };
  const receive = (frame: VideoFrame, origin?:object) => {
    if (decoderErrRef.current) {
      decoderErrRef.current = false;
      setErrorMsg("");
    }
    present(frame,origin);
  };
  // J2 片段导出：录制中状态 + recorder/chunks 引用
  const [recording, setRecording] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  // A WebCodecs decoder may hold a picture until the next input. In that case
  // allow the clock to continue after a bounded wait, without reporting a paint.
  const settleWhenDrained = () => {
    playbackGate.submitted(view);
    const run = decodeRunRef.current;
    const decoder = decoderRef.current;
    if (!decoder) return;
    if (paintedRun.current === run) return;
    cancelDrain();
    const drainUntil = performance.now() + 96;
    const check = () => {
      drainTimer.current = null;
      if (decodeRunRef.current !== run || paintedRun.current === run) return;
      // After input drains, the exact output may still be in the decoder
      // or waiting for its siblings. Share one deadline across both stages.
      const now = performance.now();
      if (decoder.state !== "configured" || (decoder.decodeQueueSize === 0 &&
          (!playingRef.current || !denseWall || requestedGeneration.current !== seekGeneration() ||
            !session.awaitingPresentation(view, group, wantPtsRef.current, drainUntil, now)))) {
        playbackGate.ready(view);
        return;
      }
      drainTimer.current = window.setTimeout(check, now < drainUntil ? Math.min(16, drainUntil - now) : 16);
    };
    drainTimer.current = window.setTimeout(check, 32);
  };
  // 同一解码器的 reset、decode 和 flush 必须串行；只保留最新请求。
  const decodeRunRef = useRef(0);
  const decodeQueueRef = useRef<Promise<void>>(Promise.resolve());
  const failStreakRef = useRef(0);
  const needsKeyRef = useRef(false);
  useEffect(
    () =>
      subscribeKeyframesOnly((on) => {
        supersedeRef.current?.();
        decodeRunRef.current++;
        pressure.reset(view);
        cancelIdleFlush();
        packets.clear();
        discardAhead();
        requested.current = -1;
        lastFrameRef.current = -1;
        minOutputPtsRef.current = Infinity;
        keyOnlyRef.current = on;
        setKeyOnly(on);
        // 回到逐帧模式：解码器里只有上次出的那个关键帧，下一轮从关键帧重新同步
        if (!on) needsKeyRef.current = true;
      }),
    [pressure, view],
  );
  const flushTimerRef = useRef<number | null>(null);
  /**
   * 上一轮的「作废」信号：新一轮开始时触发，上一轮还在路上的帧请求就不必等了（数据到了也作废）。
   * 不这样的话上一轮要等旧目标传完才轮到下一轮发请求——连点时间轴时新目标反而排在旧目标后面；
   * 让它立刻返回，新目标的请求马上发出，取数那边随即取消旧请求（见 sparsePack 的 ensureGopForFrame）。
   */
  const supersedeRef = useRef<(() => void) | null>(null);
  const cancelIdleFlush = () => {
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
  };
  const scheduleIdleFlush = (expectedRun: number, targetPtsUs: number, cold?: "key" | "prefix") => {
    cancelIdleFlush();
    if (playingRef.current) return;
    if (lastDecodedPtsRef.current >= targetPtsUs) return;
    let previous = lastDecodedPtsRef.current;
    const deadline = performance.now() + 1000;
    const flushIfIdle = () => {
      flushTimerRef.current = null;
      if (expectedRun !== decodeRunRef.current || playingRef.current) return;
      if (lastDecodedPtsRef.current >= targetPtsUs) return;
      // A 30 fps mid-GOP cold start can queue hundreds of dependencies.
      // Do not discard the decoder's reference frames while it is draining.
      // Reordered codecs still get a flush if output stops or the cap expires.
      const remaining = deadline - performance.now();
      if (cold === "prefix" && lastDecodedPtsRef.current > previous && remaining > 0) {
        previous = lastDecodedPtsRef.current;
        flushTimerRef.current = window.setTimeout(flushIfIdle, Math.min(120,remaining));
        return;
      }
      decodeQueueRef.current = decodeQueueRef.current.then(async () => {
        const dec = decoderRef.current;
        if (!dec || dec.state !== "configured") return;
        if (expectedRun !== decodeRunRef.current || playingRef.current) return;
        if (lastDecodedPtsRef.current >= targetPtsUs) return;
        try {
          needsKeyRef.current = true;
          await dec.flush();
        } catch {
          if (decoderRef.current !== dec) return;
          lastFrameRef.current = -1;
          needsKeyRef.current = true;
        }
      });
    };
    flushTimerRef.current = window.setTimeout(flushIfIdle, cold === "prefix" ? 400 : cold === "key" ? 120 : 45);
  };
  // 解码器生命周期
  useEffect(() => {
    const canvas=canvasRef.current;
    if (canvas) {
      delete canvas.dataset.ptsUs;
      delete canvas.dataset.ptsNs;
      delete canvas.dataset.sourcePtsUs;
    }
    setPainted(undefined);
    framePixels.current = 0;
    if (decoderErrRef.current) {
      setErrorMsg("");
      decoderErrRef.current = false;
    }
    let decoder: VideoDecoder | undefined;
    let joined = false;
    const leave = group.join({
      receive, borrow: frame => !decoderErrRef.current && borrow(frame), error: setDecoderError,
      promote() {
        if (!("VideoDecoder" in window)) return group.fail(t("video.errorWebCodecs"));
        try {
          decoder = new VideoDecoder({
            output: (frame) => {
              if (decoder !== decoderRef.current || decoder?.state === "closed") frame.close();
              else outputFrame(frame);
            },
            error: (e) => {
              if (decoder !== decoderRef.current) return;
              session.chunks.release(view);
              pressure.reset(view);
              decodeRunRef.current++;
              supersedeRef.current?.();
              cancelIdleFlush();
              cancelDrain();
              discardAhead();
              packets.clear();
              playbackGate.ready(view);
              group.fail(e.message);
            },
          });
          decoderRef.current = decoder;
          requested.current = -1;
          if (joined) setRetrySeq(s => s + 1);
        } catch (e) {
          group.fail(String(e));
        }
      },
    });
    joined = true;
    joinedGroup.current = group;
    return () => {
      joinedGroup.current = null;
      session.cancelUpload(view);
      session.chunks.release(view);
      pressure.reset(view);
      cancelDrain();
      cancelIdleFlush();
      decodeRunRef.current++;
      supersedeRef.current?.();
      playbackGate.ready(view);
      discardAhead();
      packets.clear();
      if (decoder && decoder.state !== "closed") decoder.close();
      decoderRef.current = null;
      leave();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, trackId]);

  useEffect(() => {
    cancelIdleFlush();
    supersedeRef.current?.();
    playbackGate.ready(view); // 换了轨：上一条的等帧作废
    configRef.current = null;
    lastFrameRef.current = -1;
    needsKeyRef.current = false;
    minOutputPtsRef.current = Number.NEGATIVE_INFINITY;
    catchingUpRef.current = false;
    lastDecodedPtsRef.current = Number.NEGATIVE_INFINITY;
    lastTargetPtsRef.current = Number.NEGATIVE_INFINITY;
    failStreakRef.current = 0;
    decodeQueueRef.current = Promise.resolve();
  }, [source, trackId]);

  // 从播放切到暂停时，若硬解仍滞留最后 1 帧未吐出，补一次空闲 flush 以显示精确暂停帧
  useEffect(() => {
    if (!playing) {
      session.releaseTicks();
      pressure.reset(view);
      packets.clear();
      // A paused decoder may need a flush to emit the last frame. Let
      // that flush run even if the speculative loop probe is still parked.
      if (ahead.probingLoop) supersedeRef.current?.();
    }
    if (playing) {
      session.releaseStartup();
      cancelIdleFlush();
    } else if (lastDecodedPtsRef.current < lastTargetPtsRef.current) {
      scheduleIdleFlush(decodeRunRef.current, lastTargetPtsRef.current);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, ahead, packets, session]);

  // Prime a short prefix on Play only. While paused, independent cameras
  // and walls both need only the keyframe at a GOP boundary.
  useEffect(() => {
    const at = lastFrameRef.current;
    if (!playing || !pkg || !source.video_frame_batch ||
        at < 0 || at !== requested.current || keyOnlyRef.current) return;
    const groupStart = pkg.gop_first_frame(at);
    // A paused decoder may have flushed its only frame. Prime the resident
    // key again in that case so resuming does not require the entire GOP.
    const begin = needsKeyRef.current ? groupStart : at + 1;
    if (begin < at) return;
    const end = Math.min(begin + 6, pkg.frame_first(trackId) + pkg.frame_count(trackId) - 1);
    const until = pkg.frame_pts(at) + 400_000_000;
    let last = at;
    while (last < end && pkg.gop_first_frame(last + 1) === groupStart && pkg.frame_pts(last + 1) <= until) last++;
    if (last === at) return;
    const run = decodeRunRef.current;
    let active = true;
    // Send the first two updates before competing cameras fill their GOPs.
    // Keep the same total packet count and byte budget for both batches.
    const cut = Math.min(at + 2, last);
    const inside = () => active && decoderRef.current?.state === "configured" &&
      !keyOnlyRef.current && requested.current >= at && requested.current <= last;
    const nextBatch = last + 8;
    const staged = nextBatch < pkg.frame_first(trackId) + pkg.frame_count(trackId) &&
      pkg.gop_first_frame(nextBatch) === groupStart ? nextBatch : undefined;
    const release = sessionFor(source).beginPrefix();
    const started = performance.now();
    void packets.start(begin, () => source.video_frame_batch!(trackId, begin, cut - begin + 1, cut, last)).then(async batch => {
      if (!inside() || !batch.length) return;
      // A paused decoder can still be flushing its keyframe. Its queue
      // delay says nothing about how quickly the next packets arrived.
      const readMs = performance.now() - started;
      const received = begin + batch.length - 1;
      if (run === decodeRunRef.current) {
        packets.fill(begin, batch);
        // Use the time before the first display tick. Stay behind any paused
        // flush and never publish a future frame from the decoder callback.
        decodeQueueRef.current = decodeQueueRef.current.then(() => {
          const decoder = decoderRef.current;
          if (!inside() || run !== decodeRunRef.current || decoder?.state !== "configured") return;
          const target = Math.trunc(pkg.frame_pts(at) / 1000);
          if (group.displayedPts !== target || lastFrameRef.current !== at) return;
          if (needsKeyRef.current) {
            if (begin !== at || !batch[0]?.isKey) return;
            const key = packets.take(at);
            if (!key) return;
            minOutputPtsRef.current = target + 1; // already visible before flush
            decode(decoder, encodePacket(at, key));
            needsKeyRef.current = false;
          }
          const period = (pkg.frame_pts(at + 1) - pkg.frame_pts(at)) / 1e6;
          if (period > 0 && readMs > period) ahead.noteLate();
          for (let i = at + 1; i <= received; i++) {
            const pts = Math.trunc(pkg.frame_pts(i) / 1000);
            if (!ahead.canSubmit(i, pts, target, framePixels.current, target, 0, pressure.speculativeLimit(), highRate && !!wallSource) || decoder.decodeQueueSize > 2) return;
            const packet = packets.take(i);
            if (!packet) return;
            const chunk = encodePacket(i, packet);
            ahead.submit(i, pts, () => decode(decoder, chunk));
            lastFrameRef.current = i;
          }
        }).catch(() => { if (run === decodeRunRef.current) needsKeyRef.current = true; });
      }
      if (received < last && received >= at + 1 && requested.current <= received)
        await packets.start(received + 1, () => source.video_frame_batch!(trackId, received + 1, last - received, last), true);
      await release();
      if (inside()) await source.warmVideo?.(at, staged);
    }).catch(() => { /* Optional. The first playback tick retries on demand. */ })
      .finally(() => { void release(); });
    return () => { active = false; void release(); };
  }, [playing, source, wallSource, pkg, trackId, packets, group, ahead, highRate]);

  const requestFrame = (frameIndex: number) => {
    const decoder = decoderRef.current;
    if (!decoder || frameIndex < 0 || requested.current === frameIndex) return;
    if (group.batch && session.cancelStartup(group) && !playingRef.current && !keyOnlyRef.current) {
      // Fence callbacks from the original target until the next PTS is known.
      minOutputPtsRef.current = Infinity;
      catchingUpRef.current = true;
    }
    lateDemand.current = undefined;
    const advancing = denseWall && playingRef.current && !keyOnlyRef.current && requested.current >= 0 &&
      frameIndex > requested.current && frameIndex - requested.current <= 16 && requestedGeneration.current === seekGeneration();
    requestedGeneration.current = seekGeneration();
    // Fence delayed speculative output immediately. A reverse seek can
    // otherwise clear its slots long before the replacement keyframe arrives.
    const reverse = frameIndex < requested.current;
    const marker = reverse && playingRef.current ? playheadLoop() : undefined;
    // A forward tick may supersede the first sample before the primed IDR
    // returns. Transfer that wait, including its original absolute deadline.
    // Never join the presentation batch twice or transfer across a seek.
    let handover = pendingWrap.current;
    if (reverse || !playingRef.current || !ahead.hasLoopKey || keyOnlyRef.current ||
        (handover && handover.generation !== seekGeneration())) handover = undefined;
    if (marker?.wrapped && ahead.hasLoopKey && !keyOnlyRef.current)
      handover = {marker, generation:seekGeneration(), deadline:performance.now()+32};
    pendingWrap.current = handover;
    const loopAtRequest = marker ?? handover?.marker;
    const wrapping = loopAtRequest?.wrapped;
    const generation = wrapping ? seekGeneration() : undefined;
    let indexedTarget: number | undefined;
    if (advancing && !wrapping && highRate && wallSource && pkg && !netFailRef.current.blocked) {
      const revision = requestedGeneration.current;
      indexedTarget = pkg.frame_pts(frameIndex);
      session.joinTick(group, getPlayheadValue(), indexedTarget, () => revision === seekGeneration());
    } else if (group.batch) session.releaseTicks();
    if (marker?.wrapped && pkg && !keyOnlyRef.current) {
      session.joinLoop(group, marker, () => generation === seekGeneration());
    }
    const primedWrap = !!wrapping && ahead.hasLoopKey;
    if (frameIndex < requested.current) {
      minOutputPtsRef.current = Infinity;
      if (!primedWrap) needsKeyRef.current = true;
    }
    requested.current = frameIndex;
    // W2：取数失败已交给用户（遮罩 + 状态栏的重试），在那之前不再取数——不对着出错的服务器一直重发
    if (netFailRef.current.blocked) return;
    cancelDrain();
    cancelIdleFlush();
    const myRun = ++decodeRunRef.current;
    const stale = () => myRun !== decodeRunRef.current || decoder.state === "closed";
    let cancelled = false;
    // A ready frame and a resident packet need no cancellation promise.
    // Allocate one only when a decoder or an RPC actually has to wait.
    let wake: (() => void) | undefined;
    let signal: Promise<void> | undefined;
    const supersede = () => { cancelled = true; wake?.(); };
    const superseded = () => signal ??= cancelled ? Promise.resolve() : new Promise<void>(resolve => { wake = resolve; });
    // N5：只出关键帧的模式下，小步前进不取代在途的那一轮（它取回的关键帧照样要显示）；真正的跳转才取代
    const jumpUs = Math.abs((getPlayheadValue()+sourceShiftNs) / 1000 - lastTargetPtsRef.current);
    if (!keyOnlyRef.current || jumpUs > KEY_SEEK_US) supersedeRef.current?.();
    // A queued high-speed tick must not replace the cancellation handle
    // for a keyframe that is still downloading.
    if (!keyOnlyRef.current) supersedeRef.current = supersede;
    const fetchPacket = async (idx: number): Promise<VideoFramePacket | null> => {
      const cached = packets.take(idx);
      if (cached) return cached;
      const pending = packets.pending(idx);
      if (pending) {
        // The speculative consumer is stale. Adopt its result once, or
        // fall back to an ordinary demand read on a failed optional fetch.
        const batch = await Promise.race([pending.catch(() => null), superseded().then(() => null)]);
        if (stale()) return null;
        if (batch?.length) {
          packets.fill(idx + 1, batch.slice(1));
          return batch[0];
        }
      }
      const pkt = source.video_frame_packet
        ? source.video_frame_packet(trackId, idx)
        : (async () => {
            const bytes = await source.video_frame(trackId, idx);
            return { bytes, isKey: await source.frame_is_keyframe(trackId, idx), pts: await source.frame_pts(trackId, idx) };
          })();
      // 被新一轮取代时立刻返回 null：不等旧目标的数据
      return Promise.race([pkt, superseded().then(() => null)]);
    };
    // Let the decoder start the next keyframe early only when it is
    // already in memory. A miss stays on the ordinary demand path.
    const prepareNext = async () => {
      if (!pkg || !playingRef.current || keyOnlyRef.current || stale() || needsKeyRef.current) return;
      const end = pkg.frame_first(trackId) + pkg.frame_count(trackId);
      const first = pkg.gop_first_frame(frameIndex);
      const submittedThrough = lastFrameRef.current;
      try {
        for (;;) {
          if (ahead.hasLoopKey) return;
          let next = lastFrameRef.current + 1;
          let loopEndUs = 0;
          const loop = playheadLoop();
          if (loop && !loop.wrapped && (next >= end || pkg.frame_pts(next) >= loop.endNs + sourceShiftNs)) {
            // Feed only a resident keyframe, after the last dependency of
            // this lap. No seek, second decoder, or speculative network read.
            next = frameAt(pkg, loop.startNs + sourceShiftNs, trackId);
            if (!(next >= 0 && next < frameIndex)) return;
            // A may be between samples. The selected frame is due at B.
            loopEndUs = Math.trunc((loop.endNs + sourceShiftNs) / 1000);
          }
          if (next >= end) return;
          const groupStart = pkg.gop_first_frame(next);
          // A dense wall often has all its keyframes at the same PTS. Once
          // this decoder has accepted the next resident IDR, the following
          // tick can feed its first delta before the IDR is due for display.
          // Never cross a missing key or borrow this path for a loop/seek.
          const handoff = denseWall && !loop && source.video_frame_batch && groupStart > first;
          const fastWall = highRate && !!wallSource;
          // Only a confirmed group of simultaneous exposures can benefit
          // from the second delta. Do not extend reads into the next GOP.
          const secondDelta = handoff && fastWall && next === groupStart + 2 && session.alignedPtsNs !== undefined;
          const continuing = handoff && (next === groupStart + 1 || secondDelta);
          const boundary = !!loopEndUs || (groupStart !== first && !continuing);
          if (boundary && (groupStart !== next || !source.residentKey)) return;
          const ns = pkg.frame_pts(next);
          const pts = Math.trunc(ns / 1000);
          // Replenish an established pipeline one input at a time. A late
          // cohort must drain before allocating extra speculative surfaces.
          if (fastWall && !loop && groupStart === first && next === frameIndex + 3 &&
              pts - wantPtsRef.current >= 90_000 && session.alignedPtsNs !== undefined &&
              (group.prior?.holding(group) ||
                !pressure.allowThird(view, frameIndex - pkg.frame_first(trackId), !!ahead.firstReady,
                  next > submittedThrough + 1))) return;
          // Reserve the third HD slot for late decoders and GOP handoffs.
          const early = (fastWall && (boundary || pressure.needsThird(view, pts - wantPtsRef.current))) ||
            (!!handoff && next === frameIndex + 3 &&
            pressure.earlyKey(view,pts) && largeVideoKey(pkg,groupStart));
          // Spread simultaneous keyframe decodes over two ticks. No read is
          // initiated unless the new key is already resident.
          const stagger = fastWall && boundary && !!ahead.firstReady && pressure.earlyKey(view, pts);
          // Keep the last few dependencies and the loop IDR on the normal
          // path: there may not be a later tick to prime them before wrap.
          const room = () => decoder.decodeQueueSize <= 2 &&
            ahead.canSubmit(next, pts, wantPtsRef.current, framePixels.current, lastDecodedPtsRef.current,
              loopEndUs, loop && !stagger ? 3 :
                pressure.availableAhead(view, performance.now(), fastWall && !!ahead.firstReady), early, stagger);
          // Only the final tick can wait for a decoder slot. Earlier ticks
          // may need the clock to consume another surface to make room.
          if (!room() && (!loopEndUs || frameIndex !== lastFrameRef.current ||
            loopEndUs - wantPtsRef.current > 220_000)) return;
          // A long display tick can cross the boundary during the RPC.
          if (loopEndUs) {
            ahead.probingLoop = true;
            playbackGate.watchLoop(ahead);
          }
          // A primed loop also needs its first deltas on the same tick in
          // every camera. Reuse only the resident prefix of the new GOP.
          const prefix = !!handoff || (!!loopEndUs && !!denseWall && !!source.video_frame_batch);
          const cached = chunks?.get(view, next, pts);
          const resident = boundary && !cached
            ? await Promise.race([source.residentKey!(trackId, next, prefix), superseded().then(() => undefined)])
            : undefined;
          let packet = boundary ? resident : packets.take(next);
          if (secondDelta && !cached && !packet) return;
          if (boundary && (cached ? cached.type !== "key" :
              !packet?.isKey || Math.trunc(packet.pts / 1000) !== pts)) return;
          while (ahead.probingLoop && !room()) {
            if (stale() || cancelled || !playingRef.current || needsKeyRef.current) return;
            await Promise.race([ahead.nextOutput(), superseded()]);
          }
          if (!cached && !packet && source.video_frame_batch) {
            const batch = await Promise.race([
              packets.start(next, () => source.video_frame_batch!(trackId, next, 8)),
              superseded().then(() => null),
            ]);
            if (!batch?.length || stale() || !playingRef.current || keyOnlyRef.current || needsKeyRef.current) return;
            packet = batch[0];
            packets.fill(next + 1, batch.slice(1));
          }
          if (!cached) packet ??= (await fetchPacket(next)) ?? undefined;
          if (stale() || !playingRef.current || keyOnlyRef.current || needsKeyRef.current) return;
          let chunk = cached;
          if (chunk) rememberPts(ns);
          else if (packet) chunk = encodePacket(next, packet);
          else return;
          ahead.submit(next, pts, () => decode(decoder, chunk), !!loopEndUs);
          if (loopEndUs) packets.clear();
          if (prefix && resident?.deltas) packets.fill(next + 1, resident.deltas);
          lastFrameRef.current = next;
          if (boundary) return;
          // A warm wall can feed several decoders synchronously. Share
          // the first dependency across views before submitting another.
          if (cached && !loop) await Promise.resolve();
          if (stale() || cancelled || !playingRef.current) return;
        }
      } catch { /* Keep earlier output. Retry the failed packet on demand. */ }
      finally { if (ahead.probingLoop) ahead.endProbe(); }
    };
    /** N5：只取这一帧自己的页（不等整个 GOP）；帧源没有这个能力时走整 GOP */
    const fetchKeyPacket = async (idx: number): Promise<VideoFramePacket | null> => {
      if (!source.keyframe_packet) return fetchPacket(idx);
      return Promise.race([source.keyframe_packet(trackId, idx), superseded().then(() => null)]);
    };
    /** 解码器配置：首次用时从 extradata 构造（HEVC 要先探测支持），之后复用。 */
    const ensureDecoderConfig = async (): Promise<VideoDecoderConfig> => {
      if (configRef.current) return configRef.current;
      // Frame positions and codec parameters live in the same local index.
      // Avoid a serialized worker round trip ahead of the first range request.
      const extradata = pkg?.video_extradata?.(trackId) ?? await source.video_extradata(trackId);
      const config = videoConfig(extradata);
      if (!config.codec.startsWith("avc1")) {
        const supported = await VideoDecoder.isConfigSupported(config);
        if (!supported.supported) throw new Error("Unsupported HEVC");
      }
      if (decoderRef.current === decoder && decoder.state !== "closed") configRef.current = config;
      return config;
    };
    /**
     * N5：只解码当前 GOP 的关键帧——帧号吸附到 GOP 首帧，只取这一帧自己的页。
     * 关键帧直接显示（不是「重建解码状态的中间帧」）；时间戳可能往回走（循环、往回拖），所以每帧 reset。
     * 解码器里从此只有这一个关键帧：回到逐帧模式时由上面的订阅把 needsKeyRef 置位，下一轮重新同步。
     *
     * 这一轮不看「被新一轮取代」，只看解码器还在不在：取一帧的时间可能比提交间隔（100ms）长，
     * 照常取代的话每一轮都在半路被丢弃，一帧都出不来。晚一点的关键帧也要显示，取回时播放头已经走进
     * 下一个 GOP 也无妨（面板的轮次本身是串行的，不会乱序）。真正的跳转由下面 effect 开头的取代处理。
     */
    const decodeKeyframeOnly = async () => {
      supersedeRef.current = supersede;
      const gone = () => cancelled || decoder.state === "closed";
      const first = pkg ? pkg.gop_first_frame(frameIndex) : await source.gop_first_frame(trackId, frameIndex);
      if (gone()) return;
      if (first === lastFrameRef.current) {
        playbackGate.ready(view); // 还在同一个 GOP：关键帧已经画着
        return;
      }
      const config = await ensureDecoderConfig();
      if (gone()) return;
      const pkt = await fetchKeyPacket(first);
      if (gone() || !pkt) return;
      const ptsUs = rememberPts(pkt.pts);
      minOutputPtsRef.current = Number.NEGATIVE_INFINITY;
      catchingUpRef.current = false;
      lastDecodedPtsRef.current = Number.NEGATIVE_INFINITY;
      lastTargetPtsRef.current = ptsUs;
      pressure.reset(view);
      decoder.reset();
      decoder.configure(config);
      decoder.decode(videoChunk(pkt, ptsUs));
      lastFrameRef.current = first;
      needsKeyRef.current = true;
      failStreakRef.current = 0;
      noteNetOk();
      settleWhenDrained();
    };
    decodeQueueRef.current = decodeQueueRef.current.then(() => profAsync("视频解码", async () => { // i18n-ignore：profAsync 热点标签，只进控制台 / 扩展 API（开发者诊断），不是界面文字
      try {
        if (stale()) return;
        // A cold wall must never display a mixture of approximate keyframes
        // and precise samples. Each track keeps its own indexed PTS.
        const coldMulti = !playingRef.current && !keyOnlyRef.current &&
          group.displayedPts === undefined && session.joinStartup(group);
        // 播放头闸门：目标帧画出来之前算「在等」（出画在 outputFrame 里上报）。
        // 带宽不够、播放中拖动时播放头不再跑到画面前面
        playbackGate.wait(trackId, view, indexedTarget === undefined ? undefined : Math.trunc(indexedTarget / 1000));
        const target = indexedTarget ?? (pkg ? pkg.frame_pts(frameIndex) : await source.frame_pts(trackId, frameIndex));
        if (stale()) return;
        wantPtsRef.current = Math.trunc(target / 1000);
        // A busy media thread can deliver the loop IDR just after the
        // clock's wrap deadline. Give it one short turn before throwing
        // away a complete decoder queue and requesting the key again.
        // Keep the previous lap fenced until we actually own the frame.
        // The wrap marker lasts one rAF. The next ordinary tick can still
        // request this exact sample while the key is in flight. Only a seek
        // or another wrap changes its generation.
        if (handover && ahead.waitingForLoop && playingRef.current &&
            !needsKeyRef.current && generation === seekGeneration()) {
          let timer: number | undefined;
          try {
            const remaining = Math.max(0, handover.deadline - performance.now());
            const limit = new Promise<void>(resolve => { timer = window.setTimeout(resolve, remaining); });
            await Promise.race([ahead.nextOutput(true), superseded(), limit]);
          } finally { window.clearTimeout(timer); }
          if (stale()) return;
        }
        pendingWrap.current = undefined;
        // A same-index seek can replace the wrap while the decoder queue
        // drains. Check the current range in this source's clock as well.
        if (primedWrap && (!pkg || !playingRef.current || generation !== seekGeneration() ||
            frameAt(pkg, loopAtRequest!.startNs + sourceShiftNs, trackId) !== lastFrameRef.current))
          needsKeyRef.current = true;
        const resumed = primedWrap && pkg && !needsKeyRef.current && !keyOnlyRef.current
          ? ahead.resumeLoop(frameIndex, pkg.gop_first_frame(frameIndex)) : undefined;
        if (resumed !== undefined) {
          ceiling.current = lastDecodedPtsRef.current = lastTargetPtsRef.current = resumed.pts;
          minOutputPtsRef.current = wantPtsRef.current;
          // Show the new lap now. The gate still waits for the target PTS.
          group.publish(resumed.frame, configRef.current?.codec);
        }
        const primed = ahead.hasLoopKey;
        if (advancing && !wrapping && !needsKeyRef.current && requestedGeneration.current === seekGeneration() && needsProgress()) {
          const floor = Math.max(minOutputPtsRef.current, group.displayedPts ?? -Infinity);
          const due = ahead.takeDueBefore(frameIndex, floor, wantPtsRef.current);
          if (due) {
            minOutputPtsRef.current = due.timestamp;
            group.publish(due, configRef.current?.codec);
          }
        }
        const ready = ahead.take(frameIndex, primedWrap);
        // A seek, edited range or late tick may miss the prepared key. The
        // decoder is already on a different GOP and cannot accept old deltas.
        // If the IDR has not arrived yet, reset before lowering the PTS
        // floor. An in-flight tail output must never paint over the new lap.
        if (primed && (!ready || (wrapping && !ready.frame))) needsKeyRef.current = true;
        if (ready && !needsKeyRef.current && !keyOnlyRef.current) {
          noteNetOk();
          lastTargetPtsRef.current = ready.pts;
          // A decoder under load may still be returning the previous sample.
          // Raise the floor only on an actual paint or precise paused seek.
          if (wrapping) ceiling.current = lastDecodedPtsRef.current = ready.pts;
          if (ready.frame || !playingRef.current) minOutputPtsRef.current = ready.pts;
          // Feed the wall's decoders before uploading nine HD textures.
          // Yield only to sibling microtasks in this clock tick, never wait
          // for I/O or the next animation frame before showing due pixels.
          const filling = ready.frame && playingRef.current && denseWall && !loopAtRequest
            ? prepareNext() : undefined;
          if (filling) await Promise.resolve();
          if (stale()) {
            ready.frame?.close();
            await filling;
            return;
          }
          if (ready.frame) group.publish(ready.frame, configRef.current?.codec);
          else if (!playingRef.current) scheduleIdleFlush(myRun, ready.pts);
          // A second decoded frame can become the head only after take().
          stageReady();
          // A decoded surface held by the same-PTS batch already has a
          // presentation deadline. Do not arm a drain timer for every lane.
          if (ready.frame && group.batch?.holding(group, ready.pts)) playbackGate.submitted(view);
          else settleWhenDrained();
          await (filling ?? prepareNext());
          return;
        }
        ready?.frame?.close();
        discardAhead();
        if (keyOnlyRef.current) {
          await decodeKeyframeOnly();
          return;
        }
        const prevFrame = lastFrameRef.current;
        const delta = frameIndex - prevFrame;
        if (!playingRef.current && wallSource && source.video_frame_batch && prevFrame >= 0 && Math.abs(delta) > 1) {
          // A paused scrub otherwise fans each transient target out to every
          // camera. Preserve the displayed frame until the pointer settles.
          // First paint, frame stepping and playback stay on the direct path.
          await new Promise<void>(resolve => {
            const id = window.setTimeout(resolve, 80);
            void superseded().then(() => { clearTimeout(id); resolve(); });
          });
          if (stale()) return;
        }
        // 小步前进（含播放时略微跳帧）：只需要顺序补喂缺失的帧，
        // 绝不能走"从 GOP 关键帧重解码 + flush"——那会周期性卡死并导致高并发下活锁。
        const resyncBecauseKey = needsKeyRef.current;
        const smallForward = prevFrame >= 0 && delta >= 1 && delta <= 16 && decoder.state === "configured" && !resyncBecauseKey;

        if (smallForward) {
          // Keep one frame of presentation slack for hardware reorder. Older
          // dependencies still decode, but do not repaint every canvas.
          if (playingRef.current && pkg && delta > 1 && resumed === undefined) {
            const previous = Math.trunc(pkg.frame_pts(frameIndex - 1) / 1000);
            const last = lastTargetPtsRef.current;
            if (advancing && !wrapping && last < previous && last >= minOutputPtsRef.current &&
                last > (group.displayedPts ?? -Infinity) && wantPtsRef.current - last <= 220_000)
              lateDemand.current = last;
            minOutputPtsRef.current = previous;
          }
          if (!playingRef.current && (coldMulti || catchingUpRef.current || delta > 1)) {
            const targetPts = pkg ? pkg.frame_pts(frameIndex) : await source.frame_pts(trackId, frameIndex);
            if (stale()) return;
            minOutputPtsRef.current = Math.trunc(targetPts / 1000);
            catchingUpRef.current = true;
          }
          let lastPtsUs = lastTargetPtsRef.current;
          // Request adjacent packets together within a GOP. Submit in decode order.
          const start = pkg && delta > 1 ? Math.max(prevFrame + 1, pkg.gop_first_frame(frameIndex)) : prevFrame + 1;
          // If the reduced window ran dry, keep the same compressed batch
          // as ordinary lookahead. Only the first packet goes to the codec.
          const refill = start === frameIndex && playingRef.current && !wrapping && pressure.speculativeLimit() === 1;
          const through = pkg && (refill || start < frameIndex || !playingRef.current || wrapping) && source.video_frame_batch;
          // If a pending batch starts here, consume it first. Fanning out all
          // dependencies now would duplicate its remaining worker reads.
          const run = !through && start < frameIndex && pkg && !packets.pending(start)
            ? await Promise.all(Array.from({length: frameIndex - start + 1}, (_, i) => fetchPacket(start + i))) : null;
          let batch: VideoFramePacket[] | null = null;
          // A long rAF can otherwise submit several dependencies per camera
          // in a single turn. Share one finite wait across the entire run.
          const paced = denseWall && playingRef.current && pkg && !wrapping && delta > 1;
          const periodMs = paced ? (target - pkg.frame_pts(prevFrame)) / (1e6 * delta) : 0;
          let until: number | undefined;
          for (let i = start; i <= frameIndex; i++) {
            if (stale()) return;
            if (paced && pressure.backedUp(view, performance.now(), periodMs)) {
              const now = performance.now();
              until ??= now + 24;
              if (now < until) {
                await pressure.waitForOutput(view, superseded(), until - now);
                if (stale() || cancelled) return;
              }
            }
            // Consume any queued dependencies first. A delayed clock tick
            // needs one ordered worker batch, not an RPC for every camera
            // and every intermediate frame. Paused steps only read a prefix.
            let pkt = batch?.shift() ?? run?.[i - start];
            const ns = chunks && playingRef.current ? pkg?.frame_pts(i) : undefined;
            const cached = ns === undefined ? undefined : chunks?.get(view, i, Math.trunc(ns / 1000));
            if (cached && ns !== undefined) {
              if (!pkt) packets.take(i);
              lastPtsUs = rememberPts(ns);
              decode(decoder, cached);
            } else {
              if (!pkt && through) {
                pkt = packets.take(i);
                if (!pkt && !packets.pending(i)) {
                  const end = playingRef.current && !wrapping ? undefined : frameIndex;
                  batch = await Promise.race([
                    packets.start(i, () => through.call(source, trackId, i, refill ? 8 : frameIndex - i + 1, end)),
                    superseded().then(() => null),
                  ]);
                  if (stale() || !batch?.length) return;
                  pkt = batch.shift();
                  if (refill) packets.fill(i + 1, batch);
                }
              }
              pkt ??= await fetchPacket(i);
              if (stale() || !pkt) return;
              lastPtsUs = rememberPts(pkt.pts);
              decode(decoder, encodePacket(i, pkt, lastPtsUs));
            }
            lastFrameRef.current = i;
            // Give sibling cameras their turn on this dependency before
            // running through another cached packet. No extra display tick.
            if (paced && i < frameIndex) await Promise.resolve();
          }
          lastTargetPtsRef.current = lastPtsUs;
          catchingUpRef.current = false;
          failStreakRef.current = 0;
          noteNetOk();
          if (!playingRef.current) scheduleIdleFlush(myRun, lastPtsUs);
          settleWhenDrained();
          await prepareNext();
          return;
        }

        // seek / 首帧 / 恢复型 resync：先拉齐首关键帧与元数据，再 reset+configure 并立刻喂入关键帧。
        // 这样若在异步拉帧期被下一帧 stale() 取代，不会破坏解码器状态，也不会陷入 RST->CFG 活锁。
        const first = pkg ? pkg.gop_first_frame(frameIndex) : await source.gop_first_frame(trackId, frameIndex);
        if (stale()) return;
        const resumeKey = playingRef.current && resyncBecauseKey && first === prevFrame && delta > 0;
        if (!resumeKey) packets.clear();
        const firstConfig = !configRef.current;
        const nextConfig = await ensureDecoderConfig();
        if (stale()) return;

        // N5（暂停态）：先只取关键帧自己的页并显示出来，再补全 GOP 解到目标帧。
        // 整个 GOP 在弱网上要一秒多，先出一帧近似画面，用户马上知道点到了哪里
        const keyFirst = !playingRef.current && first !== frameIndex && !!source.keyframe_packet;
        // The displayed frame at a paused GOP boundary has no dependencies.
        const onlyKey = !playingRef.current && first === frameIndex;
        // Request a single bounded GOP prefix for a cold wall or loop. At a
        // paused keyframe boundary keep the one-page, key-only read.
        const batchStart = (wrapping || (coldMulti && first !== frameIndex) ||
          (wallSource && playingRef.current && decoder.state === "unconfigured")) &&
          !!source.video_frame_batch && frameIndex >= first;
        // 补全 GOP 的第一个请求马上发出（不等关键帧出画）：少一个往返，目标帧不比整 GOP 取法慢
        const fetchRun = async (start: number) => {
          // Changing quality during playback also starts a decoder mid-GOP.
          // Batch only the dependencies up to the requested frame.
          if (!source.video_frame_batch || resumeKey || (!keyFirst && !wallSource && !batchStart)) {
            const packet = await fetchPacket(start);
            return packet ? [packet] : null;
          }
          return Promise.race([
            source.video_frame_batch(trackId, start, Math.min(frameIndex - start + 1, 16),
              batchStart || (keyFirst && wallSource) ? frameIndex : undefined),
            superseded().then(() => null),
          ]);
        };
        let batch = batchStart ? await fetchRun(first) : null;
        const firstPkt = batchStart ? batch?.shift() :
          keyFirst || onlyKey ? await fetchKeyPacket(first) : await fetchPacket(first);
        if (stale() || !firstPkt) return;
        const restFirst = keyFirst && !batchStart ? fetchRun(first + 1) : null;
        // A superseding seek can leave the preview path before it awaits this request.
        void restFirst?.catch(() => {});
        const targetPts = first === frameIndex ? firstPkt.pts : pkg ? pkg.frame_pts(frameIndex) : await source.frame_pts(trackId, frameIndex);
        if (stale()) return;
        const targetPtsUs = Math.trunc(targetPts / 1000);
        const keyPtsUs = rememberPts(firstPkt.pts);

        // 同步执行 configure/reset + 首个关键帧 decode（中间无 await，保证状态单调前进）
        // 先出关键帧时显示门槛先放在关键帧，等它出画再抬到目标帧
        const previewKey = !coldMulti && keyFirst && group.canPreviewKeyframe(keyPtsUs, targetPtsUs);
        minOutputPtsRef.current = previewKey ? keyPtsUs : targetPtsUs;
        catchingUpRef.current = true;
        lastDecodedPtsRef.current = Number.NEGATIVE_INFINITY;
        lastTargetPtsRef.current = targetPtsUs;
        pressure.reset(view);
        if (firstConfig) {
          decoder.configure(nextConfig);
        } else {
          decoder.reset();
          decoder.configure(nextConfig);
        }
        lastFrameRef.current = -1;
        needsKeyRef.current = true;

        const keyChunk = videoChunk(firstPkt, keyPtsUs);
        decode(decoder, keyChunk);
        lastFrameRef.current = first;
        needsKeyRef.current = false;

        if (previewKey) {
          // A decoder may hold the keyframe waiting for a subsequent input.
          // Flush for the preview, then re-seed the decoder before any delta:
          // WebCodecs requires a key chunk after every flush, including success.
          for (let i = 0; i < 8 && lastDecodedPtsRef.current < keyPtsUs; i++) await new Promise((r) => setTimeout(r, 4));
          if (stale()) return;
          if (lastDecodedPtsRef.current < keyPtsUs) {
            needsKeyRef.current = true;
            try {
              await decoder.flush();
            } catch {
              if (stale()) return;
              decoder.reset();
              decoder.configure(nextConfig);
            }
            if (stale()) return;
            minOutputPtsRef.current = targetPtsUs;
            decode(decoder, keyChunk);
            needsKeyRef.current = false;
          }
          // 关键帧到目标帧之间的输出只用于重建解码状态，不显示
          minOutputPtsRef.current = targetPtsUs;
        }

        for (let i = first + 1; i <= frameIndex; i++) {
          if (stale()) return;
          if (!batch?.length) batch = await (i === first + 1 && restFirst ? restFirst : fetchRun(i));
          const pkt = batch?.shift();
          if (stale() || !pkt) return;
          decode(decoder, videoChunk(pkt, rememberPts(pkt.pts)));
          lastFrameRef.current = i;
        }
        catchingUpRef.current = false;
        failStreakRef.current = 0;
        noteNetOk();
        // 播放态绝不 flush（避免置位 needsKeyRef 导致下一帧又 reset）；
        // 暂停态仅在短空闲后解码器仍未吐出目标帧时补一次 flush。
        if (!playingRef.current) {
          const cold = denseWall && firstConfig;
          scheduleIdleFlush(myRun, targetPtsUs, cold && first === frameIndex ? "key" : cold && coldMulti ? "prefix" : undefined);
        }
        settleWhenDrained();
        await prepareNext();
      } catch (e) {
        // 这一轮失败了：不让闸门继续等（被新一轮取代时由那一轮负责）
        if (!stale()) {
          session.cancelStartup(group);
          playbackGate.ready(view);
        }
        // W2：取数失败（HTTP 状态、断网）按次数与时间退避重发，被新一轮取代的那次失败也算数
        if (isNetError(e)) {
          if (decoderRef.current === decoder && decoder.state !== "closed") noteNetFail(e);
          return;
        }
        if (!stale()) {
          lastFrameRef.current = -1;
          needsKeyRef.current = true;
          console.warn("[video-err-raw]", String(e).slice(0, 200), "track", trackId, "frame", frameIndex);
          failStreakRef.current += 1;
          if (/Unsupported HEVC/i.test(String(e)) || failStreakRef.current >= 3) group.fail(String(e));
        }
      }
    }));
  };

  // Submit directly to the serialized decode queue. No React commit per video frame.
  useEffect(() => { submit.current = requestFrame; });
  useEffect(() => onSharedDeviceLost(unexpected => {
    // A GPU-process crash can turn a retained decoder surface black. Only the
    // producer re-decodes, using the last requested index even on a memoized wall.
    const target = requested.current;
    if (!unexpected || !decoderRef.current || target < 0) return;
    discardAhead();
    lastFrameRef.current = -1;
    needsKeyRef.current = true;
    requested.current = -1;
    submit.current(target);
  }), [source, trackId]);
  useEffect(() => {
    requested.current = -1;
    // A memoized view retains its initial fallback during playback. A retry
    // or a promoted producer must rejoin the current clock instead.
    const current = retrySeq && playing && pkg && fallback >= 0
      ? frameAt(pkg, getPlayheadValue() + sourceShiftNs, trackId) : undefined;
    submit.current(current ?? fallback);
  }, [source, trackId, retrySeq]);
  useEffect(() => {
    if (!playing || !pkg) submit.current(fallback);
  }, [playing, pkg, fallback, keyOnly]);
  useEffect(() => {
    if (!playing || !pkg || fallback < 0) return;
    return subscribePlayhead(head => {
      if (!decoderRef.current) return;
      const index = frameAt(pkg, head + sourceShiftNs, trackId);
      if (index != null) submit.current(index);
    });
  }, [playing, pkg, trackId, sourceShiftNs, fallback < 0]);

  /** W2：取到数了——清掉退避重试的计时，状态栏那一笔销掉 */
  const noteNetOk = () => {
    const nf = netFailRef.current;
    if (nf.timer) {
      clearTimeout(nf.timer);
      nf.timer = null;
    }
    nf.count = 0;
    nf.since = 0;
    if (nf.held) {
      nf.held = false;
      releaseNetFault();
    }
  };

  /** W2：一次取数失败。暂停时播放头不动、effect 没有机会再跑，所以自己定时重发；播放中播放头
   *  每换一帧都会再试，失败的次数涨得很快——要连续取不到满 NET_FAIL_MS 才算真断了。 */
  const noteNetFail = (e: unknown) => {
    const nf = netFailRef.current;
    nf.count += 1;
    if (!nf.since) nf.since = performance.now();
    if (nf.count >= 3 && performance.now() - nf.since >= NET_FAIL_MS) {
      // 连续取不到：交给用户。登记到状态栏（那里有全局的重试），解除前不再取数
      nf.blocked = true;
      if (!nf.held) {
        nf.held = true;
        holdNetFault(errorText(e));
      }
      setDecoderError(String(e));
      return;
    }
    if (!nf.timer) {
      nf.timer = setTimeout(() => {
        nf.timer = null;
        setRetrySeq((n) => n + 1);
      }, Math.min(NET_RETRY_MAX_MS, NET_RETRY_BASE_MS * 2 ** (nf.count - 1)));
    }
  };

  /** W2：重试——面板遮罩上的按钮、状态栏的「重试」都走这里：清掉遮罩，重新取当前这一帧 */
  const retryFetch = useCallback(() => {
    const nf = netFailRef.current;
    nf.blocked = false;
    nf.count = 0;
    nf.since = 0;
    if (nf.held) {
      nf.held = false;
      releaseNetFault();
    }
    decoderErrRef.current = false;
    failStreakRef.current = 0;
    setErrorMsg("");
    setRetrySeq((n) => n + 1);
  }, []);
  useEffect(() => onRetryAll(retryFetch), [retryFetch]);
  useEffect(() => {
    const nf = netFailRef.current;
    return () => {
      // A connection's backoff and status entry only belong to its track.
      if (nf.timer) clearTimeout(nf.timer);
      if (nf.held) releaseNetFault();
      nf.timer = null;
      nf.held = nf.blocked = false;
      nf.count = nf.since = 0;
    };
  }, [source, trackId]);

  /** J2：开始/停止录制当前画面（播放中录制，实时时长）；停止时下载 WebM */
  const toggleRecording = () => {
    if (recording) {
      recorderRef.current?.stop();
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas || typeof MediaRecorder === "undefined") {
      setUiError(t("video.errorRecorder"));
      return;
    }
    let capture: MediaStream | undefined;
    try {
      const mime = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find((m) =>
        MediaRecorder.isTypeSupported(m),
      );
      const stream = capture = canvas.captureStream(30);
      prepareMediaCapture(canvas);
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      rec.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        const blob = new Blob(chunks, { type: "video/webm" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `xv-video-${Math.round(Date.now() / 1000)}.webm`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        if (recorderRef.current === rec) setRecording(false);
      };
      rec.start(200);
      trackCapture(rec);
      recorderRef.current = rec;
      setRecording(true);
    } catch (e) {
      capture?.getTracks().forEach(track => track.stop());
      setUiError(String(e).slice(0, 160));
    }
  };

  // 卸载时停止录制
  useEffect(() => {
    return () => {
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        recorderRef.current.stop();
      }
    };
  }, [canvasKey]);

  return (
    <div data-xv-video={trackId} style={{ position: "relative", background: "var(--xv-canvas-video)", height: "100%", minHeight: 0 }}>
      <canvas
        key={canvasKey} data-media-kind="video" data-media-decoder="webcodecs"
        hidden={fallback < 0}
        ref={canvasRef}
        style={{ width: "100%", height: "100%", objectFit: "contain", display: fallback < 0 ? "none" : "block" }}
      />
      <Button
        variant="ghost"
        size="sm"
        icon="download"
        className={recording ? undefined : "xv-video-export"}
        aria-label={recording ? t("video.exportStop") : t("video.exportStart")}
        title={recording ? t("video.exportStopTitle") : t("video.exportStartTitle")}
        disabled={!recording && (fallback < 0 || !painted || painted !== canvasRef.current || !!errorMsg)}
        active={recording}
        onClick={toggleRecording}
        style={{ position: "absolute", top: 4, right: 4, background: "color-mix(in srgb, var(--xv-bg-elevated) 85%, transparent)", color: recording ? "var(--xv-danger)" : "var(--xv-text-dim)" }}
      >
        {recording ? t("video.recording") : t("video.export")}
      </Button>
      {fallback < 0 && <span className="xv-panel-status" role="status">{t("panel.waitFirstFrame")}</span>}
      {keyOnly && (
        <span className="xv-video__keyonly" role="status" title={t("video.keyframesOnlyHint")}>
          {t("video.keyframesOnly")}
        </span>
      )}
      {errorMsg && (() => {
        // W2：取数失败（HTTP 状态、断网）给原因、建议和重试；其余按解码错误呈现
        const net = isNetError(errorMsg);
        const { reason, suggestion } = net ? netErrorPresentation(errorMsg) : decodeErrorPresentation(errorMsg);
        return (
          <div
            role="alert"
            data-neterror-kind={net ? netErrorPresentation(errorMsg).kind : undefined}
            style={{
              position: "absolute",
              inset: 0,
              display: "grid",
              placeItems: "center",
              background: "color-mix(in srgb, var(--xv-bg-elevated) 88%, transparent)",
              padding: "var(--xv-space-16)",
              textAlign: "center",
            }}
          >
            <div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "var(--xv-space-6)", color: "var(--xv-danger)", fontSize: "var(--xv-font-size-sm)" }}>
                <Icon name="warning" size={14} />
                {reason}
              </div>
              {suggestion && (
                <div style={{ marginTop: "var(--xv-space-4)", color: "var(--xv-text-dim)", fontSize: "var(--xv-font-size-xs)" }}>
                  {suggestion}
                </div>
              )}
              {net && (
                <div style={{ marginTop: "var(--xv-space-8)" }}>
                  <Button size="sm" onClick={retryFetch}>
                    {t("neterr.retry")}
                  </Button>
                </div>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
}
