import type { LiveDataSource } from "./liveDataSource";
import { pcmAudio } from "./ros/liveMedia";

// Queue adjacent PCM blocks on the audio clock. If the stream stalls,
// resynchronise at the next block instead of accumulating live latency.
export function playPcm(source: LiveDataSource, id: number, encoding: string, ctx: AudioContext, onError: () => void) {
  const nodes = new Set<AudioBufferSourceNode>();
  let end = 0,
    stamp = -Infinity;
  function stop() {
    for (const node of nodes) {
      node.stop();
      node.disconnect();
    }
    nodes.clear();
    end = 0;
    stamp = -Infinity;
  }
  const unsubscribe = source.observe(id, (msg) => {
    if (!msg) {
      stop();
      return;
    }
    if (msg.tNs <= stamp || ctx.state !== "running") return;
    try {
      const buffer = pcmAudio(msg.bytes, encoding);
      if (end > ctx.currentTime + 0.5 || nodes.size >= 128) stop();
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.connect(ctx.destination);
      node.onended = () => {
        nodes.delete(node);
        node.disconnect();
      };
      nodes.add(node);
      if (end < ctx.currentTime + 0.002) end = ctx.currentTime + 0.06;
      node.start(end);
      end += buffer.duration;
      stamp = msg.tNs;
    } catch {
      stop();
      onError();
    }
  });
  return () => {
    unsubscribe();
    stop();
  };
}
