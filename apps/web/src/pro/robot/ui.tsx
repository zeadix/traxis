import { localText } from "../../i18n.ts";
import { useState, type ReactNode } from "react";
import { Button } from "../../ui/Button";
import words from "./words.json";
import type { Foot } from "./analysis";

type Word = keyof typeof words;
export const labels = (en: boolean) => (word: Word) => (en ? localText(words[word][1]) : words[word][0]);
export type Labels = ReturnType<typeof labels>;
export const fmt = (v?: number, places = 1, unit = "") =>
  v == null || !Number.isFinite(v) ? "—" : v.toFixed(places) + unit;
export const signed = (v?: number, unit = "", digits = 0) => (v != null && v > 0 ? "+" : "") + fmt(v, digits, unit);
export const percent = (v?: number) => fmt(v != null ? Math.round(v * 100) : undefined, 0, "%");
export const title = (l: Labels, id: string) =>
  id === "L" || id === "R" ? l(id === "L" ? "left" : "right")
  : /^(F|M|R)[LR]$/.test(id) ? l(id as Word) : id;
export const contactText = (l: Labels, f: Foot) => l(f.contact == null ? "unknown" : f.contact ? "contact" : "swing") +
  (f.derived ? "*" : "");
export const switchText = (l: Labels, grip?: boolean) => grip == null ? "—" : l(grip ? "close" : "open");

export function Values({items}: {items: [string, ReactNode][]}) {
  return <dl className="pr-values">
    {items.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl>;
}

export function Meter({ratio}: {ratio?: number}) {
  return <svg className="pr-meter" width="100%" height="5" viewBox="0 0 100 5" preserveAspectRatio="none" aria-hidden="true">
    <rect width="100" height="5" rx="2" fill="var(--xv-canvas-grid)"/>
    {ratio != null && <rect width={100*Math.max(0,Math.min(1,ratio))} height="5" rx="2" fill="currentColor"/>}
  </svg>;
}

// Keep control identity through sparse or reordered messages. Remember only IDs,
// never a previous position, load, contact or timestamp. Binding changes remount us.
export function useSlots<T extends {id:string}>(rows:T[], missing:(id:string)=>T) {
  const [ids,remember]=useState<string[]>([]);
  const map=new Map(rows.map(row=>[row.id,row]));
  const known=new Set(ids);
  const added=Array.from(map.keys()).filter(id=>!known.has(id));
  const next=!added.length?ids:ids.length+added.length<=512 && ids.some(id=>map.has(id))
    ?[...ids,...added]:Array.from(map.keys());
  if (next!==ids) remember(next);
  return next.map(id=>map.get(id)??missing(id));
}

export function Chips({ids, active, select, l,disabled}: {
  ids:string[]; active?:string; select:(id:string)=>void; l:Labels; disabled?:(id:string)=>boolean
}) {
  return <div className="pr-chips">{ids.map(id =>
    <Button key={id} variant="ghost" size="sm" active={id===active} aria-pressed={id===active}
      data-leg={id} disabled={disabled?.(id)} onClick={()=>select(id)} title={title(l,id)}>{id}</Button>
  )}</div>;
}

export function Hint({children}: {children:ReactNode}) {
  return <div className="pr-hint">{children}</div>;
}

export function PlotGrid() {
  return <g stroke="var(--xv-canvas-grid)" strokeWidth=".8" opacity=".55">
    {Array.from({length: 11}, (_, i) => <line key={i} x1={10+i*30} x2={10+i*30} y1="5" y2="215"/>)}
    {Array.from({length: 8}, (_, i) => <line key={i} y1={5+i*30} y2={5+i*30} x1="10" x2="310"/>)}
  </g>;
}
