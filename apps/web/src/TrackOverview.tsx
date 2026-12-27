import { memo, useMemo, useState } from "react";
import { getLang, localWords, t } from "./i18n";
import { Button } from "./ui/Button";
import { topicSearch } from "./ui/topicSearch";
import { trackAnalysis, type IndexReader, type TopicInfo, type TrackStats } from "./trackAnalysis";
import words from "./trackWords.json";
import "./trackOverview.css";

const page = 80;
const dash = "—";
function bytes(n?: number) {
  if (n === undefined) return dash;
  const units = ["B","KiB","MiB","GiB","TiB","PiB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return (i ? n.toFixed(2) : n) + " " + units[i];
}

function duration(ns?: bigint) {
  if (ns === undefined) return dash;
  if (ns > 0n && ns < 1_000_000n) return ns + " ns";
  return (Number(ns)/1e9).toFixed(3) + " s";
}

function ratio(n?: number) {
  return n === undefined ? dash : (n < 0.01 ? "<0.01" : n.toFixed(2)) + "×";
}

function TopicList({topics}: {topics: TopicInfo[]}) {
  const [limit, setLimit] = useState(page);
  return <>
    <dl>{topics.slice(0,limit).map(ch =>
      <div key={ch.id}><dt>{ch.topic}</dt><dd>{ch.schemaName || ch.encoding}</dd></div>)}</dl>
    {limit < topics.length && <Button size="sm" onClick={()=>setLimit(limit+page)}>{t("desk.showMore")}</Button>}
  </>;
}

function TrackRow({row,total,name,query}: {
  row: TrackStats; total?: number; name: string; query: string;
}) {
  const labels = localWords(words[getLang()]);
  const [expanded, setExpanded] = useState(false);
  const share = total && row.blockBytes != null ? row.blockBytes / total : undefined;
  const search = topicSearch(query);
  const topics = search.query ? row.topics.filter(ch=>search.matches(ch.topic)) : row.topics;
  const main = topics[0]?.topic || name;
  return <details className="xv-track-row" onToggle={e=>setExpanded(e.currentTarget.open)}>
    <summary>
      <b>{main}{row.topics.length > 1 && " +" + (row.topics.length-1)}</b>
      <span className="xv-track-meta">
        <span>#{row.id} · {row.codec || name} · {t("stats.channels")} {row.topics.length}</span>
        <strong>{bytes(row.blockBytes)} {share != null && " · " + (share*100).toFixed(1) + "%"}</strong>
      </span>
      {share != null && <progress aria-hidden="true" value={share} max={1}/>}
      <span className="xv-track-meta">
        <span>{t("stats.messages")} {row.messages ?? dash}</span>
        <span>{duration(row.durationNs)}</span>
        <span title={labels.avg}>{row.hz === undefined ? dash : row.hz < 0.01 ? "<0.01" : row.hz.toFixed(2)} Hz</span>
        <span>{labels.ratio} {ratio(row.ratio)}</span>
      </span>
      {row.issues.map(issue=><span key={issue} className="xv-track-notice">
        {issue === "noBlocks" ? t("scene.emptyTrack") : labels[issue]}
      </span>)}
    </summary>
    {expanded && <><dl>
      <div><dt>{t("ds.trackTypes")}</dt><dd>{name}</dd></div>
      <div><dt>{labels.blocks}</dt><dd>{row.blocks}</dd></div>
      <div><dt>{labels.capacity}</dt><dd>{row.blockBytes === undefined ? dash : row.blockBytes+" B"}</dd></div>
      <div><dt>{labels.sizes}</dt><dd>{bytes(row.rawBytes)} / {bytes(row.storedBytes)}</dd></div>
    </dl><TopicList topics={topics}/></>}
  </details>;
}

export default memo(function TrackOverview({source, channels, converted, kindName}: {
  source: IndexReader; channels: TopicInfo[]; converted: boolean;
  kindName: (kind:string)=>string; locale: string;
}) {
  const labels = localWords(words[getLang()]);
  const [filter, setFilter] = useState("");
  const [issuesOnly, setIssuesOnly] = useState(false);
  const [limit, setLimit] = useState(page);
  const result = useMemo(()=>trackAnalysis(source,channels), [source,channels]);
  if (!result) return <p role="status">{labels.invalid}</p>;
  const {tracks, unassigned, bytes: total, ratio: compression} = result;
  const search = topicSearch(filter);
  const visible = tracks.filter(row =>
    (!issuesOnly || row.issues.length) && (!search.query || row.topics.some(ch=>search.matches(ch.topic))));
  const missing = unassigned.filter(ch=>search.matches(ch.topic));
  return <section className="xv-track-overview" aria-label={labels.title}>
    <h3>{labels.title}</h3>
    {converted && <p className="xv-track-notice">{labels.window}</p>}
    <dl>
      <div><dt title={labels.scope}>{labels.capacity}</dt><dd>{bytes(total)}</dd></div>
      <div><dt title={labels.scope}>{labels.ratio}</dt><dd>{ratio(compression)}</dd></div>
    </dl>
    <div className="xv-track-options">
      <input type="search" className="xv-input" placeholder={t("graph.search")} aria-label={t("topics.searchAria")}
        value={filter} onChange={e=>{setFilter(e.target.value);setLimit(page);}}/>
      <Button size="sm" active={issuesOnly} aria-pressed={issuesOnly}
        onClick={()=>{setIssuesOnly(!issuesOnly);setLimit(page);}}>{labels.issues}</Button>
    </div>
    {visible.slice(0,limit).map(row=>
      <TrackRow key={row.id} row={row} total={total} name={kindName(row.kind)} query={filter}/>)}
    {visible.length > limit && <Button size="sm" onClick={()=>setLimit(limit+page)}>
      {t("desk.showMore")} · {limit}/{visible.length}
    </Button>}
    {!!missing.length && <details className="xv-track-row">
      <summary>{t("scene.noTrack")} · {missing.length}</summary>
      <TopicList topics={missing}/>
    </details>}
    {!visible.length && !missing.length && <p role="status">{t("lab.empty")}</p>}
    <p>{labels.scope} {labels.clock}</p>
  </section>;
});
