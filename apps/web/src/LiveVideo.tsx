import {onSharedDeviceLost} from "./gpu/video-pipeline";
import {useMediaSurface} from "./gpu/useMediaSurface";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { LiveDataSource } from "./liveDataSource";
import type { DataSource } from "./datasource";
import { annexB } from "./ros/liveMedia";
import { t } from "./i18n";

/** Both live and recorded CompressedVideo messages carry Annex B access units. */
export function LiveVideo({ source, id, encoding, timeNs, packEpoch, mediaRenderer }: {
  mediaRenderer?: unknown;
  source: LiveDataSource | DataSource; id: number; encoding: string; timeNs?: number; packEpoch?: number;
}) {
  const seek = useRef<((page: DataSource, target: number) => void) | null>(null);
  // Changing the resident MCAP page does not start a new video stream.
  const stream = "observe" in source || !source.windowSeries ? source : source.baseUrl;
  const [status, setStatus] = useState("waiting" as "waiting" | "error" | "ready");
  const [restart, setRestart] = useState(0);
  useEffect(() => onSharedDeviceLost(unexpected => {
    if (unexpected) setRestart(n => n + 1);
  }), []);
  const view = useMemo<{latest?: VideoFrame; codec?: string; ready?: boolean}>(() => ({}), [stream, id, encoding]);
  const {canvasRef, canvasKey, present} = useMediaSurface({
    kind: "video", source: view, preference: mediaRenderer,
    current: () => view.latest?.clone(),
    displayed(canvas, time) {
      canvas.dataset.ptsUs = String(time);
      canvas.dataset.mediaCodec = view.codec ?? "";
      if (!view.ready) { view.ready = true; setStatus("ready"); }
    },
    error() { view.ready = false; setStatus("error"); },
  });
  useLayoutEffect(() => {
    if (typeof VideoDecoder === "undefined") {
      setStatus("error");
      return;
    }
    let decoder: VideoDecoder | undefined;
    let generation = 0;
    let floorUs = -Infinity;
    let codec = "",
      last = -Infinity;
    const reset = () => {
      generation++;
      if (decoder && decoder.state !== "closed") decoder.close();
      decoder = undefined;
      last = -Infinity;
      view.ready = false;
      view.latest?.close();
      view.latest = undefined;
    };
    const fail = () => {
      reset();
      setStatus("error");
    };
    const render = (frame: VideoFrame) => {
      view.latest?.close();
      view.latest = frame.clone();
      view.codec = codec;
      present(frame);
    };
    const clearStamp = () => {
      if (canvasRef.current) delete canvasRef.current.dataset.ptsUs;
    };
    type Packet = ReturnType<typeof annexB>;
    const decode = (pkt: Packet, time: number, replay = false) => {
      if (time <= last) return;
      if (decoder && !replay && decoder.decodeQueueSize >= 6) {
        reset();
        setStatus("waiting");
      }
      if (pkt.key && pkt.codec && (!decoder || codec !== pkt.codec)) {
        reset();
        codec = pkt.codec;
        const run = generation;
        decoder = new VideoDecoder({
          output(frame) {
            if (generation !== run || frame.timestamp < floorUs) frame.close();
            else render(frame);
          },
          error() { if (generation === run) fail(); },
        });
        decoder.configure({ codec, optimizeForLatency: true });
      }
      if (!decoder) return;
      last = time;
      decoder.decode(
        new EncodedVideoChunk({ data: pkt.bytes, type: pkt.key ? "key" : "delta", timestamp: Math.round(time / 1000) }),
      );
    };
    if (typeof stream === "string" || !("observe" in stream)) {
      const clear = () => {
        reset();
        clearStamp();
        setStatus("waiting");
      };
      clear();
      const read = (page: DataSource, target: number) => {
        try {
          const stamp = page.latest_log_time?.(id,target) ?? -1;
          if (stamp < 0 || stamp > target || !page.raw_message_bytes) return clear();
          if (stamp === last) return;
          if (stamp < last) clear();
          // Walk backwards to the last submitted sample or a decodable key.
          // No synthetic references across file windows or missing keyframes.
          const units: {packet: Packet; time: number}[] = [];
          let cursor = target, connected = false;
          while (units.length < 120) {
            const time = page.latest_log_time!(id, cursor);
            if (time < 0 || time > cursor) break;
            if (time === last) { connected = true; break; }
            const packet = annexB(page.raw_message_bytes(id,cursor),encoding);
            units.push({packet,time});
            if (packet.key && packet.codec) { connected = true; break; }
            cursor = time - Math.max(1, Math.abs(time) * Number.EPSILON);
          }
          if (!connected) return clear();
          if (!decoder || stamp - last > 500e6) floorUs = Math.round(stamp / 1000);
          for (const {packet,time} of units.reverse()) decode(packet,time,true);
        } catch {
          clear();
          fail();
        }
      };
      let previous: DataSource | undefined;
      seek.current = (page, target) => {
        if (previous && page !== previous) {
          // The UI clock can advance over the tail of a GOP. Submit its
          // remaining packets before releasing the old page.
          if (page.continuousWindow) read(previous, Math.min(previous.end_time_ns(), target));
          else clear();
        }
        previous = page;
        read(page, target);
      };
      return () => { seek.current = null; reset(); };
    }
    const replay = () => {
      reset();
      setStatus("waiting");
      clearStamp();
      const recent = stream.history(id, stream.end_time_ns(), 120);
      for (let i = recent.length - 1; i >= 0; i--) {
        const pkt = annexB(recent[i].bytes, encoding);
        if (!pkt.key || !pkt.codec) continue;
        for (const msg of recent.slice(i)) decode(annexB(msg.bytes, encoding), msg.tNs, true);
        break;
      }
    };
    const receive = (msg: { bytes: Uint8Array; tNs: number } | null) => {
      try {
        if (msg) decode(annexB(msg.bytes, encoding), msg.tNs);
        else replay();
      } catch {
        fail();
      }
    };
    receive(null);
    const unsubscribe = stream.observe(id, receive);
    return () => {
      unsubscribe();
      reset();
    };
  }, [stream, id, encoding, view, canvasRef, present, restart]);
  useEffect(() => {
    if (timeNs != null && !("observe" in source)) seek.current?.(source, timeNs);
  }, [source,id,encoding,timeNs,packEpoch,restart]);
  return (
    <>
      <canvas key={canvasKey} ref={canvasRef} data-media-kind="video" data-media-decoder="webcodecs" className="xv-live-video" hidden={status !== "ready"} />
      {status !== "ready" && (
        <span role="status" className="xv-canvas-note">
          {t(status === "waiting" ? "video.waitKey" : "video.liveError")}
        </span>
      )}
    </>
  );
}
