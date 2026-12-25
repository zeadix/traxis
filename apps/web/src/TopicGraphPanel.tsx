import { topicSearch } from "./ui/topicSearch";
import { usePanelText } from "./panels/controls";
import { memo, useMemo, useState, useSyncExternalStore } from "react";
import { t } from "./i18n";
import { panelTitle, plotSeriesOf, sceneChannelsOf, type ChannelLike, type PanelInstance } from "./panels/registry";
import type { TopicGraph } from "./ros/topicGraph";
import { Button } from "./ui/Button";

interface Props {
  graph: TopicGraph;
  channels: ChannelLike[];
  windows: Record<string,PanelInstance>;
  open: (channel:ChannelLike) => void;
  lang: string;
}

function EndpointList({items}: {items:string[]}) {
  if (items.length <= 1) return <span title={items[0]}>{items[0] || "—"}</span>;
  return <details>
    <summary>{items[0]} +{items.length - 1}</summary>
    <ul>{items.slice(1).map((item,i) => <li key={i}>{item}</li>)}</ul>
  </details>;
}

export const TopicGraphPanel = memo(function TopicGraphPanel({graph,channels,windows,open,lang}:Props) {
  const endpoints = useSyncExternalStore(graph.subscribe,graph.snapshot);
  const [filter,setFilter] = usePanelText("filter");
  const [limit,setLimit] = useState(80);
  const live = endpoints.size > 0;
  const rows = useMemo(() => {
    const bound = new Map<number,string[]>();
    const tracks = new Map<number,string[]>();
    for (const panel of Object.values(windows)) {
      if (panel.type === "topicGraph") continue;
      const names = panel.type === "video" ? tracks : bound;
      if(panel.type==="wall")for(const c of channels.filter(c=>c.kind==="video"||c.recommendedPanel==="image"))bound.set(c.id,[...(bound.get(c.id)??[]),t("panel.wall")]);
      const ids = new Set([panel.bindId,...["channel","a","b"].flatMap(k=>typeof panel.settings?.[k]==="number"?[panel.settings[k]]:[]), ...(panel.type === "scene3d" ? sceneChannelsOf(panel,panel.bindId) : []),
        ...(plotSeriesOf(panel) ?? []).map(s=>s.channelId)]);
      const title = panelTitle(panel,channels);
      for (const id of ids) if (id != null) names.set(id,[...(names.get(id) ?? []),title]);
    }
    const topics = new Set(channels.map(c=>c.topic));
    const all: ChannelLike[] = [...channels];
    for (const topic of endpoints.keys()) if (!topics.has(topic)) all.push({id:-1,topic,encoding:""});
    const query = topicSearch(filter);
    return all.map(ch=>{
      const nodes = endpoints.get(ch.topic);
      const source = live ? nodes?.services ?? nodes?.publishers : [ch.schemaName || ch.encoding];
      const target = live ? nodes?.subscribers : [...(bound.get(ch.id) ?? []),...(tracks.get(ch.trackId ?? -1) ?? [])];
      return {ch, left:source ?? [], right:target ?? []};
    }).filter(r=>query.matches(r.ch.topic) || [...r.left,...r.right].some(s=>s.toLowerCase().includes(query.query)));
  },[filter,endpoints,channels,windows,live,lang]);
  return <section className="xv-relations" data-graph-mode={live ? "bridge" : "layout"}>
    <header>
      <input type="search" className="xv-input" aria-label={t("graph.search")} placeholder={t("graph.search")}
        value={filter} onChange={e=>{setFilter(e.target.value); setLimit(80);}}/>
      <small>{rows.length}</small>
    </header>
    <div className="xv-relations__row"><b>{t(live?"graph.publishers":"graph.schema")}</b><b>{t("graph.topic")}</b><b>{t(live?"graph.subscribers":"graph.panels")}</b></div>
    {rows.slice(0,limit).map(({ch,left,right})=><div key={ch.id+"-"+ch.topic} className="xv-relations__row">
      <EndpointList items={left}/>
      <button disabled={ch.id<0} title={ch.id>=0?ch.topic+" · "+t("graph.open"):ch.topic} onClick={()=>open(ch)}><bdi>{ch.topic}</bdi></button>
      <EndpointList items={right}/>
    </div>)}
    {limit<rows.length && <Button onClick={()=>setLimit(v=>v+80)}>{t("graph.more")}</Button>}
  </section>;
});
