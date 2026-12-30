import {useState} from "react";
import {getLocale,t} from "../i18n";
import {word} from "./catalog";
import {words} from "../showcase/guide";
import {Button} from "../ui/Button";
import {Icon,type IconName} from "../ui/Icon";
import type {LaunchProps,LaunchTarget} from "./types";
import copy from "./practice.json";
import "./practice.css";

const tools="cargo build -p xv-cli";
const convert=tools+"\npython3 scripts/practice.py convert";
const labs = {
  live:["activity","FFmpeg · Python websockets ≥ 13","python3 scripts/practice.py live"],
  record:["record-device","Linux · FFmpeg · Rust","cargo build -p xvp-agent\npython3 scripts/practice.py record --width 320"],
  convert:["sync","Python mcap · Rust",convert],
  share:["eraser","Python mcap · Rust",convert],
  layout:["layers","fusion",""],
  windows:["detach","drive",""],
  cloud:["history","Linux · prlimit · Python mcap · Rust · pnpm",tools+"\npnpm --dir apps/web build\npython3 scripts/practice.py cloud --role editor"],
  plugins:["box","aeb",""],
} as const satisfies Record<string,[IconName,string,string]>;
type Key=keyof typeof labs;
const keys=Object.keys(labs) as Key[];
const progressKey="traxis:practice:v1";
function read():Key[] {
  try {
    const progress=JSON.parse(localStorage.getItem(progressKey)??"[]");
    if(Array.isArray(progress)) return keys.filter(id=>progress.includes(id));
  } catch { /* storage may be disabled */ }
  return [];
}

export default function Practice({samples,onOpen,query,canDirectory}:Pick<LaunchProps,"samples"|"onOpen"|"canDirectory">&{query:string}) {
  const [checked,setChecked]=useState(read);
  const [selected,select]=useState<Key>("live");
  const [notice,show]=useState("");
  const title=(s:string)=>words(s,getLocale());
  const needle=query.toLowerCase().replace(/\s+/g,"");
  const choices=keys.filter(id=>[id,...copy[id],...labs[id]].join("").toLowerCase().replace(/\s+/g,"").includes(needle));
  const active=choices.includes(selected)?selected:choices[0];
  const save=(next:Key[])=>{
    setChecked(next);
    try {localStorage.setItem(progressKey,JSON.stringify(next));} catch { /* optional progress */ }
  };
  if(!active)return <p className="xv-launch-empty" role="status">{word("empty")}</p>;
  const [icon,context,command]=labs[active], [name,task,result]=copy[active].map(title);
  const example=samples.find(sample=>sample.id===context);
  const target:LaunchTarget|undefined=example?{kind:"sample",url:example.url}
    :active==="live"?{kind:"demo-live"}:active==="record"&&canDirectory?{kind:"directory"}
    :active==="convert"||active==="share"?{kind:"file"}:undefined;
  return <div className="xv-practice" data-practice="">
    <nav aria-label={title(copy.title)}>
      {choices.map(id=><Button key={id} variant="ghost" data-practice-id={id} aria-pressed={active===id}
        icon={checked.includes(id)?"check":labs[id][0]} onClick={()=>{select(id);show("");}}>
        {title(copy[id][0])}
      </Button>)}
      <div><small>{checked.length} / {keys.length}</small>
        <Button variant="ghost" size="sm" disabled={!checked.length} onClick={()=>save([])}>{title(copy.reset)}</Button></div>
    </nav>
    <section key={active}>
      <h2><Icon name={icon} size={18}/>{name}</h2>
      {command && <>
        <p>{title(copy.local)}</p><small>{context}</small>
        <div className="xv-practice-code">
          <code>{command}</code>
          <Button size="sm" variant="ghost" icon="copy" title={title(copy.copy)} onClick={async()=>{
            try {await navigator.clipboard.writeText(command);show(title(copy.copied));}
            catch {show(title(copy.pick));}
          }}/>
        </div>
        {notice&&<small role="status">{notice}</small>}
      </>}
      <p>{task}</p>
      {active==="live"&&<code>ws://127.0.0.1:9099 · /speed · /camera/image/compressed</code>}
      <div className="xv-practice-result"><b>{title(copy.check)}</b><p>{result}</p></div>
      <div className="xv-practice-end">
        {target&&<Button variant="primary" icon={example?"play":"folder-open"} data-practice-open="" onClick={()=>onOpen(target)}>
          {example?example.name:active==="live"?t("view.live"):active==="record"?t("start.directory"):t("local.open")}
        </Button>}
        <label><input type="checkbox" checked={checked.includes(active)}
          onChange={e=>save(e.target.checked?[...checked,active]:checked.filter(id=>id!==active))}/>{title(copy.complete)}</label>
      </div>
    </section>
  </div>;
}
