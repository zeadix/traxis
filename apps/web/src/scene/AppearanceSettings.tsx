import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { localWords, getLocale, getLang, subscribeLang } from "../i18n";
import type { ChannelLike } from "../panels/registry";
import { download } from "../review";
import { getSkin, getTheme, subscribeTheme } from "../theme";
import { Button } from "../ui/Button";
import { Icon, type IconName } from "../ui/Icon";
import { TopicSelect } from "../ui/TopicSelect";
import {
  cloudQualities, defaultPair, envKeys, maxCloudPoints, minCloudPoints, pointBudget, parseSceneStyle, readSceneStyle, resolveBackdrop, sceneBackdrops, sceneRoles,
  type CloudStyle, type ColorPair, type PaintOverride, type SceneRole, type SceneStyle, type TopicStyle,
} from "./appearance";
import { previewEnvironment } from "./skinEnvironment";
import words from "./appearanceWords.json";
import "./appearance.css";

type Word = keyof typeof words.en;
const text = (word: Word) => localWords(words[getLang()])[word];
const keys = (record?: object) => Object.keys(record ?? {});
// Clearing the last override also clears its container. No empty topic entries in saved layouts.
function optional<T extends object>(value: T): T | undefined {
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  return entries.length ? Object.fromEntries(entries) as T : undefined;
}

function options(values: readonly Word[]) {
  return values.map(key => <option key={key} value={key}>{text(key)}</option>);
}

function roleGroup(role: SceneRole) {
  if (["ego", "vehicle", "pedestrian", "obstacle", "lane", "path"].includes(role)) return "road";
  if (["robot", "joint", "foot", "contact", "support", "drone", "vessel"].includes(role)) return "devices";
  if (["goal", "selected", "measure", "alert"].includes(role)) return "overlays";
  return "primitives";
}

function Fold({ name, icon, note, children }: {
  name: Word; icon: IconName; note?: string; children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return <details data-scene-section={name} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>
      <Icon name={icon} size={14}/><span>{text(name)}</span>
      {note && <small>{note}</small>}
      <Icon name="chevron-right" className="sc-caret" size={12}/>
    </summary>
    {open && <div className="sc-stack">{children}</div>}
  </details>;
}

function Restore({ label, reset }: { label: string; reset: () => void }) {
  const name = text("restore") + " · " + label;
  return <Button variant="ghost" size="sm" icon="undo" aria-label={name} title={name} onClick={reset}/>;
}

function Pair({ label, value, fallback, change }: {
  label: string; value?: ColorPair; fallback: ColorPair; change: (pair?: ColorPair) => void;
}) {
  const pair = value ?? fallback;
  const group = useId();
  return <div className="sc-pair" data-custom={!!value}>
    <span>{label}<small>{text(value ? "override" : "inherited")}</small></span>
    {(["light", "dark"] as const).map(scheme => {
      const name = label + " · " + text(scheme);
      return <label key={scheme} title={name + " · " + pair[scheme]}>
        <Icon name={scheme === "light" ? "sun" : "moon"} size={13}/>
        <input type="color" data-scheme={scheme} data-scene-edit={group + scheme} aria-label={name} value={pair[scheme]}
          onChange={e => change({ ...pair, [scheme]: e.target.value })}/>
      </label>;
    })}
    {value && <Restore label={label} reset={() => change()}/>}
  </div>;
}

function Environment({ style, update }: { style: SceneStyle; update: (patch: SceneStyle) => void }) {
  const skin = useSyncExternalStore(subscribeTheme, getSkin);
  const theme = useSyncExternalStore(subscribeTheme, getTheme);
  const [light, dark] = useMemo(() => [
    previewEnvironment("light", style.preset), previewEnvironment("dark", style.preset),
  ], [skin, theme, style.preset]);
  return envKeys.map(key => <Pair key={key} label={text(key)} value={style.environment?.[key]}
    fallback={{ light: light[key], dark: dark[key] }} change={pair => update({
      environment: optional({ ...style.environment, [key]: pair }),
    })}/>);
}

function Strength({ setting, value, disabled, update }: {
  setting: "light" | "shadow" | "gradientStrength"; value: number;
  disabled?: boolean; update: (patch: SceneStyle) => void;
}) {
  const group = useId();
  const name = text(setting === "light" ? "illumination" : setting);
  const level = Math.round(value * 100);
  return <div className="sc-slider">
    <span>{name}</span>
    <input type="range" data-scene-edit={group} data-scene-gradient={setting === "gradientStrength" ? "" : undefined}
      aria-label={name} min={0} max={100} value={level} aria-valuetext={level + "%"} disabled={disabled}
      onChange={e => update({ [setting]: e.target.valueAsNumber / 100 })}/>
    <output>{level}%</output>
  </div>;
}

function Numeric({ label, value, min, max, step = 1, placeholder, unit, change }: {
  label: Word; value?: number; min: number; max: number; step?: number;
  placeholder?: string; unit?: string; change: (n?: number) => void;
}) {
  // Hold incomplete decimals locally without committing invalid values to the workspace.
  const [draft, setDraft] = useState<string>();
  const group = useId();
  const name = text(label);
  return <div className="sc-row">
    <span>{name}</span>
    <div className="sc-inline">
      <input className="xv-input" aria-label={name} data-scene-number={label} data-scene-edit={group} type="number"
        min={min} max={max} step={step} title={name + " · " + min + " – " + max}
        value={draft ?? value ?? ""} placeholder={placeholder ?? text("inherit")}
        onBlur={() => setDraft(undefined)} onChange={e => {
          const el = e.currentTarget;
          setDraft(el.value);
          if (el.validity.valid) change(el.value ? el.valueAsNumber : undefined);
        }}/>
      {unit}
      {value !== undefined && <Restore label={name} reset={() => change()}/>}
    </div>
  </div>;
}

function Paint({ paint, fallback, change, role }: {
  paint: PaintOverride; fallback: ColorPair; change: (patch: PaintOverride) => void; role?: SceneRole;
}) {
  return <>
    <Pair label={text("color")} value={paint.color} fallback={fallback} change={color => change({ color })}/>
    <Numeric label="opacity" unit="%" value={paint.opacity === undefined ? undefined : +(paint.opacity * 100).toFixed(4)}
      min={0} max={100} change={n => change({ opacity: n === undefined ? undefined : n / 100 })}/>
    {role !== "point" && role !== "label" && <>
      {(!role || !["line", "pose", "measure", "path", "goal", "lane"].includes(role)) && <label className="sc-row">
        <span>{text("surface")}</span>
        <select className="xv-select" value={paint.surface ?? ""}
          onChange={e => change({ surface: (e.target.value || undefined) as PaintOverride["surface"] })}>
          <option value="">{text("inherit")}</option>
          {options(["solid", "wire", "outline"])}
        </select>
      </label>}
      <Numeric label="lineWidth" value={paint.lineWidth} min={0.25} max={6} step={0.25}
        unit="×" change={lineWidth => change({ lineWidth })}/>
    </>}
    {(!role || role === "label") && <Numeric label="textScale" value={paint.textScale}
      min={0.5} max={3} step={0.1} unit="×" change={textScale => change({ textScale })}/>}
  </>;
}

function CloudRange({ cloud, base, change }: { cloud: CloudStyle; base?: CloudStyle; change: (patch: CloudStyle) => void }) {
  const group = useId();
  const [draft, setDraft] = useState<{min: string; max: string}>();
  const shown = draft ?? { min: String(cloud.min ?? ""), max: String(cloud.max ?? "") };
  const invalid = (pair: typeof shown) => !!pair.min && !!pair.max && +pair.min >= +pair.max;
  return <div className="sc-range" onBlur={e => {
    if (!e.currentTarget.contains(e.relatedTarget)) setDraft(undefined);
  }}>
    {(["min", "max"] as const).map(key => <label key={key}>
      {text(key)}
      <input className="xv-input" type="number" data-scene-edit={group + key} step="any"
        placeholder={String(base?.[key] ?? text("auto"))} aria-invalid={invalid(shown)}
        value={shown[key]} onChange={e => {
          const pair = { ...shown, [key]: e.target.value };
          setDraft(pair);
          if (!invalid(pair) && e.currentTarget.validity.valid) {
            change({ min: pair.min ? +pair.min : undefined, max: pair.max ? +pair.max : undefined });
          }
        }}/>
    </label>)}
    {invalid(shown) && <p role="alert">{text("rangeError")}</p>}
  </div>;
}

function Cloud({ cloud, base, change, pair, color, setColor }: {
  cloud: CloudStyle; base?: CloudStyle; change: (patch?: CloudStyle) => void;
  pair: ColorPair; color?: ColorPair; setColor: (value?: ColorPair) => void;
}) {
  const id = useId();
  const inherited = base?.mode ?? (color ? "flat" : "auto");
  const mode = cloud.mode ?? inherited;
  return <>
    <label className="sc-row">
      <span>{text("colorMode")}</span>
      <select className="xv-select" data-scene-cloud="" value={cloud.mode ?? (base ? "" : inherited)}
        onChange={e => change({ mode: (e.target.value || undefined) as CloudStyle["mode"] })}>
        {base && <option value="">{text("inherit")} · {text(inherited)}</option>}
        {options(["auto", "flat", "field", "rgba-separate", "packed"])}
      </select>
    </label>
    {mode === "flat" && <Pair label={text("color")} value={color} fallback={pair} change={setColor}/>}
    {mode === "field" && <>
      <label className="sc-row">
        <span>{text("scalar")}</span>
        <input className="xv-input" data-scene-edit={id} list={id} value={cloud.field ?? ""} maxLength={256}
          placeholder={base?.field ?? "z"} onChange={e => change({ field: e.target.value || undefined })}/>
      </label>
      <datalist id={id}>{["x", "y", "z", "intensity", "<distance>"].map(f => <option key={f} value={f}/>)}</datalist>
      <label className="sc-row">
        <span>{text("palette")}</span>
        <select className="xv-select" value={cloud.palette ?? (base ? "" : "turbo")}
          onChange={e => change({ palette: (e.target.value || undefined) as CloudStyle["palette"] })}>
          {base && <option value="">{text("inherit")} · {text(base.palette ?? "turbo")}</option>}
          {options(["turbo", "viridis", "icefire", "mono"])}
        </select>
      </label>
      <CloudRange cloud={cloud} base={base} change={change}/>
    </>}
    <Numeric label="size" value={cloud.size} placeholder={String(base?.size ?? 2)} min={1} max={12} unit="px"
      change={size => change({ size })}/>
    {!!keys(cloud).length && <Button size="sm" onClick={() => change()}>{text("resetCloud")}</Button>}
  </>;
}

type Rules = NonNullable<TopicStyle["rules"]>;
function FieldRules({ rules, fallback, paths, change }: {
  rules: Rules; fallback: ColorPair; paths: string[]; change: (rules: Rules) => void;
}) {
  const fields = useId();
  const [field, setField] = useState("");
  const [value, setValue] = useState("");
  const [selected, select] = useState<number>(0);
  const index = Math.min(selected, rules.length - 1);
  const rule = rules[index];
  const next = { field: field.trim(), value };
  const duplicate = rules.some(rule => rule.field === next.field && rule.value === value);
  let invalid = false;
  try { parseSceneStyle({ topics: { current: { rules: [next] } } }); } catch { invalid = true; }
  const add = !!next.field && !!value && !duplicate && !invalid && rules.length < 64;
  return <>
    <p>{text("ruleHint")}</p>
    <form className="sc-conditions" onSubmit={e => {
      e.preventDefault();
      if (!add) return;
      change([...rules, next]);
      select(rules.length);
      setValue("");
    }}>
      <input className="xv-input" list={fields} value={field} maxLength={256}
        data-scene-field="" aria-label={text("ruleField")} placeholder={text("ruleField")}
        onChange={e => setField(e.target.value)}/>
      <datalist id={fields}>{Array.from(new Set(paths), path => <option key={path} value={path}/>)}</datalist>
      <span>=</span>
      <input className="xv-input" value={value} maxLength={1024}
        data-scene-value="" aria-label={text("ruleValue")} placeholder={text("ruleValue")}
        onChange={e => setValue(e.target.value)}/>
      <Button type="submit" icon="plus" size="sm" title={text("addRule")}
        aria-label={text("addRule")} disabled={!add} data-scene-add-rule=""/>
    </form>
    {duplicate && <p role="alert">{text("duplicate")}</p>}
    {invalid && !!value && <p role="alert">{text("badRule")}</p>}
    {rules.length >= 64 && <p role="status">{text("ruleLimit")}</p>}
    {rule && <div className="sc-rule sc-stack" key={JSON.stringify([index, rule.field, rule.value])}>
      <div className="sc-inline">
        <select className="xv-select" aria-label={text("rules")} data-scene-rule=""
          value={index} onChange={e => select(Number(e.target.value))}>
          {rules.map((r, i) => <option key={i} value={i}>{i + 1}. {r.field} = {r.value}</option>)}
        </select>
        <Button variant="ghost" size="sm" icon="trash" aria-label={text("removeRule")}
          title={text("removeRule")} onClick={() => change(rules.filter((_, i) => i !== index))}/>
      </div>
      {index > 0 && <Button variant="ghost" icon="arrows-up-down" size="sm" onClick={() => {
        change([rule, ...rules.filter((_, i) => i !== index)]);
        select(0);
      }}>{text("firstRule")}</Button>}
      <Paint paint={rule} fallback={fallback}
        change={patch => change(rules.map((r, i) => i === index ? { ...r, ...patch } : r))}/>
    </div>}
  </>;
}

function Topics({ channels, active, style, change }: {
  channels: ChannelLike[]; active: number[]; style: SceneStyle; change: (style: SceneStyle) => void;
}) {
  const [picked, pick] = useState("");
  const enabled = new Set(active);
  const byTopic = new Map(channels.map(channel => [channel.topic, channel]));
  const enabledTopics = new Set(channels.filter(channel => enabled.has(channel.id)).map(c => c.topic));
  const topics = new Set([...enabledTopics, ...byTopic.keys(), ...keys(style.topics)]);
  const topic = topics.has(picked) ? picked : topics.values().next().value;
  if (!topic) return <p>{text("noTopics")}</p>;
  const channel = byTopic.get(topic);
  const saved = Object.hasOwn(style.topics ?? {}, topic);
  const current = saved ? style.topics![topic] : {};
  const update = (patch?: TopicStyle) => change({ topics: optional({
    ...style.topics, [topic]: patch && optional({ ...current, ...patch }),
  }) as SceneStyle["topics"] });
  const point = style.roles?.point?.color ?? defaultPair("point", style.preset);
  const fallback = channel?.kind === "pointcloud" ? point : defaultPair("box", style.preset);
  let blocked = !saved && keys(style.topics).length >= 512;
  try { parseSceneStyle({ topics: { [topic]: {} } }); } catch { blocked = true; }
  return <>
    <TopicSelect className="xv-select" data-scene-topic="" value={topic} title={topic}
      aria-label={text("topic")} onChange={e => pick(e.target.value)}>
      {Array.from(topics, name => <option key={name} value={name} data-topic={name}
        data-schema={byTopic.get(name)?.schemaName}>{name}{Object.hasOwn(style.topics ?? {}, name) ? " · " + text("override") : ""}</option>)}
    </TopicSelect>
    {!enabledTopics.has(topic) && <p>{text(channel ? "inactiveTopic" : "missingTopic")}</p>}
    {blocked ? <p role="alert">{text("badTopic")}</p> : <div className="sc-stack" key={topic}>
      <Paint paint={current} change={update} fallback={fallback}/>
      <Fold name="rules" icon="braces" note={String(current.rules?.length ?? 0)}>
        <FieldRules rules={current.rules ?? []} fallback={current.color ?? fallback} paths={channel?.paths ?? []}
          change={rules => update({ rules: rules.length ? rules : undefined })}/>
      </Fold>
      <Fold name="topicCloud" icon="cloud-points" note={text(current.cloud?.mode ?? "inherit")}>
        <Cloud cloud={current.cloud ?? {}} base={{ ...style.cloud, mode: style.cloud?.mode ?? (style.roles?.point?.color ? "flat" : undefined) }}
          change={patch => update({ cloud: patch && optional({ ...current.cloud, ...patch }) })}
          color={current.color} pair={point} setColor={color => update({ color })}/>
      </Fold>
      {saved && <Button size="sm" onClick={() => update()}>{text("resetTopic")}</Button>}
    </div>}
  </>;
}

function Profiles({ style, change }: { style: SceneStyle; change: (value: SceneStyle) => void }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const [status, setStatus] = useState<Word>();
  // Discard late reads after switching panels, a newer import or a local edit.
  useEffect(() => () => { request.current++; }, [style]);
  const load = async (file: File) => {
    const ticket = ++request.current;
    if (file.size > 1024 * 1024) return setStatus("tooLarge");
    let raw: string;
    try { raw = await file.text(); }
    catch { if (ticket === request.current) setStatus("readError"); return; }
    if (ticket !== request.current) return;
    try {
      change(parseSceneStyle(JSON.parse(raw)));
      setStatus("imported");
    } catch { setStatus("invalid"); }
  };
  return <>
    <p>{text("filesHint")}</p>
    <div className="sc-actions">
      <input ref={fileInput} type="file" accept=".json,application/json" hidden onChange={e => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (file) void load(file);
      }}/>
      <Button size="sm" icon="folder-open" onClick={() => fileInput.current?.click()}>{text("import")}</Button>
      <Button size="sm" icon="download" data-scene-export="" onClick={() => {
        try {
          download("traxis-scene-style.json", JSON.stringify(style, null, 2), "application/json");
          setStatus(undefined);
        } catch { setStatus("writeError"); }
      }}>{text("export")}</Button>
    </div>
    {status && <p role={status === "imported" ? "status" : "alert"}>{text(status)}</p>}
  </>;
}

export default function AppearanceSettings({ value, channels, active, change }: {
  value: unknown; channels: ChannelLike[]; active: number[]; change: (style: SceneStyle) => void;
}) {
  useSyncExternalStore(subscribeLang, getLocale);
  const theme = useSyncExternalStore(subscribeTheme, getTheme);
  const style = useMemo(() => readSceneStyle(value), [value]);
  const [role, pickRole] = useState<SceneRole>("box");
  const { backdrop, gradientStrength } = resolveBackdrop(style);
  const mode = style.mode ?? "follow";
  const scheme = mode === "light" || mode === "dark" ? mode : theme;
  const original = mode === "original";
  const update = (patch: SceneStyle) => change(optional({ ...style, ...patch }) ?? {});
  const updateRole = (key: SceneRole, patch?: PaintOverride) => update({
    roles: optional({ ...style.roles, [key]: patch && optional({ ...style.roles?.[key], ...patch }) }),
  });
  const count = (values?: object) => keys(values).length ? String(keys(values).length) : undefined;
  return <details className="xv-settings-section xv-scene-style" data-appearance-scheme={scheme}>
    <summary className="xv-section-title">
      <Icon name="sliders" size={14}/>
      <span>{text("title")}</span>
      <small className="sc-scheme"><Icon name={scheme === "light" ? "sun" : "moon"} size={13}/>{text(scheme)}</small>
      <Icon name="chevron-right" className="sc-caret" size={12}/>
    </summary>
    <div className="sc-stack">
      <label className="sc-row">
        <span>{text("mode")}</span>
        <select className="xv-select" data-scene-mode="" value={mode}
          onChange={e => update({ mode: e.target.value as SceneStyle["mode"] })}>
          {options(["follow", "light", "dark", "custom", "original"])}
        </select>
      </label>
      <label className="sc-row">
        <span>{text("preset")}</span>
        <select className="xv-select" data-scene-preset="" disabled={original} value={original ? "standard" : style.preset ?? "standard"}
          onChange={e => update({ preset: e.target.value as SceneStyle["preset"] })}>
          {options(["standard", "wireframe", "mechanical", "contrast"])}
        </select>
      </label>
      <label className="sc-row">
        <span>{text("backdrop")}</span>
        <select className="xv-select" data-scene-backdrop="" value={backdrop}
          onChange={e => update({ backdrop: e.target.value as SceneStyle["backdrop"] })}>
          {sceneBackdrops.map(key => <option key={key} value={key}>{text(key === "flat" ? "solidColor" : key)}</option>)}
        </select>
      </label>
      <Strength setting="gradientStrength" value={backdrop === "flat" ? 0 : gradientStrength}
        disabled={backdrop === "flat"} update={update}/>
      <div className="sc-row sc-options">
        <label className="sc-inline">
          <input type="checkbox" className="xv-settings-toggle" checked={!original && (style.contrast ?? true)} disabled={original}
            onChange={e => update({ contrast: e.target.checked })}/>
          <span>{text("autoContrast")}</span>
        </label>
        <Button size="sm" variant="ghost" data-scene-reset="" icon="undo"
          disabled={!keys(style).length} onClick={() => change({})}>{text("reset")}</Button>
      </div>
      {original && <p>{text("originalHint")}</p>}
    </div>
    <Fold name="cloudDetail" icon="cloud-points" note={text(style.cloudQuality ?? "balanced")}>
      <label className="sc-row">
        <span>{text("cloudDetail")}</span>
        <select className="xv-select" data-scene-quality="" value={style.cloudQuality ?? "balanced"}
          onChange={e => {
            const quality = e.target.value as SceneStyle["cloudQuality"];
            update({cloudQuality: quality === "balanced" ? undefined : quality,
              pointLimit: quality === "customLimit" ? pointBudget(style) : undefined});
          }}>
          {options(cloudQualities)}
        </select>
      </label>
      {style.cloudQuality === "customLimit"
        ? <Numeric label="pointLimit" value={style.pointLimit} min={minCloudPoints} max={maxCloudPoints}
            placeholder={String(pointBudget(style))} change={pointLimit => update({pointLimit})}/>
        : <div className="sc-row"><span>{text("pointLimit")}</span><output>{pointBudget(style).toLocaleString(getLocale())}</output></div>}
      <p>{text("pointLimitHint")}</p>
    </Fold>
    {!original && <Fold name="lights" icon="sun">
      <Strength setting="light" value={style.light ?? .7} update={update}/>
      <Strength setting="shadow" value={style.shadow ?? .5} update={update}/>
    </Fold>}
    <Fold name="environment" icon="grid" note={count(style.environment)}>
      <p>{text("environmentHint")}</p>
      {mode !== "custom" ? <Button size="sm" onClick={() => update({ mode: "custom" })}>
        {text("editEnvironment")}
      </Button> : <Environment style={style} update={update}/>}
    </Fold>
    {!original && <>
      <Fold name="roles" icon="cube" note={count(style.roles)}>
        <select className="xv-select" data-scene-role="" aria-label={text("role")}
          value={role} onChange={e => pickRole(e.target.value as SceneRole)}>
          {(["primitives", "road", "devices", "overlays"] as const).map(group =>
            <optgroup key={group} label={text(group)}>
              {sceneRoles.filter(name => roleGroup(name) === group).map(name => <option key={name} value={name}>
                {text(name)}{style.roles?.[name] ? " · " + text("override") : ""}
              </option>)}
            </optgroup>)}
        </select>
        <Paint key={role} paint={style.roles?.[role] ?? {}} role={role}
          fallback={defaultPair(role, style.preset)} change={patch => updateRole(role, patch)}/>
        {style.roles?.[role] && <Button size="sm" onClick={() => updateRole(role)}>{text("resetRole")}</Button>}
      </Fold>
      <Fold name="cloud" icon="cloud-points" note={text(style.cloud?.mode ?? (style.roles?.point?.color ? "flat" : "auto"))}>
        <Cloud cloud={style.cloud ?? {}} change={patch => update({ cloud: patch && optional({ ...style.cloud, ...patch }) })}
          pair={defaultPair("point", style.preset)} color={style.roles?.point?.color}
          setColor={color => updateRole("point", { color })}/>
      </Fold>
      <Fold name="topics" icon="layers" note={count(style.topics)}>
        <Topics channels={channels} active={active} style={style} change={update}/>
      </Fold>
    </>}
    <Fold name="files" icon="folder-open"><Profiles style={style} change={change}/></Fold>
  </details>;
}
