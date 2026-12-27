import { wallQuality } from "./panels/wallPlan";
import { topicSearch } from "./ui/topicSearch";
import { usePanelText } from "./panels/controls";
import { TeamCatalog } from "./TeamCatalog";
import { intervals, parseCondition } from "./analysis";
import { openVersion, type Version } from "./versions";
import { series } from "./review";
import { useMemo, useState, useRef, useEffect } from "react";
import { layoutToShareParam, type WorkspaceLayoutV2 } from "./panels/registry";
import { loadAnnotations, type Annotation } from "./annotations";
import { type ReviewProps, download, downloadCsv, htmlReport } from "./review";
import { Button } from "./ui/Button";
import { getLang, localWords, t } from "./i18n";
import { isDesktop } from "./tauri-bridge";
import { groupEvent, groupKey, inGroup, readGroups, saveGroups } from "./library/groups";
import { LocalGroups } from "./library/LocalGroups";
import words from "./library/groupWords.json";
import "./library/groups.css";
import { shareable, parseCatalog, catalogVersion, catalogEvents, type CatalogEvent, type Entry } from "./catalog";
const canShare = (url:string)=>shareable(url) && (!isDesktop() || /^https?:\/\//i.test(url));
const storage = "xv-review-library-v1";
function read(): Entry[] {
  try {
    const items = JSON.parse(localStorage.getItem(storage) ?? "[]");
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}
export function Library({
  ds,
  mark,
  annotations,
  url,
  channels,
  timeNs,
  t0,
  t1,
  layout,
  seek,
  open,
}: ReviewProps & { annotations: Annotation[]; url: string; layout: WorkspaceLayoutV2 }) {
  const [entries, list] = useState(read),
    [filter, search] = usePanelText("filter"),
    [tag, describe] = useState(() => entries.find((e) => e.url === url)?.tag ?? ""),
    [status, show] = useState("");
  const w=localWords(words[getLang()]);
  const [groups,reload]=useState(readGroups);
  const [project,group]=useState("");
  const [stars,favorite]=useState(false);
  const [selected,choose]=useState(new Set<string>());
  const indexed=useMemo(()=>new Set(entries.map(e=>e.url)),[entries]);
  const projects=useMemo(()=>[...new Set(entries.map(e=>groups.get(e.url)?.project).filter((v):v is string=>!!v))].sort(),
    [entries,groups]);
  useEffect(()=>{
    const refresh=(event:Event)=>{
      if (event instanceof StorageEvent && event.key!=null && event.key!==storage && event.key!==groupKey) return;
      reload(readGroups());
      list(read());
    };
    window.addEventListener(groupEvent,refresh);
    window.addEventListener("storage",refresh);
    return ()=>{window.removeEventListener(groupEvent,refresh);window.removeEventListener("storage",refresh);};
  },[]);
  useEffect(()=>{
    if (project.startsWith("project:") && !projects.includes(project.slice(8))) group("");
  },[project,projects]);
  const [sharing,previewShare]=useState<{href:string;time:number;loop?:number[];fields:string[];quality:string[]}>();
  useEffect(()=>previewShare(undefined),[url]);
  function snapshot(){
    const wins=Object.values(layout.inner.windows);
    const fields=new Set<string>();
    for(const w of wins){
      const series=w.settings?.series;
      if(Array.isArray(series))for(const s of series){
        const c=channels.find(c=>c.id===s?.channelId);
        if(c&&s?.path)fields.add(c.topic+"."+s.path);
      }
      const c=channels.find(c=>c.id===(w.settings?.a??w.bindId));
      if(c&&w.settings?.pa)fields.add(c.topic+"."+w.settings.pa);
    }
    const quality=wins.filter(w=>w.type==="wall").map(w=>t(wallQuality(w)==="original"?"ux.original":wallQuality(w)==="preview"?"ux.preferPreview":"wall.auto"));
    previewShare({href:link(current,timeNs),time:timeNs,loop:layout.timeline?.loop,fields:[...fields],quality});
  }
  const [team, setTeam] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const [preview, stage] = useState<Entry[]>();
  const current = useMemo(
    (): Entry => ({
      url,
      tag,
      start: t0,
      end: t1,
      topics: channels.map((c) => c.topic),
      events: entries.find((e) => e.url === url)?.events,
    }),
    [url, tag, t0, t1, channels, entries],
  );
  type Hit = { entry: Entry; event?: CatalogEvent };
  const [rule, ask] = useState(""),
    [hits, report] = useState<Hit[]>(),
    [running, busy] = useState(false);
  const [warnings, warn] = useState<string[]>([]);
  const seq = useRef(0);
  useEffect(
    () => () => {
      seq.current++;
    },
    [url],
  );
  const targets=useMemo(()=>[current,...entries.filter(e=>e.url!==url)]
    .filter(e=>inGroup(groups,e.url,project,stars)),[current,entries,url,groups,project,stars]);
  async function scan() {
    if (running) {
      seq.current++;
      busy(false);
      return;
    }
    const query = parseCondition(rule);
    if (!query?.name || !ds) {
      warn([t("lab.searchRule")]);
      return;
    }
    const token = ++seq.current;
    busy(true);
    warn([]);
    report([]);
    const result: Hit[] = [];
    for (const entry of targets) {
      let version: Version | undefined;
      if (token !== seq.current) return;
      try {
        if (entry.url !== url) {
          if (!canShare(entry.url)) throw Error(t("lab.localOnly"));
          version = await openVersion(entry.url, true, () => {});
        }
        const source = version?.pkg ?? ds;
        const choices = (version?.channels ?? channels)
          .filter((c) => c.kind !== "video")
          .flatMap((c) => (c.paths ?? []).map((path) => ({ ch: c, path })));
        const matches = choices.filter(({ ch, path }) => query.name === path || query.name === ch.topic + "." + path);
        if (matches.length !== 1) throw Error(t("lab.unresolved"));
        const { ch, path } = matches[0];
        const samples = await series(source, ch.id, entry.start, entry.end, path);
        if (token !== seq.current) return;
        for (const item of intervals(samples, query.op, query.value, query.ms)) {
          result.push({
            entry,
            event: {
              timeNs: item.from,
              t1Ns: item.to,
              note: ch.topic + " · " + rule + " · " + item.peak,
            },
          });
        }
        report([...result]);
      } catch (err) {
        if (token === seq.current) warn((prev) => [...prev, entry.url.split("/").pop() + " · " + String(err)]);
      } finally {
        version?.dispose();
      }
    }
    if (token === seq.current) busy(false);
  }
  const rows = useMemo(() => {
    if (hits) return hits.filter(hit=>inGroup(groups,hit.entry.url,project,stars));
    const query = filter.trim().toLowerCase().split(/\s+/);
    const search = topicSearch(filter);
    return targets.flatMap((entry) => {
      const events = catalogEvents(entry.events, entry.url === url ? annotations : loadAnnotations(entry.url));
      const topicMatch = entry.topics.some(search.matches);
      return (events.length ? events : [undefined])
        .map((event) => ({ entry, event }))
        .filter(({ event }) => {
          if (topicMatch) return true;
          const text = [entry.url, entry.tag, groups.get(entry.url)?.project, event?.note, ...entry.topics].join(" ").toLowerCase();
          return query.every((word) => text.includes(word));
        });
    });
  }, [targets, groups, url, annotations, filter, hits, project, stars]);
  const visible=useMemo(()=>[...new Set(rows.map(r=>r.entry.url).filter(url=>indexed.has(url)))],[rows,indexed]);
  function save(items: Entry[]) {
    try {
      localStorage.setItem(storage, JSON.stringify(items));
      list(items);
      window.dispatchEvent(new Event(groupEvent));
      show(t("lab.saved"));
      return true;
    } catch (err) {
      show(String(err));
      return false;
    }
  }
  function link(e: Entry, ns: number, end?: number) {
    const target = new URL(location.pathname, location.origin);
    target.searchParams.set("pkg", e.url);
    target.searchParams.set("t", String((ns - e.start) / 1e9));
    if (e.url === url)
      target.searchParams.set(
        "layout",
        layoutToShareParam(end ? { ...layout, timeline: { ...layout.timeline, loop: [ns, end] } } : layout),
      );
    return target.href;
  }
  function exportCatalog() {
    const recordings = [current, ...entries.filter((e) => e.url !== url)]
      .filter((e) => canShare(e.url))
      .map((entry) => ({
        ...entry,
        events: catalogEvents(entry.events, entry.url === url ? annotations : loadAnnotations(entry.url)).filter(
          (evt) => evt.timeNs >= entry.start && (evt.t1Ns ?? evt.timeNs) <= entry.end,
        ),
      }));
    const text = JSON.stringify({ format: catalogVersion, recordings }, null, 2);
    const blob = new Blob([text], { type: "application/json" });
    try {
      if (blob.size > 2 * 1024 * 1024 || !recordings.length) throw Error();
      parseCatalog(text);
      download("traxis-recordings.json", blob);
    } catch {
      show(t("lab.badCatalog"));
    }
  }
  async function inspectCatalog(selected: File) {
    stage(undefined);
    show("");
    try {
      if (selected.size > 2 * 1024 * 1024) throw Error();
      const imported = parseCatalog(await selected.text());
      if (!imported.length) throw Error();
      stage(imported);
    } catch {
      show(t("lab.badCatalog"));
    }
  }
  function mergeCatalog(incoming: Entry[]) {
    const next = new Map(entries.map((e) => [e.url, e]));
    for (const e of incoming) {
      const prior = next.get(e.url);
      next.set(e.url, prior ? { ...prior, events: catalogEvents(prior.events, e.events) } : e);
      if (e.url === url && !tag) describe(prior?.tag || e.tag);
    }
    save([...next.values()]);
    report(undefined);
    stage(undefined);
  }
  function remove(keys:Set<string>) {
    const ok=save(entries.filter(e=>!keys.has(e.url)));
    if (ok) {report(undefined);choose(new Set());}
    return ok;
  }
  const labels = [t("lab.source"), t("lab.tag"), "start_ns", "end_ns", t("lab.note")];
  const result = rows.map(({ entry: e, event: a }) => [
    e.url.split(/[?#]/)[0].replace(/(https?:\/\/)[^/]*@/, "$1"),
    e.tag,
    a?.timeNs ?? e.start,
    a?.t1Ns ?? (a ? null : e.end),
    a?.note,
  ]);
  const matches = channels.filter((c) => c.paths?.length && c.kind !== "video");
  const scene = channels.find((c) => c.recommendedPanel === "scene3d" || c.kind === "pointcloud");
  return (
    <section className="xv-lab">
      <div className="xv-lab-bar">
        <input className="xv-input" placeholder={t("lab.tag")} value={tag} onChange={(e) => describe(e.target.value)} />
        <Button
          size="sm"
          disabled={url.includes("?") || url.includes("#") || /^https?:\/\/[^/]*@/.test(url)}
          onClick={() => save([current, ...entries.filter((e) => e.url !== url)])}
        >
          {t("lab.index")}
        </Button>
        <Button
          size="sm"
          disabled={!canShare(url)}
          title={!canShare(url)?t("ux.shareBlocked"):undefined} onClick={()=>sharing?previewShare(undefined):snapshot()}
        >
          {t("lab.share")}
        </Button>
        {sharing && <div className="xv-catalog-preview">
          <strong>{t("ux.share")}</strong> · {url} · {((sharing.time-current.start)/1e9).toFixed(3)} s
          {sharing.loop&&<p>{t("ux.region")} · {sharing.loop.map(n=>((n-current.start)/1e9).toFixed(3)).join("–")} s</p>}
          {!!sharing.fields.length&&<p>{t("ux.fields")} · {sharing.fields.join(", ")}</p>}
          {!!sharing.quality.length&&<p>{t("panel.wall")} · {sharing.quality.join(", ")}</p>}
          <p>{t("ux.exclude")}</p>
          <input className="xv-input" readOnly value={sharing.href} aria-label={t("ux.share")} onFocus={e=>e.target.select()}/>
          <Button size="sm" icon="copy" onClick={async()=>{
            try{await navigator.clipboard.writeText(sharing.href);show(t("lab.copied"));previewShare(undefined);}
            catch(err){show(String(err));}
          }}>{t("ux.copy")}</Button>
        </div>}
        <Button size="sm" onClick={exportCatalog} title={t("lab.catalogHint")}>
          {t("lab.exportCatalog")}
        </Button>
        <input
          type="file"
          accept="application/json,.json"
          ref={file}
          hidden
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (f) void inspectCatalog(f);
          }}
        />
        <Button size="sm" disabled={running} onClick={() => file.current?.click()}>
          {t("lab.loadCatalog")}
        </Button>
        <Button size="sm" active={team} onClick={() => setTeam(!team)}>
          {t("lab.team")}
        </Button>
        <span role="status">{status}</span>
      </div>
      {team && (
        <TeamCatalog
          key={url}
          current={{
            ...current,
            events: catalogEvents(current.events, annotations).filter(
              (e) => e.timeNs >= t0 && (e.t1Ns ?? e.timeNs) <= t1,
            ),
          }}
          preview={stage}
        />
      )}
      {preview && (
        <div className="xv-lab-bar">
          <div className="xv-catalog-preview">
            <p>{t("lab.catalogPreview")}</p>
            {preview.map((e) => (
              <p key={e.url}>
                <bdi>{e.url}</bdi> · {e.tag} · {e.events?.length ?? 0}
              </p>
            ))}
          </div>
          <Button size="sm" disabled={running} onClick={() => mergeCatalog(preview)}>
            {t("lab.mergeCatalog")} · {preview.length}
          </Button>
          <Button size="sm" onClick={() => stage(undefined)}>
            {t("lab.cancelImport")}
          </Button>
        </div>
      )}
      <div className="xv-lab-bar">
        <input
          type="search"
          placeholder={t("lab.librarySearch")}
          className="xv-input"
          value={filter}
          disabled={running}
          onChange={(e) => {
            report(undefined);
            search(e.target.value);
            choose(new Set());
          }}
        />
        <span>{rows.length}</span>
        <Button size="sm" onClick={() => downloadCsv("events", [labels, ...result])}>
          CSV
        </Button>
        <Button size="sm" onClick={() => htmlReport(t("panel.library"), labels, result)}>
          HTML
        </Button>
      </div>
      <LocalGroups projects={projects} project={project} stars={stars} running={running} visible={visible}
        groups={groups} selected={selected} choose={choose} status={show} remove={remove}
        filter={(value,only)=>{group(value);favorite(only);choose(new Set());report(undefined);warn([]);}}/>
      <form
        className="xv-lab-bar"
        onSubmit={(e) => {
          e.preventDefault();
          void scan();
        }}
      >
        <input
          aria-label={t("lab.findAll")}
          placeholder={t("lab.searchRule")}
          title={t("lab.searchRule")}
          className="xv-input"
          disabled={running}
          value={rule}
          onChange={(e) => {
            ask(e.target.value);
            report(undefined);
          }}
        />
        <Button size="sm" type="submit">
          {running ? t("lab.stop") : t("lab.findAll")}
        </Button>
        {hits && !running && (
          <Button
            size="sm"
            onClick={() => {
              report(undefined);
              warn([]);
            }}
          >
            {t("lab.clearResults")}
          </Button>
        )}
      </form>
      <div className="xv-lab-scroll">
        {warnings.map((text, i) => (
          <p key={i}>{text}</p>
        ))}
        <p>
          {t("lab.libraryHint")} {rows.length > 500 && t("lab.timelineTip")}
        </p>
        <table>
          <thead>
            <tr>
              {labels.map((v) => (
                <th key={v}>{v}</th>
              ))}
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 500).map(({ entry: e, event: a }, i) => (
              <tr key={i}>
                <td title={e.url}>
                  <label className="xv-record-name">
                    {indexed.has(e.url)&&<input type="checkbox" checked={selected.has(e.url)} disabled={running}
                      onChange={ev=>{
                        const next=new Set(selected);
                        if (ev.target.checked) next.add(e.url);
                        else next.delete(e.url);
                        choose(next);
                      }}/>}
                    {e.url.split("/").pop()}
                  </label>
                  <small className="xv-record-meta">
                    {[groups.get(e.url)?.project,groups.get(e.url)?.favorite?w.star:""].filter(Boolean).join(" · ")}
                  </small>
                </td>
                <td>{e.tag}</td>
                <td>
                  <Button
                    size="sm"
                    disabled={e.url !== url && !canShare(e.url)}
                    onClick={() =>
                      e.url === url
                        ? seek?.(a?.timeNs ?? e.start)
                        : window.open(link(e, a?.timeNs ?? e.start, a?.t1Ns), "_blank", "noopener")
                    }
                  >
                    {((a?.timeNs ?? e.start) - e.start) / 1e9} s
                  </Button>
                </td>
                <td>{a && !a.t1Ns ? "—" : ((a?.t1Ns ?? e.end) - e.start) / 1e9 + " s"}</td>
                <td>
                  {a?.note}{" "}
                  {a &&
                    e.url === url &&
                    (hits ||
                      !annotations.some(
                        (evt) => evt.note === a.note && evt.timeNs === a.timeNs && evt.t1Ns === a.t1Ns,
                      )) && (
                      <Button size="sm" onClick={() => mark(a.timeNs, a.note, a.t1Ns)}>
                        {t("lab.mark")}
                      </Button>
                    )}
                </td>
                <td>
                  {canShare(e.url) && (
                    <Button
                      size="sm"
                      onClick={() => window.open(link(e, a?.timeNs ?? e.start, a?.t1Ns), "_blank", "noopener")}
                    >
                      {t("lab.newWindow")}
                    </Button>
                  )}
                  {entries.some((v) => v.url === e.url) && (
                    <Button size="sm" disabled={running} onClick={()=>{
                      if (!remove(new Set([e.url]))) return;
                      try {saveGroups([e.url],{project:"",favorite:false});}
                      catch {show(w.fail);}
                    }}>
                      {t("lab.unindex")}
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="xv-lab-bar">
        {t("lab.recommend")}
        {scene && (
          <Button size="sm" onClick={() => open("scene3d", scene.id, "")}>
            3D · {scene.topic}
          </Button>
        )}
        {matches.slice(0, 4).map((c) => (
          <Button size="sm" key={c.id} onClick={() => open("signals", c.id, c.paths![0])}>
            {c.topic} · {c.paths![0]}
          </Button>
        ))}
      </div>
    </section>
  );
}
