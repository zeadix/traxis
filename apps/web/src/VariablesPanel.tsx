/**
 * Variables 面板：全局变量管理（创建/编辑/删除），供 Plot 等过滤表达式以 $name 引用。
 */
import { t } from "./i18n";
import { useState } from "react";
import type { Variable } from "./variables";
import { Button } from "./ui/Button";

export interface VariablesPanelProps {
  vars: Variable[];
  onChange: (next: Variable[]) => void;
}

export function VariablesPanel({ vars, onChange }: VariablesPanelProps) {
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [kind, setKind] = useState<"number" | "string">("number");

  const [issue, setIssue] = useState<"desk.duplicate"|"desk.invalid"|"">("");
  const bounds = [t("measure.min"), t("measure.max"), t("vars.step")];
  const add = () => {
    const n = name.trim().replace(/^\$/, "");
    if (!n) return;
    if (vars.some(v=>v.name===n)) return setIssue("desk.duplicate");
    if (kind==="number" && (!value.trim()||!Number.isFinite(Number(value)))) return setIssue("desk.invalid");
    setIssue("");
    onChange([...vars, { name: n, value, kind }]);
    setName("");
    setValue("");
  };

  return (
    <div style={{ padding: "var(--xv-space-12)", display: "flex", flexDirection: "column", gap: "var(--xv-space-8)", height: "100%", overflowY: "auto" }}>
      <div style={{ fontSize: "var(--xv-font-size-sm)", color: "var(--xv-text-mid)" }}>{t("view.variables")}</div>
      <div style={{ fontSize: "var(--xv-font-size-2xs)", color: "var(--xv-text-faint)", lineHeight: 1.6 }}>
        {t("vars.referHint")}<code>{t("vars.example")}</code>
      </div>
      <div style={{ display: "flex", gap: "var(--xv-space-4)" }}>
        <input
          className="xv-input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("vars.namePlaceholder")}
          style={{ flex: 1 }}
        />
        <input
          className="xv-input"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={t("vars.valuePlaceholder")}
          style={{ flex: 1 }}
        />
        <select
          className="xv-select"
          value={kind}
          onChange={(e) => setKind(e.target.value as "number" | "string")}
          
        >
          <option value="number">{t("vars.kindNumber")}</option>
          <option value="string">{t("vars.kindString")}</option>
        </select>
        <Button size="sm" onClick={add}>{t("vars.add")}</Button>
      </div>
      {issue && <span role="alert">{t(issue)}</span>}
      {vars.length === 0 && <div style={{ fontSize: "var(--xv-font-size-xs)", color: "var(--xv-text-faint)" }}>{t("vars.empty")}</div>}
      {vars.map((v) => (
        <div
          key={v.name}
          style={{ display: "flex", gap: "var(--xv-space-6)", alignItems: "center", border: "1px solid var(--xv-border)", padding: "var(--xv-space-4) var(--xv-space-8)", borderRadius: "var(--xv-radius-sm)" }}
        >
          <span style={{ fontSize: "var(--xv-font-size-sm)", color: "var(--xv-accent-strong)", fontFamily: "var(--xv-font-mono)" }}>${v.name}</span>
          <input
            className="xv-input"
            type={v.kind==="number"?"number":"text"} aria-label={v.name}
            value={v.value}
            onChange={(e) => onChange(vars.map((x) => (x.name === v.name ? { ...x, value: e.target.value } : x)))}
            style={{ flex: 1, color: "var(--xv-text-mid)" }}
          />
          {v.kind==="number"&&<details><summary>{t("lab.slider")}</summary>
            <div className="xv-lab-bar">
              {(v.range??[0,100,1]).map((n,i)=><label key={i}>{bounds[i]}<input className="xv-input" type="number" aria-label={bounds[i]} value={n} onChange={e=>{
                const range:[number,number,number]=[...(v.range??[0,100,1])];range[i]=+e.target.value;
                onChange(vars.map(x=>x.name===v.name?{...x,range}:x));
              }}/></label>)}
              <input type="range" aria-label={v.name} min={v.range?.[0]??0} max={v.range?.[1]??100} step={v.range?.[2]||1} value={Number(v.value)||0} onChange={e=>onChange(vars.map(x=>x.name===v.name?{...x,value:e.target.value}:x))}/>
            </div>
          </details>}
          <span style={{ fontSize: "var(--xv-font-size-2xs)", color: "var(--xv-text-faint)" }}>{t(v.kind === "number" ? "vars.kindNumber" : "vars.kindString")}</span>
          <Button size="sm" onClick={() => onChange(vars.filter((x) => x.name !== v.name))}>{t("panel.delete")}</Button>
        </div>
      ))}
    </div>
  );
}
