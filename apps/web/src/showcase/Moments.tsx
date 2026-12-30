import {lazy,Suspense} from "react";
import type {DataSource} from "../datasource";
import { t } from "../i18n";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";

const LabActions=lazy(()=>import("./labs/LabActions"));
export default function Moments({events,seconds,jump,id,ds,children}:{
  children?:React.ReactNode; id?:string; ds?:DataSource;
  events:{at:number;label:string}[]; seconds:number; jump:(seconds:number)=>void;
}) {
  return <section className="xv-demo-moments" aria-label={t("demo.moments")}>
    <strong><Icon name="target"/>{t("demo.moments")}</strong>
    {events.map(({at,label},index)=><Button key={at} size="sm" variant="ghost" data-moment={index}
      aria-pressed={Math.abs(at-seconds)<.25} onClick={()=>jump(at)}>
      <time>00:{at.toFixed(2).padStart(5,"0")}</time>{label}
    </Button>)}
    {children}
    {ds && (id==="sequence"||id==="gps-recovery"||id==="protocols"||id==="acoustics") &&
      <Suspense fallback={null}><LabActions key={id} id={id} ds={ds}/></Suspense>}
  </section>;
}
