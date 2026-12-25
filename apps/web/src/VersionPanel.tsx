import { TopicSelect } from "./ui/TopicSelect";
import { lazy, useEffect, useMemo, useState } from "react";
import { type ReviewProps } from "./review";
import type { Version } from "./versions";
import { type FrameSource } from "./frame-source";
import { ensurePacksForChannels } from "./loader";
import { VideoPanel } from "./VideoPanel";
import { Scene3DPanel } from "./Scene3DPanel";
import { ImagePanel } from "./ImagePanel";
import { Inspector } from "./Inspector";
import { Signals } from "./Signals";
import { channelCandidates, isImageChannel, isSceneChannel, PANEL_LABEL, pickGpsChannel, visibilityOf } from "./panels/registry";
import { Button } from "./ui/Button";
import { t } from "./i18n";

const MapPanel = lazy(() => import("./map/MapPanel"));

export function VersionPanel(
  props: ReviewProps & { versions: Version[]; playing: boolean; offsetVersion?: (id: number, ms: number) => void },
) {
  const { versions, playing, offsetVersion, win, set, timeNs, t0 } = props;
  const [source, attach] = useState<FrameSource>(),
    [error, fail] = useState(""),
    [epoch, refresh] = useState(0);
  const [selected, select] = useState<number>();
  const v = versions.find((s) => s.id === selected) ?? versions[0];
  useEffect(() => {
    if (v && v.id !== selected) select(v.id);
  }, [selected, v?.id]);
  const view = String(win.settings?.view ?? "video");
  const pool = useMemo(() => {
    const channels = v?.channels ?? [];
    if (view === "map") return channelCandidates("map", channels);
    if (view === "image") return channels.filter(isImageChannel);
    if (view === "scene3d") return channels.filter(isSceneChannel);
    return channels.filter((c) => view === "video" ? c.kind === "video" : c.kind !== "video");
  }, [v?.channels, view]);
  const preferred = useMemo(() => view === "map" ? pickGpsChannel(pool) : pool[0], [view, pool]);
  const ch = view === "map" && win.settings?.unbound
    ? undefined
    : pool.find((c) => c.id === win.settings?.target) ?? preferred;
  const pkg = v?.pkg;
  const shift = v ? -v.offsetMs * 1e6 : 0,
    ns = timeNs + shift;
  useEffect(() => {
    let cancelled = false;
    fail("");
    attach(undefined);
    // The GPS reader owns its range requests, including extra map tracks.
    if (!v || !pkg || !ch || view === "map") return;
    if (view === "video")
      v.video().then(
        (s) => {
          if (!cancelled) attach(s);
        },
        (e) => {
          if (!cancelled) fail(String(e));
        },
      );
    else if (!pkg.block_lazy)
      ensurePacksForChannels(pkg, pkg.baseUrl, [ch.id]).then(({ missing }) => {
        if (!cancelled) {
          if (missing.length) fail(missing.join(", "));
          else refresh((n) => n + 1);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [v?.id, view, ch?.id]);
  const track = ch?.trackId ?? -1;
  const inRange = pkg && ns >= pkg.info.startNs && ns <= pkg.info.endNs;
  const index = pkg && inRange && view === "video" ? JSON.parse(pkg.seek_video(ns))[track] : null;
  const common: ReviewProps | null =
    v && pkg
      ? {
          ...props, sourceShift:shift,sourceLabel:v.label,
          ds: inRange || view === "signals" ? pkg : null,
          channels: v.channels,
          timeNs: ns,
          t0: pkg.info.startNs,
          t1: pkg.info.endNs,
          win: { ...win, bindId: ch?.id ?? null, settings: { ...win.settings, view: win.settings?.signalView } },
          set: (key, value) => set(key === "view" ? "signalView" : key, value),
          linkedObject: null,
          onLinkObject: undefined,
          seek: (target) => props.seek?.(target - shift),
          mark: (time, note, end) =>
            props.mark(time - shift, v.label + " · " + note, end != null ? end - shift : undefined),
          open: (_, id, path) => {
            set("view", "signals");
            set("a", id);
            set("pa", path);
          },
        }
      : null;
  return (
    <div className="xv-lab">
      <div className="xv-lab-bar">
        <select
          disabled={!versions.length}
          aria-label={t("lab.source")}
          className="xv-select"
          value={v?.id ?? ""}
          onChange={(e) => {
            attach(undefined);
            select(+e.target.value);
            set("target", undefined);
            set("mapPrimary", undefined);
            set("mapExtra", undefined);
            set("unbound", undefined);
            set("channel", undefined);
            set("a", undefined);
            set("b", undefined);
            set("pa", undefined);
            set("pb", undefined);
          }}
        >
          {!v && <option value="">—</option>}
          {versions.map((src) => (
            <option key={src.id} value={src.id}>
              #{src.id} · {src.label}
            </option>
          ))}
        </select>
        <select
          aria-label={t("lab.view")}
          className="xv-select"
          value={view}
          onChange={(e) => {
            // Non-GPS views also use target and may have selected a compatible
            // numeric topic. A manual map selection is restored by topic.
            if (view === "map" || e.target.value === "map") set("target", undefined);
            set("view", e.target.value);
          }}
        >
          {(["video", "image", "scene3d", "map", "inspect", "signals"] as const).map((k) => (
            <option key={k} value={k}>
              {t(PANEL_LABEL[k])}
            </option>
          ))}
        </select>
        {view !== "inspect" && view !== "signals" && view !== "map" && (
          <TopicSelect
            className="xv-select"
            disabled={!pool.length}
            aria-label={t("graph.topic")}
            value={ch?.id ?? ""}
            onChange={(e) => set("target", +e.target.value)}
          >
            {pool.map((c) => (
              <option value={c.id} key={c.id}>
                {c.topic}
              </option>
            ))}
          </TopicSelect>
        )}
        {v && pkg && (
          <>
            <label>
              {t("ux.sourceOffset")} · Δ{" "}
              <input
                type="number"
                className="xv-input"
                step="any"
                key={v.id+":"+v.offsetMs}
                defaultValue={v.offsetMs}
                onKeyDown={e=>{
                  if (e.key==="Escape") e.currentTarget.value=String(v.offsetMs);
                  if (e.key==="Enter" || e.key==="Escape") e.currentTarget.blur();
                }}
                onBlur={e=>{
                  const next=e.target.valueAsNumber;
                  if (!Number.isFinite(next)) e.target.value=String(v.offsetMs);
                  else if (next!==v.offsetMs) offsetVersion?.(v.id,next);
                }}
              />{" "}
              ms
            </label>
            <Button size="sm" onClick={() => offsetVersion?.(v.id, (t0 - pkg.info.startNs) / 1e6)}>
              {t("lab.alignStart")}
            </Button>
          </>
        )}
      </div>
      <div className="xv-version-body" data-outside={!!pkg && !inRange && view !== "signals" || undefined} data-source-label={v?.label} key={String(v?.id) + "-" + view + "-" + epoch}>
        {view === "map" && v && pkg && common ? (
          <MapPanel
            key={v.id}
            ds={common.ds}
            channels={v.channels}
            win={{ ...win, bindId: ch?.id ?? null }}
            timeNs={ns}
            t0={common.t0}
            t1={common.t1}
            onSeek={common.seek}
            bind={(id) => {
              set("target", id);
              set("mapPrimary", { topic: pool.find((c) => c.id === id)?.topic });
              set("unbound", id === null);
            }}
            set={set}
          />
        ) : error || !common || !v || !ch || !pkg ? (
          <div className="xv-version-empty">
            <p>{error || t(versions.length ? "lab.tooFew" : "lab.loadVersion")}</p>
            {!versions.length && <Button icon="compare" onClick={() => window.dispatchEvent(new CustomEvent("xv-open-compare"))}>
              {t("app.compare")}
            </Button>}
          </div>
        ) : view === "signals" ? (
          <Signals {...common} />

        ) : view === "video" ? (
          source ? (
            <VideoPanel
              key={shift}
              pkg={pkg}
              source={source}
              trackId={track}
              frameIndex={index ?? -1}
              playing={playing}
              sourceShiftNs={shift}
            />
          ) : (
            t("panel.waitFirstFrame")
          )
        ) : view === "image" ? (
          <ImagePanel ds={inRange ? pkg : null} channels={v.channels} pkgUrl={pkg.baseUrl} channelId={ch.id} timeNs={ns} />
        ) : view === "scene3d" ? (
          <Scene3DPanel
            panelId={win.id}
            visibility={visibilityOf(win)}
            onGridChange={grid => set("visibility", {...visibilityOf(win), grid})}
            ds={inRange ? pkg : null}
            channels={v.channels}
            pkgUrl={pkg.baseUrl}
            channelId={ch.id}
            timeNs={ns}
            playing={playing}
            onTopicSolo={(id) => set("target", id)}
          />
        ) : (
          <Inspector {...common} />
        )}
        {pkg && !inRange && view !== "signals" && <span className="xv-panel-status" role="status">{t("lab.outside")}</span>}
      </div>
    </div>
  );
}
