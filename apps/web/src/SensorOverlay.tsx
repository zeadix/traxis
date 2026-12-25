import { useEffect, useMemo, useRef, useState } from "react";
import { depthImage, depthProjection, depthCloud, depthStep } from "./scene/depth";
import type { CameraCalib } from "./scene/camera";
import { exportCloud } from "./scene/cloudTools";
import { Button } from "./ui/Button";
import { toast } from "./ui/Toast";
import type { ObjectLink } from "./scene/parse";
import type { DataSource } from "./datasource";
import { download, message, type Channel } from "./review";
import { t } from "./i18n";
import { denseMarks, isLinked, normalizeMarks, type Primitive } from "./scene/overlayBatch";
import { OverlayCanvas } from "./OverlayCanvas";
export function DepthHeat({
  ds,
  ch,
  time,
  calib,
}: {
  ds: DataSource;
  ch: Channel;
  time: number;
  calib: CameraCalib | null;
}) {
  const [rectified, rectify] = useState(false);
  const ref = useRef<HTMLCanvasElement>(null);
  const [label, describe] = useState("");
  const depth = useMemo(() => {
    try {
      const raw = ds.raw_message_bytes?.(ch.id, time);
      return raw && depthImage(raw, ch.encoding === "cdr");
    } catch {
      return;
    }
  }, [ds, ch, time]);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !depth) return;
    const { width, height, read } = depth;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d")!,
      image = ctx.createImageData(width, height);
    let high = 0;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const v = read(x, y);
        if (v > high) high = v;
      }
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const v = read(x, y) / high;
        if (!Number.isFinite(v)) continue;
        const offset = (y * width + x) * 4;
        image.data[offset] = 255 * Math.min(1, 2 * (1 - v));
        image.data[offset + 1] = 255 * (1 - Math.abs(2 * v - 1));
        image.data[offset + 2] = 255 * Math.min(1, 2 * v);
        image.data[offset + 3] = 255;
      }
    ctx.putImageData(image, 0, 0);
  }, [depth]);
  if (!depth) return <span className="xv-canvas-note">{t("lab.tooFew")}</span>;
  const project = depthProjection(depth, calib, rectified);
  const step = depthStep(depth.width, depth.height);
  return (
    <>
      <canvas
        ref={ref}
        className="xv-heat"
        data-overlay-backend="2d"
        onPointerMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const x = Math.floor(((e.clientX - rect.x) * depth.width) / rect.width),
            y = Math.floor(((e.clientY - rect.y) * depth.height) / rect.height);
          const v = depth.read(x, y),
            xyz = project?.(x, y);
          describe(
            x +
              ", " +
              y +
              " · " +
              (Number.isFinite(v) ? v.toFixed(depth.encoding === "32FC1" ? 4 : 0) : "—") +
              " " +
              (depth.encoding === "32FC1" ? "m" : depth.encoding === "16UC1" ? "mm" : "DN") +
              (xyz ? " · XYZ " + xyz.map((v) => v.toFixed(3)).join(", ") + " m" : ""),
          );
        }}
      />
      <output className="xv-depth-value">{label}</output>
      {depth.encoding !== "mono16" && (
        <div className="xv-depth-cloud" onMouseDown={(e) => e.stopPropagation()}>
          <label>
            <input type="checkbox" checked={rectified} onChange={(e) => rectify(e.target.checked)} />
            {t("lab.rectified")}
          </label>
          <span title={project ? t("lab.metricPly") : t("lab.depthMismatch")}>
            <Button
              size="sm"
              disabled={!project}
              onClick={() => {
                if (!project) return;
                const cloud = depthCloud(depth, project);
                if (!cloud.length) {
                  toast(t("lab.tooFew"), "info");
                  return;
                }
                download("depth-" + time + ".ply", exportCloud(cloud, "ply"));
              }}
            >
              PLY ↓ · {step} px
            </Button>
          </span>
        </div>
      )}
    </>
  );
}
interface Marks {
  annotations?: Primitive[];
  boxes?: Primitive[];
  width?: number;
  height?: number;
}
export function SensorOverlay({
  ds,
  ch,
  time,
  width,
  height,
  linkedObject,
  onLinkObject,
}: ObjectLink & { ds: DataSource; ch: Channel; time: number; width: number; height: number }) {
  const data = useMemo(() => {
    try {
      return message(ds, ch, time) as Marks;
    } catch {
      return;
    }
  }, [ds, ch, time]);
  const list = data?.annotations ?? data?.boxes;
  const targets = useMemo(() => Array.isArray(list) ? normalizeMarks(list, ch.id) : null, [list, ch.id]);
  if (!targets) return null;
  const w = Number(data?.width) || width, h = Number(data?.height) || height;
  if (denseMarks(targets)) return <OverlayCanvas batch={{width:w, height:h, targets}}
    linkedObject={linkedObject} onLinkObject={onLinkObject}/>;
  return (
    <svg
      className="xv-sensor-overlay"
      data-overlay-backend="svg"
      viewBox={"0 0 " + w + " " + h}
      preserveAspectRatio="none"
    >
      {targets.map((m, i) => {
        const { id, x, y, points } = m;
        const coords = points.map((p) => p.x + "," + p.y).join(" ");
        const selected = isLinked(m,linkedObject);
        const toggle = id && onLinkObject ? () => onLinkObject(selected ? null : { channel: ch.id, id }) : undefined;
        return (
          <g key={i} data-mark={id} data-active={selected} onClick={toggle}
            role={toggle ? "button" : undefined} tabIndex={toggle ? 0 : undefined}
            aria-label={toggle ? m.label || id : undefined} aria-pressed={toggle ? selected : undefined}
            onKeyDown={event=>{
              if (toggle && (event.key==="Enter" || event.key===" ")) {
                event.stopPropagation();
                event.preventDefault();
                toggle();
              }
            }}>
            {m.kind === "mask" ? (
              <polygon points={coords} fill="currentColor" fillOpacity=".35" />
            ) : m.kind === "flow" ? (
              <>
                <line x1={x} y1={y} x2={x + m.w} y2={y + m.h} />
                <circle cx={x} cy={y} r="2" />
              </>
            ) : points.length ? (
              <>
                <polyline points={coords} />
                {points.map((p, k) => (
                  <circle key={k} cx={p.x} cy={p.y} r="3" />
                ))}
              </>
            ) : (
              <rect x={x} y={y} width={m.w} height={m.h} />
            )}
            <text x={x} y={Math.max(16, y - 4)}>
              {m.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
