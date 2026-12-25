import { memo, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getLang, getLocale, localText, subscribeLang, t } from "../i18n";
import { PanelStatus } from "../panels/PanelStatus";
import { getPlayheadValue, subscribePlayhead } from "../playheadStore";
import { subscribeTheme } from "../theme";
import { Button } from "../ui/Button";
import { useElementSize } from "../useElementSize";
import { paint } from "./instruments";
import { readAppearance } from "./appearance";
import { labels } from "./labels";
import { sampleTime, tmDefs, tmDefsEn, tmModel, motorcycleFrame, tmUnit } from "./model";
import { instrumentLabels, instruments, supportsInstrument } from "./projects";
import { useTelemetrySelection, type Selection } from "./Selection";
import "./telemetry.css";

type Props = {
  kind: number;
  settings?: Record<string, unknown>;
  time: number;
  onSeek: (seconds: number) => void;
  playing?: boolean;
  startNs?: number;
};
type Control = keyof Selection;
const switches: Partial<Record<number, Control>> = { 1: "tires", 2: "track", 5: "cells", 7: "gauges" };
const targets: Partial<Record<number, Control>> = { 5: "cell", 8: "joint", 12: "frame", 13: "signal" };
const charts = new Set([2, 3, 14, 16, 17, 18]);

function options(key: Control, frame: number) {
  const l = labels(),
    defs = getLang() === "zh" ? tmDefs : tmDefsEn;
  switch (key) {
    case "tires":
      return [l.wheelSpeed, l.tire];
    case "track":
      return [l.speed, l.wheel, l.brake];
    case "cells":
      return [l.voltage, l.temperature];
    case "gauges":
      return [l.energy, l.vehicle];
    case "cell":
      return Array.from({ length: 96 }, (_, i) => l.cell + " " + (i + 1));
    case "joint":
      return Array.from({ length: 6 }, (_, i) => l.joint + " J" + (i + 1));
    case "frame":
      return defs.map(([id, name]) => "0x" + id + " · " + localText(name));
    case "signal":
      return defs[frame][3].map(([name], i) => localText(name) + " · " + l.bytes + " B" + i * 2 + "–B" + (i * 2 + 1));
  }
}

// Keep overlay targets mounted across playhead changes; the cell grid has 96 of them.
const Options = memo(function Options({
  control,
  disabled,
  overlay = false,
}: {
  control: Control;
  disabled: boolean;
  overlay?: boolean;
}) {
  useSyncExternalStore(subscribeLang, getLocale);
  const state = useTelemetrySelection();
  if (!state) return null;
  const { selection, select } = state;
  return (
    <div className={overlay ? "tm-hit" : "tm-switch"} data-telemetry-control={control}>
      {options(control, selection.frame).map((label, i) => {
        const active = selection[control] === i;
        return (
          <Button
            key={i}
            size="sm"
            data-option={i}
            variant="ghost"
            active={!overlay && active}
            aria-label={label}
            title={overlay ? label : undefined}
            aria-pressed={active}
            disabled={disabled}
            onClick={() => select(control === "frame" ? { frame: i, signal: 0 } : { [control]: i })}
          >
            {overlay ? null : label}
          </Button>
        );
      })}
    </div>
  );
});

export default function TelemetryPanel({ kind, settings, time, onSeek, playing = false, startNs = 0 }: Props) {
  const state = useTelemetrySelection();
  const appearance = useMemo(() => readAppearance(settings), [settings]);
  const { ref, width, height } = useElementSize<HTMLCanvasElement>();
  const locale = useSyncExternalStore(subscribeLang, getLocale);
  const lang = getLang();
  const l = labels();
  const bike = state?.project === "motorcycle";
  const instrument = instruments[kind];
  const selection = state?.selection;
  const pausedTime = useRef(time);
  const redraw = useRef<((time: number) => void) | null>(null);
  const [failed, setFailed] = useState(false);
  // Never synthesize values for user recordings or a mismatched instrument.
  const issue =
    !instrument || !supportsInstrument(state?.project, instrument.type)
      ? l.unavailable
      : !Number.isFinite(time) || time < 0 || time > 30
        ? l.missing
        : undefined;
  const heading = instrument ? t(instrumentLabels[instrument.type]) : l.unavailable;
  const toolbar = switches[kind],
    target = targets[kind];
  const navHint =
    kind === 2 && selection ? tmUnit[selection.track] : kind === 5 ? l.count : kind === 7 ? l.gauges : "";
  // During playback React receives only periodic snapshots, sometimes one render
  // behind a seek. Never overwrite a newer store position with those snapshots.
  useLayoutEffect(() => {
    if (playing) return;
    pausedTime.current = time;
    redraw.current?.(time);
  }, [playing, time]);
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas || !width || !height) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      canvas.setAttribute("aria-label", l.error);
      setFailed(true);
      return;
    }
    if (issue || !selection) {
      ctx.clearRect(0, 0, width, height);
      canvas.setAttribute("aria-label", heading);
      delete canvas.dataset.sampleTime;
      return;
    }
    const channel = kind === 7 && !selection.gauges ? 4 : kind;
    const now = () => (playing ? (getPlayheadValue() - startNs) / 1e9 : pausedTime.current);
    let last = -1;
    let drawFailed = false;
    setFailed(false);
    const draw = (seconds: number) => {
      if (!Number.isFinite(seconds) || seconds < 0 || seconds > 30 || drawFailed) return;
      const at = sampleTime(seconds, channel, selection.frame);
      // The bus table shows the last packet for *each* ID (5, 10, 20 and 50 Hz).
      const newest = kind === 12 ? Math.max(...tmDefs.map((_, i) => sampleTime(seconds, kind, i))) : at;
      if (last === newest) return;
      last = newest;
      const frame = tmModel(at, selection.joint, lang);
      frame.mode = frame.mode.map(localText);
      const sample = bike ? motorcycleFrame(frame) : frame;
      const scale = window.devicePixelRatio || 1;
      const w = Math.round(scale * width),
        h = Math.round(scale * height);
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      try {
        const readout = paint(ctx, width, height, kind, sample, selection, seconds, appearance);
        canvas.setAttribute("aria-label", heading + " · " + readout);
        canvas.dataset.sampleTime = String(at);
      } catch (error) {
        // An unavailable surface must not break the shared playback loop.
        drawFailed = true;
        setFailed(true);
        ctx.clearRect(0, 0, width, height);
        canvas.setAttribute("aria-label", l.error);
        delete canvas.dataset.sampleTime;
        console.error("[traxis] telemetry", error);
      }
    };
    draw(now());
    redraw.current = draw;
    const replay = playing ? subscribePlayhead((ns) => draw((ns - startNs) / 1e9)) : undefined;
    const theme = subscribeTheme(() => {
      last = -1;
      draw(now());
    });
    return () => {
      replay?.();
      theme();
      redraw.current = null;
    };
  }, [ref, width, height, issue, lang, locale, kind, heading, l, selection, playing, startNs, appearance, bike]);
  const problem = issue ?? (failed ? l.error : undefined);

  return (
    <section
      className="xv-telemetry"
      lang={locale}
      data-telemetry-kind={kind}
      data-speedometer={kind === 0 ? appearance.speedometer : undefined}
      data-steering-control={kind === 0 ? appearance.steeringControl : undefined}
      data-vehicle-model={kind === 1 ? appearance.vehicleModel : undefined}
      data-telemetry-status={problem ? "empty" : "ready"}
    >
      <div className="tm-panel">
        {toolbar && (
          <div className="tm-bar">
            <Options control={toolbar} disabled={!!problem} />
            <span>{navHint}</span>
          </div>
        )}
        <div className="tm-figure">
          <canvas ref={ref} role="img" />
          {target && <Options control={target} disabled={!!problem} overlay />}
          {charts.has(kind) && (
            <input
              type="range"
              min="0"
              max="30"
              step="0.01"
              aria-label={kind === 3 ? l.statusSeek : l.seek}
              disabled={!!problem}
              value={problem ? 0 : time}
              onChange={(e) => onSeek(e.currentTarget.valueAsNumber)}
            />
          )}
        </div>
      </div>
      <PanelStatus message={problem} />
    </section>
  );
}
