import { useState, useSyncExternalStore } from "react";
import type { DataSource } from "../../datasource";
import { getLocale, subscribeLang } from "../../i18n";
import { download } from "../../review";
import { Button } from "../../ui/Button";
import { words } from "../guide";
import type { LabId } from "./index";
import { labFileNames, labFiles } from "./files";
import copy from "./actions.json";
import "./actions.css";

export default function LabActions({id,ds}:{id:LabId;ds:DataSource}) {
  const locale=useSyncExternalStore(subscribeLang,getLocale);
  const [selected,choose]=useState("");
  const files=labFileNames[id], name=files.find(f=>f===selected)??files[0];
  const label=words(copy.files,locale);
  const hint=words(copy[id],locale);
  // Changing the MCAP page replaces ds. Generate downloads only on explicit
  // request, never on a window handoff or a component render.
  function save() {
    const file=labFiles(id,ds).find(f=>f.name===name);
    if(file)download(file.name,file);
  }
  return <span className="xv-lab-files" data-lab-files={id}>
    {files.length>1 && <select className="xv-select" aria-label={label} title={hint}
      value={name} onChange={e=>choose(e.currentTarget.value)}>
      {files.map(f=><option key={f}>{f}</option>)}
    </select>}
    <Button size="sm" data-lab-save={name} aria-label={label+" · "+name}
      title={hint} icon="download" onClick={save}>
      {files.length===1 && name}
    </Button>
  </span>;
}
