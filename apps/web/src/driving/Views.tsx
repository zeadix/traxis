import { useId, useState, type ReactNode } from "react";
import { getLang, localText } from "../i18n";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { functionNames, type DrivingState, type ParkingScene, type Point } from "./types";
import words from "./viewWords.json";
import "./views.css";

function label(key: keyof typeof words) {
  const pair = words[key];
  return getLang() === "zh" ? pair[0] : localText(pair[1]);
}

function isFeature(code: string): code is typeof functionNames[number] {
  return functionNames.some(name => name === code);
}

/** Only translate known enum constants. Preserve arbitrary signal values and function IDs. */
export function displayValue(value: string): string {
  return /^[A-Z_]+$/.test(value) && Object.hasOwn(words, value) && !isFeature(value)
    ? label(value as keyof typeof words) : value;
}

function tone(value?: string) {
  switch (value) {
    case "FAULT": case "FAILED": case "EMERGENCY": case "ABORTED": return "danger";
    case "LIMITED": case "PAUSED": case "TAKEOVER": case "DISENGAGED": return "warn";
    case "ACTIVE": case "SYSTEM": case "AUTONOMOUS": case "COMPLETED": return "active";
    case "READY": case "ASSISTED": return "ready";
  }
}

function elapsed(seconds?: number) {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return;
  const total = Math.floor(seconds * 1000);
  return [Math.floor(total / 3600000), Math.floor(total / 60000) % 60, Math.floor(total / 1000) % 60]
    .map(n => String(n).padStart(2, "0")).join(":") + "." + String(total % 1000).padStart(3, "0");
}

function Readout({ name, value, status }: {
  name: keyof typeof words; value?: string | number; status?: string;
}) {
  const text = typeof value === "string" ? displayValue(value) : value;
  return <div data-field={name} data-tone={tone(status)}>
    <dt title={label(name)}>{label(name)}</dt>
    <dd title={value == null ? label("missing") : String(value)}>{text ?? "—"}</dd>
  </div>;
}

function Mode({ state: s, duration }: { state: DrivingState; duration?: number }) {
  const name = s.active_function;
  const requested = s.takeover_request;
  return <div className="drv-mode">
    <header data-tone={tone(s.control_mode)}>
      <svg viewBox="0 0 40 40" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <circle cx="20" cy="20" r="16.5" strokeWidth="3.5"/>
        <circle cx="20" cy="20" r="5.2"/>
        <path d="M4 17Q10 16 15 18M36 17Q30 16 25 18M5 22Q17 22 17 36M35 22Q23 22 23 36"/>
      </svg>
      <div>
        <strong title={s.control_mode}>{s.control_mode ? displayValue(s.control_mode) : "—"}</strong>
        <span title={name}>{name ? (isFeature(name) ? name + " · " + label(name) : name) : label("function") + " —"}</span>
      </div>
      <div><span>{label("duration")}</span><time>{elapsed(duration) ?? "—"}</time></div>
    </header>
    <dl className="drv-readings">
      <Readout name="lateral" value={s.lateral} status={s.lateral}/>
      <Readout name="longitudinal" value={s.longitudinal} status={s.longitudinal}/>
      <Readout name="phase" value={s.phase} status={s.phase}/>
      <Readout name="gear" value={s.gear}/>
      <Readout name="operation" value={s.operation_mode}/>
      <Readout name="control_enabled" value={s.control_enabled==null?undefined:label(s.control_enabled?"enabled":"disabled")}/>
      <Readout name="in_transition" value={s.in_transition==null?undefined:label(s.in_transition?"switching":"stable")}/>
      <Readout name="request" value={requested == null ? undefined : label(requested ? "yes" : "no")}
        status={requested ? "TAKEOVER" : undefined}/>
      <Readout name="reason" value={s.reason}/>
      <Readout name="fault" value={s.fault_code}/>
    </dl>
  </div>;
}

const groups = [
  { labelKey: "driving", icon: "route", names: functionNames.slice(0, 9) },
  { labelKey: "safety", icon: "activity", names: functionNames.slice(9, 15) },
  { labelKey: "parking", icon: "target", names: functionNames.slice(15) },
] as const;

function Functions({ state }: { state: DrivingState }) {
  const signals = state.functions ?? {};
  return <div className="drv-functions">
    {groups.map(({ labelKey, icon, names }) => <section key={labelKey}>
      <h4><Icon name={icon} size={14}/>{label(labelKey)}</h4>
      <dl className="drv-readings">
        {names.map(name => {
          const value = signals[name];
          const title = label(name) + " · " + (value ? displayValue(value) : label("missing"));
          return <div key={name} data-field={name} data-tone={tone(value)} title={title}>
            <dt aria-label={name + " · " + label(name)}>{name}</dt>
            <dd aria-label={value ? displayValue(value) : label("missing")}>{value ? displayValue(value) : "—"}</dd>
          </div>;
        })}
      </dl>
    </section>)}
  </div>;
}

// The car is a schematic. Scene points describe metres relative to its centre.
// Each metre is 10 viewBox units. The SVG is oriented with forward at the top.
const positions = (points: Point[]) => points.map(p => -p.y * 10 + "," + -p.x * 10).join(" ");
const rounded = (d: number) => d.toFixed(2) + " m";

function Slot({ slot, target, hatch }: {
  slot: NonNullable<ParkingScene["slots"]>[number]; target: boolean; hatch: string;
}) {
  const { corners, available, id } = slot;
  if (corners.length < 3) return null;
  const x = -10 * corners.reduce((sum, p) => sum + p.y, 0) / corners.length;
  const y = -10 * corners.reduce((sum, p) => sum + p.x, 0) / corners.length;
  const status = available == null ? "UNKNOWN" : available ? "available" : "unavailable";
  const color = target ? "var(--xv-series-2)" : "var(--xv-canvas-label)";
  return <g data-slot={id} data-target={target}>
    <title>{[id, target && label("target"), label(status)].filter(Boolean).join(" · ")}</title>
    <polygon points={positions(corners)} stroke={color} strokeWidth={target ? 2 : 1}
      vectorEffect="non-scaling-stroke" strokeDasharray={target || available ? undefined : "3 2"}
      fill={available === false ? "url(#" + hatch + ")" : color} fillOpacity={available === false ? 1 : target ? .14 : .04}/>
    <text x={x} y={y} textAnchor="middle" dominantBaseline="central" fontWeight={target ? 700 : 500}
      stroke="var(--xv-canvas-bg)" strokeWidth={1.6} paintOrder="stroke" fill={target ? "var(--xv-ok)" : "var(--xv-text-mid)"}
      fontSize={target ? 7 : 6}>{id.length > 8 ? id.slice(0, 7) + "…" : id}</text>
  </g>;
}

function Ego() {
  return <g className="drv-ego">
    <path d="M-8.9 -14Q-9 -20.8 -5 -21.8Q0 -22.9 5 -21.8Q9 -20.8 8.9 -14L8.9 18Q8.9 22.3 5 22.3H-5Q-8.9 22.3 -8.9 18Z"
      stroke="var(--xv-text)" strokeWidth=".8" fill="var(--xv-bg-elevated)"/>
    <path d="M-7 -11Q0 -14 7 -11L5.7 -4Q0 -5.5 -5.7 -4Z M-5.8 10Q0 11 5.8 10L7 15Q0 16.5 -7 15Z
      M-7.6 -9L-6 -3V9L-7.6 13Z M7.6 -9L6 -3V9L7.6 13Z" fill="var(--xv-text-mid)"/>
    <path d="M-5.4 -3Q0 -4 5.4 -3V9Q0 10 -5.4 9Z" fill="var(--xv-series-1)" opacity=".26"/>
    <path d="M-8 -19L-4 -20 M8 -19L4 -20" stroke="var(--xv-series-1)" strokeWidth="1.7"/>
    <path d="M-8 19L-4 20 M8 19L4 20" stroke="var(--xv-series-4)" strokeWidth="1.7"/>
    <path d="M-4 4L0 -1L4 4" fill="none" stroke="var(--xv-text)" strokeWidth="1.4"/>
  </g>;
}

/** Distances are measured from the body. Keep every sample at its original bearing. */
function Sonar({ samples }: { samples: number[] }) {
  const step = Math.PI * 2 / samples.length;
  const half = Math.min(.24, step * .4);
  return samples.map((d, index) => {
    if (!Number.isFinite(d) || d < 0) return null;
    const angle = step * index;
    const radius = Math.min(8.9 / Math.abs(Math.sin(angle)), 22.35 / Math.abs(Math.cos(angle)));
    const arc = (d * 10 + radius) * Math.tan(half);
    const distance = d * 10 + radius;
    return <g key={index} transform={"rotate(" + 360 * index / samples.length + ")"} stroke="var(--xv-series-3)">
      <title>{"USS " + (index + 1) + " · " + rounded(d)}</title>
      <path d={`M0 -${radius}V-${distance}`} strokeDasharray="1.5 1.5" opacity=".75"/>
      <path d={`M-${arc} -${distance}Q0 -${distance + arc * Math.tan(half)} ${arc} -${distance}`}
        fill="none" strokeWidth="1.5" vectorEffect="non-scaling-stroke"/>
    </g>;
  });
}

const layers = ["planned", "actual", "prediction"] as const;
type Layer = typeof layers[number];
const zooms = [.5, .75, 1, 1.5, 2, 2.5];

function ParkingView({ state: s }: { state: DrivingState }) {
  const scene = s.scene ?? {};
  const id = useId();
  const grid = id + "-grid", hatch = id + "-hatch";
  const [level, setLevel] = useState(2);
  const [hidden, setHidden] = useState<Partial<Record<Layer, boolean>>>({});
  const zoom = zooms[level];
  const enabled = (key: Layer) => (scene[key]?.length ?? 0) >= (key === "prediction" ? 3 : 2);
  const distances = scene.uss?.filter(d => Number.isFinite(d) && d >= 0) ?? [];
  const hasScene = Boolean(scene.slots?.length || scene.obstacles?.length || distances.length || layers.some(enabled));
  const progress = s.progress != null && s.progress >= 0 && s.progress <= 100 ? s.progress : undefined;
  const extent = 110 / zoom;
  return <div className="drv-parking">
    <header>
      <strong title={s.phase} data-tone={tone(s.phase)}>
        {s.active_function && s.active_function + " · "}{s.phase ? displayValue(s.phase) : "—"}
      </strong>
      <span aria-label={label("progress")}>{progress == null ? "—" : Math.round(progress) + "%"}</span>
      <div className="drv-progress"><div style={{ width: (progress ?? 0) + "%" }}/></div>
    </header>
    <div className="drv-map">
      <svg viewBox={[-extent, -extent, extent * 2, extent * 2].join(" ")} role="img" aria-label={label("parkingScene")}>
        <defs>
          <pattern id={grid} width="10" height="10" patternUnits="userSpaceOnUse">
            <path d="M0 10V0H10" stroke="var(--xv-canvas-grid)" fill="none" strokeWidth=".6" vectorEffect="non-scaling-stroke"/>
          </pattern>
          <pattern id={hatch} width="4" height="4" patternUnits="userSpaceOnUse">
            <path d="M0 4L4 0" stroke="var(--xv-canvas-faint)" opacity=".45" strokeWidth=".8"/>
          </pattern>
        </defs>
        <rect x="-300%" y="-300%" width="600%" height="600%" fill={"url(#" + grid + ")"}/>
        {scene.slots?.map((slot, i) => <Slot key={i} slot={slot} target={s.target_slot_id === slot.id} hatch={hatch}/>)}
        {layers.map(key => !hidden[key] && enabled(key) && (key === "prediction"
          ? <polygon className="drv-prediction" key={key} points={positions(scene[key]!)} vectorEffect="non-scaling-stroke"/>
          : <polyline className={"drv-" + key} key={key} points={positions(scene[key]!)} vectorEffect="non-scaling-stroke"/>))}
        {distances.length > 0 && <Sonar samples={scene.uss!}/>}
        {hasScene && <Ego/>}
        {scene.obstacles?.map(({ x, y }, i) =>
          <path key={i} d="M-2 -2L2 2M2 -2L-2 2" transform={`translate(${-10 * y} ${-10 * x})`}
            stroke="var(--xv-series-4)" strokeWidth={1.5}><title>{label("OBSTACLE")}</title></path>)}
      </svg>
      {!hasScene && <span>{label("missingScene")}</span>}
      <aside>
        <Button size="sm" disabled={!hasScene || level === 0} icon="minus" aria-label={label("zoomOut")}
          title={label("zoomOut")} onClick={() => setLevel(level - 1)}/>
        <Button size="sm" disabled={!hasScene} title={label("reset")} aria-label={label("reset")}
          onClick={() => setLevel(2)}>{zoom}×</Button>
        <Button size="sm" disabled={!hasScene || level === zooms.length - 1} icon="plus" aria-label={label("zoomIn")}
          title={label("zoomIn")} onClick={() => setLevel(level + 1)}/>
      </aside>
    </div>
    <dl className="drv-readings">
      <Readout name="target" value={s.target_slot_id}/>
      <Readout name="type" value={s.parking_type}/>
      <Readout name="gear" value={s.gear}/>
      <Readout name="remaining" value={s.remaining_distance == null ? undefined : rounded(s.remaining_distance)}/>
      <Readout name="maneuvers" value={s.maneuvers}/>
      <Readout name="nearest" value={distances.length ? rounded(Math.min(...distances)) : undefined}/>
      <Readout name="reason" value={s.reason}/>
      <Readout name="fault" value={s.fault_code}/>
    </dl>
    <footer>
      {layers.map(key => <Button key={key} size="sm" variant="ghost" disabled={!enabled(key)}
        aria-pressed={!hidden[key]} onClick={() => setHidden(old => ({ ...old, [key]: !old[key] }))}>
        <svg width="14" height="8" aria-hidden="true"><path className={"drv-" + key} d={key === "prediction" ? "M1 1H13V7H1Z" : "M0 4H14"}/></svg>
        {label(key)}
      </Button>)}
    </footer>
  </div>;
}

export function DrivingView({ type, state, duration }: {
  type: "driveMode" | "driveFunctions" | "driveParking"; state: DrivingState; duration?: number;
}): ReactNode {
  return <div className="drv-view" data-view={type}>
    {type === "driveMode" ? <Mode state={state} duration={duration}/> :
      type === "driveFunctions" ? <Functions state={state}/> : <ParkingView state={state}/>}
  </div>;
}
