import {useMemo,useState} from "react";
import {Button} from "../ui/Button";
import {TopicSelect} from "../ui/TopicSelect";
import {label as l} from "./labels";
import {useDevices} from "./context";
import {windowEvents} from "./events";
import {useSeries,noSettings} from "./read";
import {channelsFor,scope,memberGroup} from "./signals";
import {num,obj,str} from "../robot/robotData";
import {t} from "../i18n";
import {PANEL_LABEL} from "../panels/registry";
import type {ChannelLike,PanelInstance} from "../panels/registry";
import type {DataSource} from "../datasource";

type Props={ds:DataSource;channels:ChannelLike[];windows:Record<string,PanelInstance>;time:number;
  t0:number;jump:(at:number)=>void};
export default function EventStrip({ds,channels,windows,time,t0,jump}:Props){
  const {choose,active}=useDevices();
  const [anchor,update]=useState<{key:string;time:number}>();
  const [selected,select]=useState("");
  const sources=useMemo(()=>{
    const used=new Map<string,{win:PanelInstance;group:string;pool:ChannelLike[]}>();
    for(const win of Object.values(windows)){
      if(!/^pro(R[1-6]|A3|M3)$/.test(win.type)||win.settings?.reviewSource)continue;
      const pool=channelsFor(win,channels);
      if(!pool.length)continue;
      const group=scope(pool[0]);
      const key=memberGroup(group,win.settings?.deviceMember)+" · "+win.type.slice(3);
      if(!used.has(key))used.set(key,{win,group,pool});
    }
    return used;
  },[windows,channels]);
  const key=sources.has(selected)?selected:[...sources].find(([,v])=>v.group===active.focus)?.[0]??[...sources.keys()][0];
  const source=sources.get(key);
  const config=source?.win.settings??noSettings;
  const ready=source&&anchor?.key===key;
  const {history,complete}=useSeries(ready?ds:undefined,source?.pool??[],source?.win.bindId??null,config,t0,anchor?.time??0,!!ready);
  const events=useMemo(()=>complete?windowEvents(history,num(config.aisExpiry)):[],[history,config,complete]);
  if(!source)return null;
  return <section className="xv-demo-moments pr-events" title={l("bounded")}>
    <TopicSelect className="xv-select" aria-label={l("device")} value={key} onChange={e=>select(e.target.value)}>
      {[...sources].map(([k,{group,win}])=><option key={k} value={k} data-alias={k}>{group} · {t(PANEL_LABEL[win.type])} {str(obj(win.settings?.deviceMember).id)}</option>)}
    </TopicSelect>
    <Button size="sm" data-pro-events="" onClick={()=>update({key,time})}>{l("history")}</Button>
    {ready&&complete&&!events.length&&<small role="status">{l("none")}</small>}
    {ready&&events.map((event,i)=><Button key={i} size="sm" variant="ghost" data-pro-event={event.kind}
      aria-pressed={Math.abs(t0+event.t*1e9-time)<5e6}
      onClick={()=>{
        if(event.kind!=="mode")choose(memberGroup(source.group,config.deviceMember),event.part);
        jump(t0+Math.round(event.t*1e9));
      }}>
      <time>{event.t.toFixed(3)} s</time>{l(event.kind)} · {event.part}
    </Button>)}
  </section>;
}
