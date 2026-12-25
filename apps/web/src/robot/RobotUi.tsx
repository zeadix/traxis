import { type ReactNode } from "react";
import { Button } from "../ui/Button";
import { TopicSelect } from "../ui/TopicSelect";
import { display, valid } from "./robotData";
import { word, type Label, type Props, type Input } from "./robotRead";

export function Binding({input, set, label}: {input:Input; set:Props["set"]; label:Label}) {
  const {id, channel, automatic, key, options} = input;
  return <label className="rb-binding">
    <span>{word(label)}</span>
    <TopicSelect className="xv-select" value={typeof id==="number" ? id : ""}
      disabled={!options.length} aria-label={word(label)} title={channel?.topic}
      onChange={event=>set(key,event.target.value==="" || (key==="channel" && event.target.value==="-1") ? null : Number(event.target.value))}>
      {key!=="channel" && <option value="">{word("auto")} · {automatic?.topic || word("noMatch")}</option>}
      <option value={-1}>{word(key==="channel" ? "noMatch" : "off")}</option>
      {typeof id==="number" && id>=0 && !channel && <option value={id} disabled>{word("noMatch")} #{id}</option>}
      {options.map(c=><option key={c.id} value={c.id} data-schema={c.schemaName}>{c.topic}</option>)}
    </TopicSelect>
  </label>;
}

export function Bar({children}:{children:ReactNode}) {
  return <div className="rb-bar">{children}</div>;
}
export function Notice({children}:{children?:ReactNode}) {
  return <div className="rb-notice" data-warning={!!children}>{children || "\u00a0"}</div>;
}
export function Measures({items}: {items: [string,ReactNode][]}) {
  return <dl className="rb-values">{items.map(([label,value])=>
    <div key={label}><dt>{label}</dt><dd>{value ?? "—"}</dd></div>)}</dl>;
}
export function fmtVec(v: number[] | undefined, digits=3) {
  return v?.map(x=>display(x,digits)).join("  ") || "—";
}
export function metric(value:unknown, unit="", digits=3) {
  return valid(value) ? display(value,digits)+(unit ? " "+unit : "") : "—";
}
export function Choices<T extends string>({options, current, change, label}:{
  options:[T,string][]; current:T; change:(id:T)=>void; label:Label
}) {
  return <div role="group" aria-label={word(label)} className="rb-choices">
    {options.map(([id,title])=><Button size="sm" key={id} active={current===id}
      aria-pressed={current===id} onClick={()=>change(id)}>{title}</Button>)}
  </div>;
}
const palette = ["var(--xv-series-1)", "var(--xv-series-2)", "var(--xv-series-3)", "var(--xv-series-4)", "var(--xv-series-5)", "var(--xv-series-6)", "var(--xv-series-7)", "var(--xv-series-8)"];
export const color = (i:number) => palette[i%palette.length];
