import type { ReactNode } from "react";

// Shared drawing coordinates and theme colors for samples and actual layout trees.
export const ink = "var(--xv-text)";
export const paper = "var(--xv-canvas-bg)";
export const accent = "var(--xv-accent)";
export const signal = "var(--xv-series-3)";

// A single path avoids per-thumbnail pattern IDs, including when a dock is cloned.
const grid = Array.from({length:19},(_,i)=>"M"+(i*16)+" 0v155").join("") +
  Array.from({length:10},(_,i)=>"M0 "+(i*16)+"h300").join("");

export function PreviewSheet({children, label, sample=false}: {
  children?: ReactNode; label?: string; sample?: boolean;
}) {
  return <svg viewBox="0 0 300 155" className={sample?"xv-device-preview":"xv-layout-preview"}
    role={label?"img":undefined} aria-hidden={label?undefined:true} aria-label={label}
    strokeLinejoin="round" strokeLinecap="round">
    <rect width="300" height="155" fill={paper}/>
    <path d={grid} fill="none" stroke="var(--xv-canvas-grid)" strokeOpacity=".78"/>
    {children}
    {sample && <path d="M10 141H28L34 133L43 147L55 130L61 141H86L91 137L99 141H121"
      fill="none" stroke={signal} strokeWidth="1.7"/>}
  </svg>;
}
