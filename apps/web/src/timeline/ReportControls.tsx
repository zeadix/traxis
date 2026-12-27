import { memo, useContext, useMemo, useState, useSyncExternalStore } from "react";
import { EventContext } from "../EventTrack";
import { localWords, getLang, getLocale, subscribeLang, t } from "../i18n";
import type { ReportOptions } from "../report";
import { Button } from "../ui/Button";
import words from "./reportWords.json";
import events from "./eventWords.json";
import "./reportControls.css";

// Re-encode user-selected images so metadata and local paths never become
// part of a shared report. Do not load remote resources or active formats.
async function imageData(file:File) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size>8*1024*1024) throw Error();
  const bitmap=await createImageBitmap(file);
  try {
    const factor=Math.min(1,1920/bitmap.width,1080/bitmap.height);
    const canvas=document.createElement("canvas");
    canvas.width=Math.max(1,Math.round(bitmap.width*factor));
    canvas.height=Math.max(1,Math.round(bitmap.height*factor));
    const ctx=canvas.getContext("2d");
    if (!ctx) throw Error();
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    const url=canvas.toDataURL("image/jpeg",.94);
    if (!url.startsWith("data:image/jpeg;base64,")) throw Error();
    return url;
  } finally {
    bitmap.close();
  }
}

interface Props { generate:(options:ReportOptions)=>void }
const empty = ()=>undefined;
const noStore = ()=>empty;
export default memo(function ReportControls({generate}:Props) {
  useSyncExternalStore(subscribeLang,getLocale);
  const w=localWords(words[getLang()]);
  const store=useContext(EventContext);
  const audit=useSyncExternalStore(store?.subscribe??noStore,store?.getScan??empty);
  const [kind,choose]=useState({signals:true,health:true,log:false,annotations:true});
  const [phrase,search]=useState("");
  const [conclusion,note]=useState("");
  const [images,storeImages]=useState<string[]>([]);
  const [error,showError]=useState(false);
  const [loading,wait]=useState(false);
  const [includeSource,share]=useState(true);
  const [includeLayout,layout]=useState(true);
  const rows=useMemo(()=>{
    const terms=phrase.trim().toLowerCase().split(/\s+/);
    return audit?.events.filter(e=>kind[e.kind] && terms.every(term=>e.label.toLowerCase().includes(term)))??[];
  },[audit,kind,phrase]);
  async function attach(files:File[]) {
    showError(false);
    wait(true);
    try {
      if (images.length + files.length>6) throw Error();
      const next=images.slice();
      for (const f of files) next.push(await imageData(f));
      storeImages(next);
    } catch {
      showError(true);
    } finally {
      wait(false);
    }
  }
  function exportReport() {
    generate({
      events:rows, images, conclusion, includeSource, includeLayout, includeAnnotations:kind.annotations,
      scan:audit && {total:audit.total, inspected:audit.inspected, partial:!!audit.incomplete.length || audit.total>audit.events.length}
    });
  }
  return <div className="xv-report-controls">
    <details>
      <summary>{w.options} · {rows.length}</summary>
      <p>{w.hint}</p>
      <div>
        {(["annotations","health","signals","log"] as const).map(k=><label key={k}>
          <input type="checkbox" checked={kind[k]} disabled={!audit && k!=="annotations"}
            onChange={()=>choose({...kind,[k]:!kind[k]})}/>
          {t(k==="health"?"panel.health":k==="signals"?"panel.signals":k==="log"?"panel.log":"report.annotations")}
        </label>)}
      </div>
      <input type="search" className="xv-input" disabled={!audit} value={phrase}
        aria-label={localWords(events[getLang()]).filter} placeholder={localWords(events[getLang()]).filter}
        onChange={e=>search(e.target.value)}/>
      <label><input type="checkbox" checked={includeSource} onChange={()=>share(v=>!v)}/>{w.share}</label>
      <label><input type="checkbox" checked={includeLayout} onChange={()=>layout(v=>!v)}/>{t("report.layoutData")}</label>
      <textarea className="xv-input" rows={3} placeholder={w.conclusion} aria-label={w.conclusion}
        value={conclusion} maxLength={16000} onChange={e=>note(e.target.value)}/>
      <label>{w.images} · {images.length}/6
        <input type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={loading || images.length===6}
          onChange={e=>{const files=Array.from(e.target.files??[]);e.target.value="";void attach(files);}}/>
      </label>
      {error && <p role="alert">{w.invalid}</p>}
      <div>{images.map((src,i)=><span key={i}>
        <img alt={w.images+" "+(i+1)} src={src}/>
        <Button icon="close" size="sm" aria-label={w.remove+" "+(i+1)} disabled={loading}
          onClick={()=>storeImages(images.filter((_,j)=>j!==i))}/>
      </span>)}</div>
    </details>
    <Button size="sm" disabled={loading} data-annot="report" onClick={exportReport} title={t("annot.exportReportTitle")}>
      {t("annot.exportReport")}
    </Button>
  </div>;
});
