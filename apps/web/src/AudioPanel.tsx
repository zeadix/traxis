import { usePanelPackEpoch } from "./panels/controls";
import { TopicSelect } from "./ui/TopicSelect";
import type { LiveDataSource } from "./liveDataSource";
import { playPcm } from "./liveAudio";
import { pcmAudio } from "./ros/liveMedia";
import { useEffect, useMemo, useRef, useState } from "react";
import type { DataSource } from "./datasource";
import { isAudioChannel, type ChannelLike } from "./panels/registry";
import { t } from "./i18n";
import { Button } from "./ui/Button";

interface Props {
  ds: DataSource | null;
  channels: ChannelLike[];
  channel: number | null;
  bind: (id: number | null) => void;
  timeNs: number;
  playing: boolean;
  speed: number;
  onSeek?: (ns: number) => void;
}

interface Clip {
  channel: number;
  stamp: number;
  buffer: AudioBuffer;
}

function peaks(buffer: AudioBuffer) {
  const samples = buffer.getChannelData(0);
  const n = Math.min(320, samples.length);
  let path = "";
  for (let i = 0; i < n; i++) {
    let peak = 0;
    const end = Math.floor(((i + 1) * samples.length) / n);
    for (let j = Math.floor((i * samples.length) / n); j < end; j++) peak = Math.max(peak, Math.abs(samples[j]));
    const height = Math.max(0.5, Math.min(1, peak) * 46);
    path += `M${(i * 320) / n} ${50 - height}v${2 * height}`;
  }
  return path;
}

// Each message contains one complete browser-decodable clip, timestamped at its first sample.
export function AudioPanel({ ds, channels, channel, bind, timeNs, playing, speed, onSeek }: Props) {
  const dataEpoch = usePanelPackEpoch();
  const [clip, setClip] = useState<Clip | null>(null);
  const [error, setError] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const audio = useRef<AudioContext | null>(null);
  const active = useRef<{ node: AudioBufferSourceNode; start: number; clip: Clip; rate: number } | null>(null);
  const stop = () => {
    const current = active.current;
    if (!current) return;
    current.node.stop();
    current.node.disconnect();
    active.current = null;
  };
  useEffect(
    () => () => {
      stop();
      void audio.current?.close();
      audio.current = null;
    },
    [],
  );
  const selected = channels.find((c) => c.id === channel);
  const pcm = selected && /RawAudio$/.test(selected.schemaName ?? "") ? selected.encoding : undefined;
  const stream = ds?.kind === "live" && !!pcm;
  useEffect(() => {
    if (!stream || !enabled || !playing || channel === null || !audio.current) return;
    return playPcm(ds as unknown as LiveDataSource, channel, pcm, audio.current, () => setError(true));
  }, [ds, stream, pcm, enabled, playing, channel]);
  let stamp = -1;
  try {
    if (ds && channel != null) stamp = ds.latest_log_time?.(channel, timeNs) ?? -1;
  } catch {
    /* sparse data pending */
  }
  useEffect(() => {
    let current = true;
    setClip(null);
    setError(false);
    if (!ds || channel == null || stamp < 0) return;
    void (async () => {
      try {
        const data = ds.raw_message_bytes?.(channel, stamp);
        if (!data?.length || data.length > 16 * 1024 * 1024) throw Error();
        const buffer = pcm
          ? pcmAudio(data, pcm)
          : await new OfflineAudioContext(1, 1, 48000).decodeAudioData(data.slice().buffer);
        if (current) setClip({ channel, stamp, buffer });
      } catch {
        if (current) setError(true);
      }
    })();
    return () => {
      current = false;
    };
  }, [dataEpoch, ds, channel, stamp, pcm]);
  const shown = clip && clip.channel === channel && clip.stamp === stamp ? clip : null;
  const path = useMemo(() => (shown ? peaks(shown.buffer) : ""), [shown]);
  const offset = (timeNs - stamp) / 1e9;
  useEffect(() => {
    const ctx = audio.current;
    if (
      stream ||
      !enabled ||
      !ctx ||
      !playing ||
      !shown ||
      speed <= 0 ||
      offset < 0 ||
      offset >= shown.buffer.duration
    ) {
      stop();
      return;
    }
    const cur = active.current;
    if (
      cur &&
      cur.clip === shown &&
      cur.rate === speed &&
      Math.abs((ctx.currentTime - cur.start) * speed - offset) < 0.12
    )
      return;
    stop();
    const node = ctx.createBufferSource();
    node.buffer = shown.buffer;
    node.playbackRate.value = speed;
    node.connect(ctx.destination);
    node.start(0, offset);
    active.current = { node, start: ctx.currentTime - offset / speed, clip: shown, rate: speed };
  }, [enabled, playing, speed, shown, offset, stream]);
  const toggle = async () => {
    if (enabled) {
      stop();
      setEnabled(false);
      return;
    }
    try {
      const ctx = (audio.current ??= new AudioContext());
      await ctx.resume();
      setEnabled(true);
    } catch {
      setError(true);
    }
  };
  return (
    <section className="xv-audio">
      <header className="xv-panel-tools">
        <TopicSelect
          className="xv-select"
          aria-label={t("panel.audio")}
          value={channel ?? ""}
          onChange={(e) => bind(e.target.value ? Number(e.target.value) : null)}
        >
          <option value="">{t("audio.pick")}</option>
          {channels
            .filter(isAudioChannel)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.topic}
              </option>
            ))}
        </TopicSelect>
        <Button active={enabled} aria-pressed={enabled} disabled={!shown && !enabled} onClick={toggle}>
          {t(enabled ? "audio.mute" : "audio.enable")}
        </Button>
      </header>
      <svg viewBox="0 0 320 100" preserveAspectRatio="none" aria-hidden="true">
        <path d={path} stroke="var(--xv-accent)" strokeWidth=".8" />
      </svg>
      <input type="range" min={0} step={0.001}
        max={shown?.buffer.duration ?? 1}
        value={shown ? Math.max(0, Math.min(offset, shown.buffer.duration)) : 0}
        aria-label={t("audio.seek")}
        disabled={!shown || !onSeek}
        onChange={(e) => onSeek?.(stamp + Number(e.target.value) * 1e9)}
      />
      <small className="xv-message-meta">
        {error || !shown ? <span role="status">{t(error ? "audio.invalid" : "audio.hint")}</span> :
          <span>{t("audio.position")} {offset >= 0 && offset <= shown.buffer.duration ? offset.toFixed(3) : "—"} / {shown.buffer.duration.toFixed(3)} s · {shown.buffer.numberOfChannels} {t("audio.channels")} · {speed}×</span>}
      </small>
    </section>
  );
}
