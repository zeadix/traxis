import { lazy, Suspense, useState } from "react";
import { type Entry, shareable } from "./catalog";
import { readTeam, publishTeam, historical, replaceTeam, revisions, type Revision, type TeamSnapshot } from "./teamIndex";
import { Button } from "./ui/Button";
import {isDesktop} from "./tauri-bridge";
import { t } from "./i18n";

const Cloud = lazy(async () => ({ default: (await import("./CloudRecordingLibrary")).CloudRecordingLibrary }));

export function TeamCatalog({ current, preview }: { current: Entry; preview: (entries?: Entry[]) => void }) {
  const [cloud, setCloud] = useState(false);
  const [path, setPath] = useState("/team/recordings.json");
  const [snapshot, stage] = useState<TeamSnapshot>();
  const [status, show] = useState("");
  const [busy, lock] = useState(false);
  const [history,setHistory]=useState<Revision[]>();
  const [prior,select]=useState<{id:number;entries:Entry[]}>();
  const share=shareable(current.url)&&!(isDesktop()&&current.url.startsWith("/"));
  function clear(){select(undefined);setHistory(undefined);preview();}
  async function read() {
    clear();
    lock(true);
    stage(undefined);
    preview();
    show("");
    try {
      const result = await readTeam(path,snapshot);
      stage(result);
      preview(result.entries.length ? result.entries : undefined);
      if (!result.etag) show(t("lab.teamReadonly"));
    } catch {
      show(t("lab.teamError"));
    } finally {
      lock(false);
    }
  }
  async function inspect(id?:number) {
    if(!snapshot)return;
    lock(true);show("");select(undefined);preview();
    try{
      if(id){
        const entries=await historical(snapshot,id);
        select({id,entries});
        preview(entries.length?entries:undefined);
      }else{
        const versions=await revisions(snapshot);
        setHistory(versions);
        if(!versions.length)show(t("team.none"));
      }
    }catch{show(t("lab.teamError"));}finally{lock(false);}
  }
  async function publish(replace?:Entry[]) {
    if (!snapshot) return;
    lock(true);
    try {
      const ok = replace ? await replaceTeam(snapshot,replace) : await publishTeam(snapshot, current);
      show(t(ok ? "lab.teamSaved" : "lab.teamConflict"));
    } catch {
      show(t("lab.teamError"));
    } finally {
      stage(undefined);
      clear();
      lock(false);
    }
  }
  return (
    <><div className="xv-lab-bar" data-team-catalog="">
      <input
        className="xv-input"
        aria-label={t("lab.teamPath")}
        disabled={busy}
        value={path}
        onChange={(e) => {
          stage(undefined);
          clear();
          show("");
          setPath(e.target.value);
        }}
      />
      <Button size="sm" disabled={busy} onClick={read}>
        {t("lab.teamRead")}
      </Button>
      {snapshot?.etag && share && !prior && (
        <>
          <span>
            <bdi>{current.url}</bdi> · {current.tag} · {current.events?.length ?? 0}
          </span>
          <Button size="sm" disabled={busy} title={t("lab.teamHint")} onClick={()=>publish()}>
            {t("lab.teamPublish")}
          </Button>
        </>
      )}
      {snapshot?.role==="admin"&&snapshot.etag&&<>
        {share&&!prior&&snapshot.entries.some(e=>e.url===current.url)&&
          <Button size="sm" disabled={busy} onClick={()=>{
            if(window.confirm(t("team.revokeConfirm")))void publish(snapshot.entries.filter(e=>e.url!==current.url));
          }}>{t("team.revoke")}</Button>}
        <Button size="sm" disabled={busy} onClick={()=>inspect()}>{t("team.history")}</Button>
        {!!history?.length&&<select className="xv-select" aria-label={t("team.history")} disabled={busy}
          value={prior?.id??""} onChange={e=>e.target.value?inspect(Number(e.target.value)):clear()}>
          <option value="">{t("team.history")}</option>
          {history.map(r=><option key={r.id} value={r.id}>#{r.id} · {r.saved} UTC</option>)}
        </select>}
        {prior&&<Button size="sm" disabled={busy} onClick={()=>{
          if(window.confirm(t("team.restoreConfirm",{revision:prior.id,count:prior.entries.length})))void publish(prior.entries);
        }}>{t("team.restore")} · {prior.entries.length}</Button>}
      </>}
      <Button size="sm" aria-expanded={cloud} onClick={() => setCloud(!cloud)}>{t("cloud.title")}</Button>
      <span role="status">{status}</span>
    </div>
    {cloud && <Suspense fallback={<span>{t("app.loading")}</span>}><Cloud /></Suspense>}
    </>
  );
}
