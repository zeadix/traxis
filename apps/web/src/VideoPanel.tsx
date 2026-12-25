import {trackCapture} from "./updateTasks";
import {useMediaSurface} from "./gpu/useMediaSurface";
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
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Icon } from "./ui/Icon";
import { Button } from "./ui/Button";
import { profAsync } from "./perf";
import {
  avcCodecString,
  buildAvcC,
  buildHvcC,
  hevcCodecString,
  lengthPrefixedToNals,
  toBigEndianLengths,
} from "./codec-config";
import { onSharedDeviceLost, prepareMediaCapture } from "./gpu/video-pipeline";
import type { FrameSource, VideoFramePacket } from "./frame-source";
import { playbackGate } from "./playbackGate";
import { isKeyframesOnly, subscribeKeyframesOnly } from "./videoMode";
import { getPlayheadValue, subscribePlayhead } from "./playheadStore";
import { getLocale, subscribeLang, t } from "./i18n";
import { visualFeedback } from "./scene/feedback";
import { errorText, holdNetFault, isNetError, onRetryAll, releaseNetFault } from "./netError";
import { netErrorPresentation } from "./netErrorText";

export interface VideoPanelProps {
  mediaRenderer?: unknown;
  wallSource?: FrameSource;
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
/** W2：取数失败的退避重试——先按 400ms 起翻倍自己重发，连续取不到满 1.5 秒才出遮罩交给用户 */
const NET_RETRY_BASE_MS = 400;
const NET_RETRY_MAX_MS = 2000;
const NET_FAIL_MS = 1500;

// One WASM frame-table lookup per clock tick for all visible cameras.
const positions = new WeakMap<XvpPackage, { time: number; frames: Record<number, number> }>();
// WebCodecs reports microseconds. Retain the source PTS for projection, so
// truncating a timestamp cannot move a scene lookup to the previous sample.
// Decoder clones share the track and therefore the same bounded time map.
const sourcePts = new WeakMap<object, Map<number,number>>();

export function VideoPanel({ mediaRenderer, wallSource, onPlaybackError, pkg, source, trackId, frameIndex: fallback, playing = false, sourceShiftNs=0 }: VideoPanelProps) {
  // WallVideo skips parent renders while playing. Refresh its labels independently.
  useSyncExternalStore(subscribeLang, getLocale);
  const [view] = useState(() => Symbol("video-view"));
  const group = sessionFor(source).track(trackId);
  const joinedGroup = useRef<typeof group | null>(null);
  const rememberPts = (ns: number) => {
    const us=Math.trunc(ns/1000);
    let times=sourcePts.get(group);
    if (!times) { times=new Map(); sourcePts.set(group,times); }
    if (times.size>=128) times.delete(times.keys().next().value!);
    times.set(us,ns);
    return us;
  };
  const submit = useRef<(index: number) => void>(() => {});
  const requested = useRef(-1);
  const [packets] = useState(() => new PacketWindow());
  // At most one decoded frame ahead, owned by the producer. Clones are
  // distributed only after the shared clock requests the corresponding PTS.
  const ahead = useRef<{index:number; pts:number; frame?:VideoFrame} | null>(null);
  const discardAhead = () => {
    ahead.current?.frame?.close();
    ahead.current = null;
  };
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
    if (!canvas.dataset.ptsUs) setPainted(canvas);
    if (group.codec) canvas.dataset.mediaCodec = group.codec;
    canvas.dataset.ptsNs = String((sourcePts.get(group)?.get(timestamp) ?? timestamp*1000) - sourceShiftNs);
    canvas.dataset.ptsUs = String(timestamp - sourceShiftNs / 1000);
    if (sourceShiftNs) canvas.dataset.sourcePtsUs = String(timestamp);
    sessionFor(source).presented(trackId);
    if(wallSource && wallSource!==source) sessionFor(wallSource).presented(trackId);
  };
  const {canvasRef, canvasKey, present} = useMediaSurface({
    kind: "video", source: group, preference: mediaRenderer, wall: wallSource,
    // A joining mirror gets its initial frame from join() itself.
    current: () => joinedGroup.current === group ? group.currentFrame() : undefined,
    displayed: presented,
    error: error => setUiError(String(error)),
  });
  const outputFrame = (frame: VideoFrame) => {
    if (decoderErrRef.current) {
      decoderErrRef.current = false;
      setErrorMsg("");
    }
    lastDecodedPtsRef.current = frame.timestamp;
    // 关键帧到目标帧之间的输出仅用于重建解码状态，不应显示。
    if (frame.timestamp < minOutputPtsRef.current) {
      frame.close();
      return;
    }
    if (ahead.current?.pts === frame.timestamp) {
      ahead.current.frame?.close();
      ahead.current.frame = frame;
      return;
    }
    group.publish(frame, configRef.current?.codec);
  };
  const receive = (frame: VideoFrame) => {
    if (decoderErrRef.current) {
      decoderErrRef.current = false;
      setErrorMsg("");
    }
    const timestamp = frame.timestamp;
    present(frame);
    // 播放头闸门放行。渲染路径还没定下来时也放行：等它的时间很短，不值得让整个播放停下来等一幅画
    if (timestamp >= wantPtsRef.current) playbackGate.ready(view);
  };
  // J2 片段导出：录制中状态 + recorder/chunks 引用
  const [recording, setRecording] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  /**
   * 喂完目标帧后，等解码器把队列消化掉就放行播放头闸门。
   * 不能只认「目标帧已出画」：有的码流输出比喂入晚一帧（重排序），解码器要等到下一帧喂进来才吐上一帧——
   * 播放头一旦被挡住就没有下一帧，闸门会把每一帧都当成在等。队列空了说明数据到位了，这一帧迟早会画出来；
   * 解码器把这一帧丢了（没吐出）的情况也一并覆盖。被新一轮取代时由那一轮负责。
   */
  const settleWhenDrained = () => {
    const run = decodeRunRef.current;
    const decoder = decoderRef.current;
    if (!decoder) return;
    const check = () => {
      if (decodeRunRef.current !== run) return;
      if (decoder.state !== "configured" || decoder.decodeQueueSize === 0) {
        playbackGate.ready(view);
        return;
      }
      window.setTimeout(check, 16);
    };
    window.setTimeout(check, 0);
  };
  // 同一解码器的 reset、decode 和 flush 必须串行；只保留最新请求。
  const decodeRunRef = useRef(0);
  const decodeQueueRef = useRef<Promise<void>>(Promise.resolve());
  const failStreakRef = useRef(0);
  const needsKeyRef = useRef(false);
  useEffect(
    () =>
      subscribeKeyframesOnly((on) => {
        if (on) packets.clear();
        keyOnlyRef.current = on;
        setKeyOnly(on);
        // 回到逐帧模式：解码器里只有上次出的那个关键帧，下一轮从关键帧重新同步
        if (!on) needsKeyRef.current = true;
      }),
    [],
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
  const scheduleIdleFlush = (expectedRun: number, targetPtsUs: number) => {
    cancelIdleFlush();
    if (playingRef.current) return;
    if (lastDecodedPtsRef.current >= targetPtsUs) return;
    flushTimerRef.current = window.setTimeout(() => {
      flushTimerRef.current = null;
      if (expectedRun !== decodeRunRef.current || playingRef.current) return;
      if (lastDecodedPtsRef.current >= targetPtsUs) return;
      decodeQueueRef.current = decodeQueueRef.current.then(async () => {
        const dec = decoderRef.current;
        if (!dec || dec.state !== "configured") return;
        if (expectedRun !== decodeRunRef.current || playingRef.current) return;
        if (lastDecodedPtsRef.current >= targetPtsUs) return;
        try {
          needsKeyRef.current = true;
          await dec.flush();
        } catch {
          lastFrameRef.current = -1;
          needsKeyRef.current = true;
        }
      });
    }, 45);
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
    let decoder: VideoDecoder | undefined;
    let joined = false;
    const leave = group.join({
      receive, error: setDecoderError,
      promote() {
        if (!("VideoDecoder" in window)) return group.fail(t("video.errorWebCodecs"));
        try {
          decoder = new VideoDecoder({
            output: outputFrame,
            error: (e) => group.fail(e.message),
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
    if (!playing) packets.clear();
    if (playing) {
      cancelIdleFlush();
    } else if (lastDecodedPtsRef.current < lastTargetPtsRef.current) {
      scheduleIdleFlush(decodeRunRef.current, lastTargetPtsRef.current);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);

  const requestFrame = (frameIndex: number) => {
    const decoder = decoderRef.current;
    if (!decoder || frameIndex < 0 || requested.current === frameIndex) return;
    requested.current = frameIndex;
    // W2：取数失败已交给用户（遮罩 + 状态栏的重试），在那之前不再取数——不对着出错的服务器一直重发
    if (netFailRef.current.blocked) return;
    cancelIdleFlush();
    const myRun = ++decodeRunRef.current;
    const stale = () => myRun !== decodeRunRef.current || decoder.state === "closed";
    let supersede = () => {};
    const superseded = new Promise<void>((r) => {
      supersede = r;
    });
    // N5：只出关键帧的模式下，小步前进不取代在途的那一轮（它取回的关键帧照样要显示）；真正的跳转才取代
    const jumpUs = Math.abs((getPlayheadValue()+sourceShiftNs) / 1000 - lastTargetPtsRef.current);
    if (!keyOnlyRef.current || jumpUs > KEY_SEEK_US) supersedeRef.current?.();
    supersedeRef.current = supersede;
    const fetchPacket = async (idx: number): Promise<VideoFramePacket | null> => {
      const cached = packets.take(idx);
      if (cached) return cached;
      const pkt = source.video_frame_packet
        ? source.video_frame_packet(trackId, idx)
        : (async () => {
            const bytes = await source.video_frame(trackId, idx);
            return { bytes, isKey: await source.frame_is_keyframe(trackId, idx), pts: await source.frame_pts(trackId, idx) };
          })();
      // 被新一轮取代时立刻返回 null：不等旧目标的数据
      return Promise.race([pkt, superseded.then(() => null)]);
    };
    // A speculative packet must not open a new GOP, initiate a seek or
    // turn a failed read into a playback error before that frame is needed.
    const prepareNext = async () => {
      if (!pkg || !playingRef.current || keyOnlyRef.current || stale() || decoder.decodeQueueSize > 2) return;
      const next = frameIndex + 1;
      try {
        if (next >= pkg.frame_first(trackId) + pkg.frame_count(trackId) ||
            pkg.gop_first_frame(next) !== pkg.gop_first_frame(frameIndex)) return;
        const pts = Math.trunc(pkg.frame_pts(next) / 1000);
        if (pts <= wantPtsRef.current) return;
        let packet = packets.take(next);
        if (!packet && wallSource && source.video_frame_batch) {
          // The worker stops at this GOP's end. Retain encoded bytes only,
          // keeping the same one-frame decoded lookahead as single-camera playback.
          const batch = await Promise.race([
            source.video_frame_batch(trackId, next, 8),
            superseded.then(() => null),
          ]);
          if (!batch?.length || stale() || !playingRef.current || keyOnlyRef.current || needsKeyRef.current) return;
          packet = batch[0];
          packets.fill(next + 1, batch.slice(1));
        }
        packet ??= (await fetchPacket(next)) ?? undefined;
        if (!packet || stale() || !playingRef.current || keyOnlyRef.current || needsKeyRef.current) return;
        const chunk = new EncodedVideoChunk({
          type: packet.isKey ? "key" : "delta",
          timestamp: rememberPts(packet.pts),
          data: toBigEndianLengths(packet.bytes),
        });
        ahead.current = { index: next, pts };
        decoder.decode(chunk);
        lastFrameRef.current = next;
      } catch { discardAhead(); /* demand path will retry */ }
    };
    /** N5：只取这一帧自己的页（不等整个 GOP）；帧源没有这个能力时走整 GOP */
    const fetchKeyPacket = async (idx: number): Promise<VideoFramePacket | null> => {
      if (!source.keyframe_packet) return fetchPacket(idx);
      return Promise.race([source.keyframe_packet(trackId, idx), superseded.then(() => null)]);
    };
    /** 解码器配置：首次用时从 extradata 构造（HEVC 要先探测支持），之后复用。 */
    const ensureDecoderConfig = async (): Promise<VideoDecoderConfig> => {
      if (configRef.current) return configRef.current;
      const extradata = await source.video_extradata(trackId);
      const nals = lengthPrefixedToNals(extradata);
      const isAvc = nals.length > 0 && (nals[0][0] & 0x1f) === 7;
      if (isAvc) {
        configRef.current = { codec: avcCodecString(extradata), description: buildAvcC(extradata), optimizeForLatency: true };
      } else {
        const hevcCodec = hevcCodecString(extradata);
        const supported = await VideoDecoder.isConfigSupported({ codec: hevcCodec, optimizeForLatency: true });
        if (!supported.supported) throw new Error("Unsupported HEVC");
        configRef.current = { codec: hevcCodec, description: buildHvcC(extradata), optimizeForLatency: true };
      }
      return configRef.current;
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
      const gone = () => decoder.state === "closed";
      const first = pkg ? pkg.gop_first_frame(frameIndex) : await source.gop_first_frame(trackId, frameIndex);
      if (gone()) return;
      if (first === lastFrameRef.current) {
        playbackGate.ready(view); // 还在同一个 GOP：关键帧已经画着
        return;
      }
      const config = await ensureDecoderConfig();
      if (gone()) return;
      const pkt = source.keyframe_packet ? await source.keyframe_packet(trackId, first) : await fetchPacket(first);
      if (gone() || !pkt) return;
      const ptsUs = rememberPts(pkt.pts);
      minOutputPtsRef.current = Number.NEGATIVE_INFINITY;
      catchingUpRef.current = false;
      lastDecodedPtsRef.current = Number.NEGATIVE_INFINITY;
      lastTargetPtsRef.current = ptsUs;
      decoder.reset();
      decoder.configure(config);
      decoder.decode(new EncodedVideoChunk({ type: pkt.isKey ? "key" : "delta", timestamp: ptsUs, data: toBigEndianLengths(pkt.bytes) }));
      lastFrameRef.current = first;
      needsKeyRef.current = true;
      failStreakRef.current = 0;
      settleWhenDrained();
    };
    decodeQueueRef.current = decodeQueueRef.current.then(() => profAsync("视频解码", async () => { // i18n-ignore：profAsync 热点标签，只进控制台 / 扩展 API（开发者诊断），不是界面文字
      try {
        if (stale()) return;
        // 播放头闸门：目标帧画出来之前算「在等」（出画在 outputFrame 里上报）。
        // 带宽不够、播放中拖动时播放头不再跑到画面前面
        playbackGate.wait(trackId, view);
        wantPtsRef.current = Math.trunc((pkg ? pkg.frame_pts(frameIndex) : await source.frame_pts(trackId, frameIndex)) / 1000);
        if (stale()) return;
        if (ahead.current) {
          const ready = ahead.current;
          if (ready.index === frameIndex && !needsKeyRef.current && !keyOnlyRef.current) {
            ahead.current = null;
            lastTargetPtsRef.current = ready.pts;
            if (ready.frame) group.publish(ready.frame, configRef.current?.codec);
            else {
              if (!playingRef.current) scheduleIdleFlush(myRun, ready.pts);
              settleWhenDrained();
            }
            await prepareNext();
            return;
          }
          discardAhead();
        }
        // N5：高倍速只出关键帧——不等整个 GOP，解码器只吃关键帧
        if (keyOnlyRef.current) {
          await decodeKeyframeOnly();
          return;
        }
        const prevFrame = lastFrameRef.current;
        const delta = frameIndex - prevFrame;
        // 小步前进（含播放时略微跳帧）：只需要顺序补喂缺失的帧，
        // 绝不能走"从 GOP 关键帧重解码 + flush"——那会周期性卡死并导致高并发下活锁。
        const resyncBecauseKey = needsKeyRef.current;
        const smallForward = prevFrame >= 0 && delta >= 1 && delta <= 16 && decoder.state === "configured" && !resyncBecauseKey;

        if (smallForward) {
          // Keep one frame of presentation slack for hardware reorder. Older
          // dependencies still decode, but do not repaint every canvas.
          if (playingRef.current && pkg && delta > 1) {
            minOutputPtsRef.current = Math.trunc(pkg.frame_pts(frameIndex - 1) / 1000);
          }
          if (!playingRef.current && (catchingUpRef.current || delta > 1)) {
            const targetPts = pkg ? pkg.frame_pts(frameIndex) : await source.frame_pts(trackId, frameIndex);
            if (stale()) return;
            minOutputPtsRef.current = Math.trunc(targetPts / 1000);
            catchingUpRef.current = true;
          }
          let lastPtsUs = lastTargetPtsRef.current;
          // Request adjacent packets together within a GOP. Submit in decode order.
          const start = pkg && delta > 1 ? Math.max(prevFrame + 1, pkg.gop_first_frame(frameIndex)) : prevFrame + 1;
          const run = start < frameIndex && pkg
            ? await Promise.all(Array.from({length: frameIndex - start + 1}, (_, i) => fetchPacket(start + i))) : null;
          for (let i = start; i <= frameIndex; i++) {
            if (stale()) return;
            const pkt = run ? run[i - start] : await fetchPacket(i);
            if (stale() || !pkt) return;
            const bytes = toBigEndianLengths(pkt.bytes);
            lastPtsUs = rememberPts(pkt.pts);
            decoder.decode(
              new EncodedVideoChunk({
                type: pkt.isKey ? "key" : "delta",
                timestamp: lastPtsUs,
                data: bytes,
              }),
            );
            lastFrameRef.current = i;
          }
          lastTargetPtsRef.current = lastPtsUs;
          catchingUpRef.current = false;
          failStreakRef.current = 0;
          if (!playingRef.current) scheduleIdleFlush(myRun, lastPtsUs);
          settleWhenDrained();
          await prepareNext();
          return;
        }

        // seek / 首帧 / 恢复型 resync：先拉齐首关键帧与元数据，再 reset+configure 并立刻喂入关键帧。
        // 这样若在异步拉帧期被下一帧 stale() 取代，不会破坏解码器状态，也不会陷入 RST->CFG 活锁。
        packets.clear();
        const first = pkg ? pkg.gop_first_frame(frameIndex) : await source.gop_first_frame(trackId, frameIndex);
        if (stale()) return;
        const firstConfig = !configRef.current;
        const nextConfig = await ensureDecoderConfig();
        if (stale()) return;

        // N5（暂停态）：先只取关键帧自己的页并显示出来，再补全 GOP 解到目标帧。
        // 整个 GOP 在弱网上要一秒多，先出一帧近似画面，用户马上知道点到了哪里
        const keyFirst = !playingRef.current && first !== frameIndex && !!source.keyframe_packet;
        const onlyKey = !playingRef.current && !firstConfig && first === frameIndex;
        const coldWall = !!wallSource && playingRef.current && decoder.state === "unconfigured" &&
          !!source.video_frame_batch && frameIndex >= first;
        // 补全 GOP 的第一个请求马上发出（不等关键帧出画）：少一个往返，目标帧不比整 GOP 取法慢
        const fetchRun = async (start: number) => {
          // Changing quality during playback also starts a decoder mid-GOP.
          // Batch only the dependencies up to the requested frame.
          if (!source.video_frame_batch || (!keyFirst && !wallSource)) {
            const packet = await fetchPacket(start);
            return packet ? [packet] : null;
          }
          return Promise.race([
            source.video_frame_batch(trackId, start, Math.min(frameIndex - start + 1, 16), coldWall ? frameIndex : undefined),
            superseded.then(() => null),
          ]);
        };
        let batch = coldWall ? await fetchRun(first) : null;
        const firstPkt = coldWall ? batch?.shift() :
          keyFirst || onlyKey ? await fetchKeyPacket(first) : await fetchPacket(first);
        if (stale() || !firstPkt) return;
        const restFirst = keyFirst ? fetchRun(first + 1) : null;
        // A superseding seek can leave the preview path before it awaits this request.
        void restFirst?.catch(() => {});
        const targetPts = first === frameIndex ? firstPkt.pts : pkg ? pkg.frame_pts(frameIndex) : await source.frame_pts(trackId, frameIndex);
        if (stale()) return;
        const targetPtsUs = Math.trunc(targetPts / 1000);
        const keyPtsUs = rememberPts(firstPkt.pts);

        // 同步执行 configure/reset + 首个关键帧 decode（中间无 await，保证状态单调前进）
        // 先出关键帧时显示门槛先放在关键帧，等它出画再抬到目标帧
        const previewKey = keyFirst && group.canPreviewKeyframe(keyPtsUs, targetPtsUs);
        minOutputPtsRef.current = previewKey ? keyPtsUs : targetPtsUs;
        catchingUpRef.current = true;
        lastDecodedPtsRef.current = Number.NEGATIVE_INFINITY;
        lastTargetPtsRef.current = targetPtsUs;
        if (firstConfig) {
          decoder.configure(nextConfig);
        } else {
          decoder.reset();
          decoder.configure(nextConfig);
        }
        lastFrameRef.current = -1;
        needsKeyRef.current = true;

        decoder.decode(
          new EncodedVideoChunk({
            type: firstPkt.isKey ? "key" : "delta",
            timestamp: keyPtsUs,
            data: toBigEndianLengths(firstPkt.bytes),
          }),
        );
        lastFrameRef.current = first;
        needsKeyRef.current = false;

        if (previewKey) {
          // 等关键帧出画。解码器可能压着这一帧等下一个块（输出比喂入晚一帧）：短等没出来就 flush 一下，
          // flush 不影响之后的顺序解码
          for (let i = 0; i < 8 && lastDecodedPtsRef.current < keyPtsUs; i++) await new Promise((r) => setTimeout(r, 4));
          if (stale()) return;
          if (lastDecodedPtsRef.current < keyPtsUs) {
            try {
              await decoder.flush();
            } catch {
              // flush 失败：解码器状态不可信，从关键帧重来一遍再补全 GOP
              if (stale()) return;
              const redo = await fetchKeyPacket(first);
              if (stale() || !redo) return;
              decoder.reset();
              decoder.configure(nextConfig);
              decoder.decode(
                new EncodedVideoChunk({ type: redo.isKey ? "key" : "delta", timestamp: keyPtsUs, data: toBigEndianLengths(redo.bytes) }),
              );
              lastFrameRef.current = first;
              needsKeyRef.current = false;
            }
            if (stale()) return;
          }
          // 关键帧到目标帧之间的输出只用于重建解码状态，不显示
          minOutputPtsRef.current = targetPtsUs;
        }

        for (let i = first + 1; i <= frameIndex; i++) {
          if (stale()) return;
          if (!batch?.length) batch = await (i === first + 1 && restFirst ? restFirst : fetchRun(i));
          const pkt = batch?.shift();
          if (stale() || !pkt) return;
          decoder.decode(
            new EncodedVideoChunk({
              type: pkt.isKey ? "key" : "delta",
              timestamp: rememberPts(pkt.pts),
              data: toBigEndianLengths(pkt.bytes),
            }),
          );
          lastFrameRef.current = i;
        }
        catchingUpRef.current = false;
        failStreakRef.current = 0;
        noteNetOk();
        // 播放态绝不 flush（避免置位 needsKeyRef 导致下一帧又 reset）；
        // 暂停态仅在短空闲后解码器仍未吐出目标帧时补一次 flush。
        if (!playingRef.current) scheduleIdleFlush(myRun, targetPtsUs);
        settleWhenDrained();
      } catch (e) {
        // 这一轮失败了：不让闸门继续等（被新一轮取代时由那一轮负责）
        if (!stale()) playbackGate.ready(view);
        // W2：取数失败（HTTP 状态、断网）按次数与时间退避重发，被新一轮取代的那次失败也算数
        if (isNetError(e)) {
          noteNetFail(e);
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
    submit.current(fallback);
  }, [source, trackId, retrySeq]);
  useEffect(() => {
    if (!playing || !pkg) submit.current(fallback);
  }, [playing, pkg, fallback]);
  useEffect(() => {
    if (!playing || !pkg || fallback < 0) return;
    return subscribePlayhead(head => {
      const time=head+sourceShiftNs;
      if (!decoderRef.current) return;
      let pos = positions.get(pkg);
      if (pos?.time !== time) {
        pos = { time, frames: JSON.parse(pkg.seek_video(time)) };
        positions.set(pkg, pos);
      }
      const index = pos.frames[trackId];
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
      // 卸载：定时器与状态栏那一笔都带走
      if (nf.timer) clearTimeout(nf.timer);
      if (nf.held) releaseNetFault();
    };
  }, []);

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
