import {useId,useState} from "react";
import {getLang,localWords,t} from "../i18n";
import {Button} from "../ui/Button";
import {saveGroups, type Groups} from "./groups";
import words from "./groupWords.json";

type Props={
  projects:string[]; project:string; stars:boolean; running:boolean;
  groups:Groups; visible:string[]; selected:Set<string>;
  choose:(keys:Set<string>)=>void; filter:(project:string,stars:boolean)=>void;
  remove:(keys:Set<string>)=>boolean; status:(message:string)=>void;
};

export function LocalGroups({projects,project,stars,running,groups,visible,selected,choose,filter,remove,status}:Props) {
  const [name,rename]=useState("");
  const id=useId();
  const w=localWords(words[getLang()]);
  const selectedKeys=visible.filter(url=>selected.has(url));
  const n=selectedKeys.length;
  const starred=n>0 && selectedKeys.every(url=>groups.get(url)?.favorite);
  const disabled=running || !n;
  function change(delta:Parameters<typeof saveGroups>[1],forget=false) {
    if (disabled) return;
    if (forget && (!confirm(w.remove+" ("+n+")") || !remove(new Set(selectedKeys)))) return;
    try {
      saveGroups(selectedKeys,delta);
      choose(new Set());
      if (delta.project!==undefined) rename("");
      status(t("lab.saved"));
    } catch {
      status(w.fail);
    }
  }
  return <>
    <div className="xv-lab-bar" data-library-filter="">
      <select className="xv-select" aria-label={w.all} value={project} disabled={running}
        onChange={e=>filter(e.target.value,stars)}>
        <option value="">{w.all}</option>
        <option value="none">{w.none}</option>
        {projects.map(p=><option key={p} value={"project:"+p}>{p}</option>)}
      </select>
      <Button size="sm" active={stars} aria-pressed={stars} disabled={running}
        onClick={()=>filter(project,!stars)}>{w.favorites}</Button>
    </div>
    <details data-library-batch="">
      <summary>{w.manage} · {n}/{visible.length}</summary>
      <p>{w.hint}</p>
      <div className="xv-lab-bar">
        <label><input type="checkbox" disabled={running || !visible.length} checked={!!n && n===visible.length}
          onChange={e=>choose(new Set(e.target.checked?visible:[]))}/>{t("settings.selectAll")}</label>
        <input className="xv-input" value={name} maxLength={96} list={id} disabled={running}
          aria-label={w.name} placeholder={w.name} onChange={e=>rename(e.target.value)}/>
        <datalist id={id}>{projects.map(p=><option key={p} value={p}/>)}</datalist>
        <Button size="sm" variant="primary" disabled={disabled || !name.trim()} onClick={()=>change({project:name})}>{w.assign}</Button>
        <Button size="sm" disabled={disabled} onClick={()=>change({project:""})}>{w.detach}</Button>
        <Button size="sm" disabled={disabled} onClick={()=>change({favorite:!starred})}>{starred?w.unstar:w.star}</Button>
        <Button size="sm" disabled={disabled} onClick={()=>change({project:"",favorite:false},true)}>{t("lab.unindex")}</Button>
      </div>
    </details>
  </>;
}
