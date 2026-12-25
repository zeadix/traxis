import {useRef} from "react";
import {t} from "../i18n";
import {Button} from "../ui/Button";
import {shareUrlFor, type ChannelLike, type WorkspaceLayoutV2} from "../panels/registry";
import {downloadLayout,valid} from "./layoutFiles";
import type {SavedLayout} from "./portable";

interface Props {
  url:string;
  layout:WorkspaceLayoutV2;
  channels:ChannelLike[];
  open:boolean;
  notify:(message:string)=>void;
  store:(name:string,layout:SavedLayout)=>boolean;
}

export function LayoutTransfer({url,layout,channels,open,notify,store}:Props) {
  const input=useRef<HTMLInputElement>(null);
  const foxInput=useRef<HTMLInputElement>(null);
  const operation=useRef(0);

  async function load(file:File,fox:boolean) {
    const id=++operation.current;
    const current=()=>id===operation.current && input.current?.isConnected;
    try {
      const raw=JSON.parse(await file.text());
      if(!current())return;
      const name=file.name.replace(/(\.xvlayout)?\.json$/i,"")||t("layouts.importedName",{time:new Date().toLocaleTimeString()});
      if(!fox){store(name,valid(raw));return;}
      const {importFoxgloveLayout}=await import("./foxgloveImport");
      if(!current())return;
      const result=importFoxgloveLayout(raw,channels);
      if(!result)throw Error(t("layouts.foxgloveBad"));
      if(!store(name,result.layout))return;
      const skipped=result.unmapped.map(u=>u.title===u.type?u.type:u.title+" ("+u.type+")");
      notify(t("layouts.foxgloveDone",{mapped:result.mapped})+
        (skipped.length?" · "+t("layouts.foxgloveUnmapped",{list:skipped.join(", ")}):""));
    }catch(e){
      if(current())notify(t("layouts.loadFailed",{err:String(e).slice(0,130)}));
    }
  }
  async function share() {
    const link=shareUrlFor(layout,url);
    if(!link){notify(t("ux.shareBlocked"));return;}
    try{await navigator.clipboard.writeText(link);notify(t("layouts.shareCopied"));}
    catch{notify(link);}
  }
  return <>
    {[false,true].map(fox=><input hidden key={String(fox)} type="file" accept=".json" ref={fox?foxInput:input}
      data-dock-import={fox?undefined:""} data-layout-import={fox?undefined:""} data-layout-import-foxglove-input={fox?"":undefined}
      onChange={e=>{const file=e.target.files?.[0];e.target.value="";if(file)void load(file,fox);}}/>)}
    {open && <div className="xv-layout-transfer" role="group" aria-label={t("library.files")}>
      <Button variant="ghost" icon="folder-open" onClick={()=>input.current?.click()}>{t("layouts.loadFile")}</Button>
      <Button variant="ghost" icon="folder-open" onClick={()=>foxInput.current?.click()}>{t("layouts.importFoxglove")}</Button>
      <Button variant="ghost" icon="download" onClick={()=>downloadLayout(layout,"layout.json",channels)}>{t("layouts.exportPkgLayout")}</Button>
      <Button variant="ghost" icon="link" onClick={()=>void share()}>{t("layouts.copyShareLink")}</Button>
    </div>}
  </>;
}
