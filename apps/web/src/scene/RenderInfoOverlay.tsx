import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";

const metrics = [
  "points", "entities", "channels", "lines", "linePoints", "triangles", "trianglePoints",
  "cubes", "spheres", "cylinders", "arrows", "texts", "models", "poses", "radius",
] as const;
type Metric = typeof metrics[number];
export type RenderInfo = Record<Metric | "pointsDrawn", number>;

function formatMetric(name: Metric, data: RenderInfo | null): string {
  if (!data) return "–";
  if (name === "radius") return data.radius.toFixed(1) + " m";
  if (name === "points") return data.pointsDrawn.toLocaleString() + " / " + data.points.toLocaleString();
  return data[name].toLocaleString();
}

/** FPS measures browser animation frames. Update only changed readouts, outside React's playback loop. */
export function RenderInfoOverlay({ source, backend, software, busy }: {
  source: { current: RenderInfo | null }; backend: string; software: boolean; busy: boolean;
}) {
  const card = useRef<HTMLPreElement>(null);
  const fps = useRef<HTMLElement>(null);
  const values = useRef<Partial<Record<Metric, HTMLElement>>>({});
  const [compact, setCompact] = useState(true);
  const [override, setOverride] = useState<{ compact: boolean; open: boolean }>();
  const collapsedByDefault = compact || busy;
  const expanded = override?.compact === collapsedByDefault ? override.open : !collapsedByDefault;

  useEffect(() => {
    const hud = card.current?.parentElement;
    if (!hud) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setCompact(height < 365 || width < 360);
    });
    observer.observe(hud);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let raf = 0, frames = 0, start = performance.now(), lastPaint = -Infinity;
    const tick = (now: number) => {
      frames++;
      const dt = now - start;
      if (dt >= 500) {
        const rate = (frames * 1000 / dt).toFixed(0);
        if (fps.current && fps.current.textContent !== rate) fps.current.textContent = rate;
        frames = 0;
        start = now;
      }
      if (now - lastPaint >= 200 && card.current?.querySelector('[aria-expanded="true"]')) {
        lastPaint = now;
        for (const key of metrics) {
          const cell = values.current[key];
          const text = formatMetric(key, source.current);
          if (cell && cell.textContent !== text) cell.textContent = text;
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [source]);

  return (
    <pre ref={card} className="xv-3d-info" aria-label={t("scene.info")}>
      <Button variant="ghost" className="xv-scene-fps" title={t("scene3d.fpsHint")}
        aria-expanded={expanded} aria-label={t("scene3d.infoDetails")}
        onClick={() => setOverride({ compact: collapsedByDefault, open: !expanded })}>
        <Icon name="activity" size={14} />FPS <b ref={fps}>–</b>
        <span>{backend === "webgl2" ? "WebGL2" : backend === "webgpu" ? "WebGPU" : backend === "2d" ? "Canvas 2D" : "–"}</span>
        <Icon name="chevron-down" size={12} />
      </Button>
      <span className="xv-scene-stats" hidden={!expanded} tabIndex={0}>
        {metrics.map(key => (
          <span key={key} className="xv-scene-metric">
            {t(`scene3d.metric.${key}`)}
            <b ref={node => { values.current[key] = node ?? undefined; }} />
          </span>
        ))}
        {software && <span className="xv-scene-software" title={t("scene3d.msaaHint")}>{t("scene3d.software")}</span>}
      </span>
    </pre>
  );
}
