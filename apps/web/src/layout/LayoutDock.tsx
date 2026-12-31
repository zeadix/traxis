import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { suggestions } from "../pro/recommend";
import { localWords, getLocale, getLang, STRINGS, t, type StringKey } from "../i18n";
import {contributions,extVersion,subscribeExt,findExtPanel} from "../extensions/manager";
import {useSyncExternalStore} from "react";
import { safeLayout } from "./validate";
import { portableLayout, sharedScope, type SavedLayout } from "./portable";
import { LayoutPreview } from "./LayoutPreview";
import { singleWorkspace } from "../dock/workspaces";
import { restoreWorkspaces } from "./workspaceContent";
import {
  applyTemplate, defaultOuter, listNamedLayouts, getNamedLayout, putNamedLayout, renameNamedLayout, deleteNamedLayout,
  TEMPLATE_DEFS, PANEL_LABEL, type ChannelLike, type WorkspaceLayoutV2,
} from "../panels/registry";
import { reviewLayout } from "../panels/reviewLayout";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { toast } from "../ui/Toast";
import { topicSearch } from "../ui/topicSearch";
import { recommendedLayouts } from "../telemetry/layouts";
import { demos, type DemoId } from "../telemetry/projects";
import { projects } from "./projects";
import { matchProjects, withProjectLayout, type Project } from "./layouts";
import { downloadLayout, galleryTitle, unique, userId, layoutBindings } from "./layoutFiles";
import { layoutOrder, layoutRevision, toggleLayoutPin, updateLayoutRefs } from "./layoutRecent";
import type {LayoutRevision as SavedRevision} from "./revisions";
import { LayoutTransfer } from "./LayoutTransfer";
import { useLayoutGallery } from "./useLayoutGallery";
import words from "./dockLabels.json";
import "./layoutDock.css";

interface Props {
  project?: DemoId;
  title: string;
  url: string;
  layout: WorkspaceLayoutV2;
  channels: ChannelLike[];
  tracks: number[];
  dirty?: string;
  onReset: () => void;
  onUndo?: () => void;
  save: () => void;
  apply: (layout: WorkspaceLayoutV2, id: string) => void;
  onEntryChanged: (id:string,next?:string) => void;
}
interface Entry {
  id: string;
  name: string;
  saved: SavedLayout;
  source?: SavedLayout;
  scope?: string;
  project?: Project;
  alias?: string;
  missing?: string[];
  revisions?: SavedRevision[];
}
type Draft = {action:"new"|"save"|"rename"; name:string; scope?:string; item?:Entry};
// Keep the existing data-demo-tab identifiers independent of display order.
const tabs = [
  {id:1, key:"mine", label:"library.users"},
  {id:0, key:"samples", label:"library.samples"},
  {id:2, key:"auto", label:"demo.auto"},
] as const;
type LayoutTab = typeof tabs[number]["key"];
const labels = (key: StringKey) => [STRINGS.zh[key],STRINGS.en[key]].join(" ");

// Use the unbound thumbnail generated during matching. Bind only when applying a project.
function presets(channels:ChannelLike[],tracks:number[]): Entry[] {
  const outer=defaultOuter();
  const entries:Entry[] = matchProjects(channels,tracks).map(match => {
    const project = match.id, spec = projects[project];
    const missing = match.missing.map(type => t(PANEL_LABEL[type]));
    if (match.missingTf) missing.push(t("view.tf"));
    if (match.missingSecond) missing.push(t("start.secondGps"));
    return {id:"project:"+project, project, name:t(spec.title), alias:labels(spec.title)+" "+spec.alias,
      saved:{version:2,...outer,inner:match.preview}, missing:[...new Set(missing)]};
  });
  for (const def of TEMPLATE_DEFS) {
    if (Object.hasOwn(projects,def.id) && def.id!=="remote") continue;
    const {layout:saved,unfilled}=applyTemplate(def,channels,tracks);
    entries.push({id:"template:"+def.id, name:t(def.nameKey)+(def.id==="remote"?" · "+t("panel.raw"):""),
      alias:labels(def.nameKey), saved:{...saved,inner:layoutBindings(saved,channels,tracks).inner}, missing:unfilled.map(key=>t(key))});
  }
  for(const c of contributions("layouts")){
    const ids=c.panels!.map((_,i)=>"plugin-"+i);
    const windows=Object.fromEntries(ids.map((id,i)=>{
      const extType=c.ext+"/"+c.panels![i];
      return [id,{id,bindId:null,type:"extension" as const,title:findExtPanel(extType)?.title,settings:{extType}}];
    }));
    entries.push({id:"template:"+c.uid,name:c.title,alias:c.ext,missing:[],saved:{version:2,...outer,extensions:[{name:c.ext}],
      inner:{version:1,windows,tree:ids.length===1?ids[0]:{type:"split",direction:"row",children:ids}}}});
  }
  return entries;
}

export function LayoutDock({project,title,url,layout,channels,tracks,dirty,save,apply,onEntryChanged,onReset,onUndo}: Props) {
  const [query, search] = useState("");
  const [choice, choose] = useState<{entry?:string; tab:LayoutTab}>();
  const [revision, refresh] = useState(0);
  const [draft, edit] = useState<Draft>();
  const [options, toggle] = useState<string>();
  const [removing, confirm] = useState<string>();
  const [history, showHistory] = useState<string>();
  const [transfer, showTransfer] = useState(false);
  const [scope, setScope] = useState("");
  const [message, notify] = useState("");
  const [cursor, select] = useState<string>();
  const list = useRef<HTMLDivElement>(null);
  const lang = getLocale(), l = localWords(words[getLang()]);
  const active = layout.layoutEntry;
  const tab = choice && choice.entry === active ? choice.tab
    : active==="auto" ? "auto"
    : /^(demo|device|project|template|gallery):/.test(active ?? "") ? "samples" : "mine";
  const gallery = useLayoutGallery(tab==="samples");
  const filter = topicSearch(query);
  useEffect(() => {
    const changed = () => refresh(n=>n+1);
    window.addEventListener(layoutRevision,changed);
    window.addEventListener("storage",changed);
    return () => {
      window.removeEventListener(layoutRevision,changed);
      window.removeEventListener("storage",changed);
    };
  },[]);
  function closeActions() {
    edit(undefined); toggle(undefined); confirm(undefined); showHistory(undefined); showTransfer(false); notify("");
  }
  function switchTab(tab:LayoutTab) {
    closeActions(); select(undefined); search(""); setScope("");
    choose({entry:active,tab});
    if(list.current)list.current.scrollTop=0;
  }
  const base = useMemo(()=>singleWorkspace(layout),[layout]);
  const {pins,recent} = useMemo(()=>layoutOrder(url),[url,revision]);
  // Matching all presets can scan many topics. Dragging a divider only changes the workspace.
  const pluginRevision=useSyncExternalStore(subscribeExt,extVersion);
  const examples = useMemo(()=>tab==="samples"?presets(channels,tracks):[],[tab,channels,tracks,lang,pluginRevision]);
  const entries = useMemo<Entry[]>(() => {
    if (tab==="auto") return [{id:"auto",name:t("demo.autotitle"),saved:{...base,inner:reviewLayout(channels,tracks)}}];
    if (tab==="mine") return [url,sharedScope].flatMap(owner=>listNamedLayouts(owner)
      .filter(item=>safeLayout(item.layout)).map(({name,layout:source,revisions})=>{
        const {inner,missing}=layoutBindings(source,channels,tracks);
        return {id:userId(owner,name),name,scope:owner,source,saved:{...source,inner},missing,
          revisions:revisions?.filter(version=>version&&Number.isFinite(version.updatedAt)&&safeLayout(version.layout))};
      }));
    const rows:Entry[] = project ? recommendedLayouts(project,channels,base).map((entry,i)=>({
      ...entry, alias:labels(demos[project].layouts[i].title),
    })) : suggestions(channels,base);
    rows.push(...examples);
    for(const item of gallery.items) {
      const {inner,missing}=layoutBindings(item.saved,channels,tracks);
      rows.push({...item,name:galleryTitle(item.id.slice(8),item.name),alias:item.name+" "+item.alias,
        missing,saved:{...item.saved,inner}});
    }
    return rows;
  },[project,url,base,channels,tracks,tab,examples,gallery.items,revision,lang]);

  function group(item:Entry) {
    if (tab==="auto" || filter.query) return "";
    if (pins.includes(item.id)) return t("library.pinned");
    if (recent.includes(item.id)) return t("library.recent");
    if (tab==="mine") return item.scope===sharedScope?t("library.shared"):t("library.local");
    if (item.id.startsWith("demo:")) return title+" · "+l.recommended;
    if (item.id.startsWith("device:")) return l.recommended;
    if (item.id.startsWith("gallery:")) return t("layouts.gallery");
    return l.examples;
  }
  function rank(item:Entry) {
    if(filter.query) {
      return Math.min(filter.score(item.name), filter.score(item.alias??""),
        ...Object.values(item.saved.inner.windows).map(w=>filter.score(labels(PANEL_LABEL[w.type]))));
    }
    if(pins.includes(item.id))return pins.indexOf(item.id);
    if(recent.includes(item.id))return pins.length+recent.indexOf(item.id);
    return pins.length+recent.length;
  }
  const visible = entries.filter(item=>tab!=="mine"||!scope||item.scope===scope)
    .map(item=>({item,score:rank(item)})).filter(row=>Number.isFinite(row.score))
    .sort((a,b)=>a.score-b.score).map(row=>row.item);
  const highlighted=visible.find(e=>e.id===cursor)??(filter.query ? visible[0] : undefined);
  useLayoutEffect(()=>{
    const scroller=list.current;
    if(!scroller)return;
    const target=scroller.querySelector<HTMLElement>(highlighted?'[data-highlighted=true]':'[aria-pressed=true]');
    if(target)target.scrollIntoView({block:"nearest"});
    else scroller.scrollTop=0;
  },[active,tab,scope,highlighted?.id,revision,query]);
  useLayoutEffect(()=>{
    if(options)list.current?.querySelector(".xv-layout-actions")?.scrollIntoView({block:"nearest"});
  },[options,removing]);

  function prepare(item:Entry) {
    return item.project ? withProjectLayout(item.project,channels,tracks,base) : restoreWorkspaces(base,item.saved);
  }
  function activate(item:Entry) {
    closeActions(); search(""); select(undefined);
    if (active===item.id) return;
    if (item.missing?.length) toast(t("layouts.unfilled",{slots:item.missing.join(t("common.listSep"))}));
    apply(prepare(item),item.id);
  }
  function navigate(e:React.KeyboardEvent<HTMLInputElement>) {
    if(e.nativeEvent.isComposing)return;
    if(e.key==="Escape"){
      e.preventDefault(); e.stopPropagation(); select(undefined);
      if(query)search("");else e.currentTarget.blur();
      return;
    }
    if(!visible.length)return;
    if(e.key==="Enter"){
      e.preventDefault();e.currentTarget.blur();
      activate(highlighted??visible.find(item=>item.id===active)??visible[0]);
    }else if(e.key==="ArrowUp"||e.key==="ArrowDown"){
      e.preventDefault();
      const i=visible.findIndex(item=>item.id===(highlighted?.id??active));
      const start=i<0 && e.key==="ArrowUp"?0:i;
      select(visible[(start+(e.key==="ArrowUp"?-1:1)+visible.length)%visible.length].id);
    }
  }

  function maintain(action:()=>string|undefined) {
    try {
      const id=action();
      switchTab("mine"); select(id);
      refresh(n=>n+1);
      return true;
    } catch { notify(t("library.storage")); return false; }
  }
  function create(owner:string,name:string,next:SavedLayout) {
    const nextName=unique(owner,name);
    putNamedLayout(owner,nextName,next);
    return userId(owner,nextName);
  }
  function update(item:Entry,next?:string) {
    if (active===item.id) onEntryChanged(item.id,next);
    updateLayoutRefs(url,item.id,next);
    return next;
  }
  function submit() {
    if (!draft?.name.trim()) return;
    const {action,item}=draft, name=draft.name.trim();
    if (action==="rename" && item?.scope) {
      const owner=item.scope;
      if (item.name===name) {closeActions();return;}
      if (getNamedLayout(owner,name)) {notify(t("library.duplicate"));return;}
      maintain(()=>{
        renameNamedLayout(owner,item.name,name);
        return update(item,userId(owner,name));
      });
    } else maintain(()=>{
      if(action==="new"){
        const next={...base,inner:{version:1 as const,windows:{},tree:null}};
        const id=create(url,name,next);
        apply(next,id);
        return id;
      }
      const owner=draft.scope??url;
      return create(owner,name,owner===sharedScope?portableLayout(layout,channels):layout);
    });
  }
  function pin(item:Entry) {
    try {
      toggleLayoutPin(url,item.id);
      select(item.id); refresh(n=>n+1);
    } catch { notify(t("library.storage")); }
  }

  function restoreCopy(item:Entry, version:SavedRevision) {
    const owner=item.scope;
    if (!owner) return;
    const original=version.layout;
    maintain(()=>{
      const id=create(owner,item.name+" · "+l.restoredCopy,original);
      const {inner,missing}=layoutBindings(original,channels,tracks);
      if(missing.length)toast(t("layouts.unfilled",{slots:missing.join(t("common.listSep"))}));
      apply(restoreWorkspaces(base,{...original,inner}),id);
      return id;
    });
  }

  function row(item:Entry) {
    const {id,name,scope}=item;
    const current=active===id;
    const shown=current ? layout : item.saved;
    const count=Object.keys(shown.inner.windows).length;
    const spaces=1+Object.keys(shown.extraWorkspaces??{}).length;
    const pinned=pins.includes(id);
    const missing=item.missing?.length?item.missing.join(" / "):"";
    return <div key={id} className="xv-layout-item">
      <Button variant="ghost" className="xv-demo-row" title={missing?t("start.missing",{panels:missing}):name}
        data-demo-layout={id} data-entry={id} data-tpl={item.project??(id.startsWith("template:")?id.slice(9):undefined)}
        data-gallery-entry={id.startsWith("gallery:")?id.slice(8):undefined}
        data-highlighted={highlighted===item} data-pinned={pinned} data-recent={recent.includes(id)}
        aria-pressed={current} onClick={()=>activate(item)}>
        <LayoutPreview layout={shown.inner} project={project} compact/>
        <span><b>{name}</b><small>
          {current ? <><Icon name="check" size={12}/>{dirty?t("demo.unsaved"):t("library.inUse")} · </> :
            scope===sharedScope ? t("library.shared")+" · " : null}
          {spaces>1 && spaces+" "+l.workspace+" · "}{t("demo.count",{count})}
        </small>
        {missing && <small className="xv-layout-missing">{t("library.missing",{name:missing})}</small>}
        </span>
      </Button>
      <Button variant="ghost" className="xv-layout-options" aria-expanded={options===id}
        title={l.options} aria-label={l.options+" "+name} onClick={()=>{
          closeActions();toggle(options===id?undefined:id);
        }}>
        <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
          {[3,8,13].map(x=><circle key={x} cx={x} cy="8" r="1.3"/>)}
        </svg>
      </Button>
      {options===id && <div className="xv-layout-actions">
        {tab!=="auto"&&<Button data-layout-pin="" variant="ghost" aria-pressed={pinned} onClick={()=>pin(item)}>
          {t(pinned?"library.unpin":"library.pin")}
        </Button>}
        <Button variant="ghost" icon="copy" onClick={()=>maintain(()=>
          create(scope??url,t("layouts.copySuffix",{name}),current && scope!==sharedScope ? layout : item.source??prepare(item))
        )}>{t("layouts.copy")}</Button>
        <Button variant="ghost" icon="download" onClick={()=>{
          downloadLayout(current ? layout : item.source ?? prepare(item),name+".xvlayout.json",channels);
          toggle(undefined);
        }}>{t("video.export")}</Button>
        {scope && <>
          {!!item.revisions?.length&&<Button variant="ghost" icon="history" aria-expanded={history===id}
            onClick={()=>showHistory(history===id?undefined:id)}>{l.savedVersions}</Button>}
          <Button variant="ghost" onClick={()=>{edit({action:"rename",name,item});toggle(undefined);}}>{t("layouts.rename")}</Button>
          <Button variant="ghost" icon="trash" onClick={()=>{
            if(removing!==id){confirm(id);return;}
            maintain(()=>{
              deleteNamedLayout(scope,name);
              return update(item);
            });
          }}>{t(removing===id?"library.deleteConfirm":"panel.delete")}</Button>
        </>}
      </div>}
      {options===id&&history===id&&<ul className="xv-layout-history" aria-label={l.savedVersions}>
        {item.revisions?.map((version,index)=>{
          const date=new Date(version.updatedAt);
          const timestamp=Number.isNaN(date.getTime()) ? "—" : date.toLocaleString(lang);
          return <li key={`${version.updatedAt}-${index}`}>
            <LayoutPreview layout={version.layout.inner} project={project} compact/>
            <span>{timestamp}</span>
            <Button variant="ghost" size="sm" aria-label={l.restoreCopy+" · "+timestamp}
              onClick={()=>restoreCopy(item,version)}>{l.restoreCopy}</Button>
          </li>;
        })}
      </ul>}
    </div>;
  }

  function saveAs() {
    closeActions();edit({action:"save",name:"",scope:url});
  }
  return <section className="xv-demo-dock" data-demo-dock={project ?? "library"}
    onKeyDown={e=>{
      if(e.key==="Escape" && !e.nativeEvent.isComposing && (options||draft||transfer||message)) {
        e.preventDefault();e.stopPropagation();closeActions();
      }
    }}>
    <div className="xv-layout-tools">
      <label className="xv-lib-search"><Icon name="search" size={14}/>
        <input className="xv-input" type="search" data-layout-search="" value={query}
          onChange={e=>{closeActions();search(e.target.value);select(undefined);}}
          aria-label={t("demo.search")} title={t("demo.search")} placeholder={t("start.quick")} onKeyDown={navigate}/>
      </label>
      <Button variant="ghost" data-layout-undo="" icon="undo" disabled={!onUndo} onClick={onUndo}
        title={t("edit.undo")} aria-label={t("edit.undo")}/>
      <Button variant="ghost" icon="restore" onClick={onReset} title={t("panel.resetCmd")} aria-label={t("panel.resetCmd")}/>
    </div>
    <nav aria-label={t("view.layouts")}>
      {tabs.map(({id,key,label}) =>
        <Button key={key} variant="ghost" size="sm" data-demo-tab={id} data-layout-tab={key==="mine"?"user":key==="samples"?"sample":"auto"}
          aria-pressed={tab===key} onClick={()=>switchTab(key)}>{t(label)}</Button>)}
    </nav>
    {tab==="mine" && (scope || entries.some(item=>item.scope===sharedScope)) &&
      <select className="xv-select xv-layout-filter" value={scope} aria-label={l.filter}
        onChange={e=>{closeActions();select(undefined);setScope(e.target.value);}}>
        <option value="">{t("start.all")}</option>
        <option value={url}>{t("library.local")}</option>
        <option value={sharedScope}>{t("library.shared")}</option>
      </select>}
    <div className="xv-demo-scroll" ref={list}>
      {tab==="auto" && <p>{t("demo.autotip")}</p>}
      {!visible.length && <p role="status">{t(tab==="mine"&&!filter.query&&!scope?"layouts.emptyNamed":"demo.empty")}</p>}
      {visible.map((item,i)=>{
        const heading=group(item);
        return <Fragment key={item.id}>
          {heading && (!i||group(visible[i-1])!==heading) && <strong>
            <Icon name={heading===t("library.recent")?"history":"layers"}/>{heading}
          </strong>}
          {row(item)}
        </Fragment>;
      })}
      {tab==="samples" && !filter.query && <p><Icon name="copy"/>{t("demo.copyHint")}</p>}
      {tab==="samples" && gallery.failed && <p role="status">{l.fileError}
        <Button variant="ghost" icon="sync" data-layout-retry="" onClick={gallery.retry}>{t("samples.retry")}</Button>
      </p>}
    </div>
    {message && <div className="xv-lib-message" role="status">
      <span>{message}</span><Button variant="ghost" icon="close" aria-label={t("settings.cancel")} onClick={()=>notify("")}/>
    </div>}
    {draft && <form data-dock-form="" onSubmit={e=>{e.preventDefault();submit();}}>
      <label>{draft.action==="new"?l.newTitle:draft.action==="rename"?t("layouts.rename"):l.saveAs}
        <input className="xv-input" autoFocus maxLength={90} value={draft.name}
          aria-label={t("layouts.namePlaceholder")} placeholder={t("layouts.namePlaceholder")}
          onChange={e=>edit({...draft,name:e.target.value})}/>
      </label>
      {draft.action==="save" && <select className="xv-select" aria-label={t("library.scope")} value={draft.scope}
        onChange={e=>edit({...draft,scope:e.target.value})}>
        <option value={url}>{t("library.local")}</option>
        <option value={sharedScope}>{t("library.shared")}</option>
      </select>}
      <Button variant="ghost" onClick={closeActions}>{t("settings.cancel")}</Button>
      <Button type="submit" variant="primary" disabled={!draft.name.trim()}>{t("layouts.confirm")}</Button>
    </form>}
    <LayoutTransfer url={url} layout={layout} channels={channels} open={transfer} notify={notify}
      store={(name,next)=>maintain(()=>create(url,name,next))}/>
    <footer aria-label={l.actions}>
      <Button icon="plus" data-dock-new="" title={l.newTitle} onClick={()=>{closeActions();edit({action:"new",name:""});}}>{l.new}</Button>
      <Button icon="folder-open" data-layout-transfer="" aria-expanded={transfer} active={transfer}
        title={t("library.files")} onClick={()=>{closeActions();showTransfer(!transfer);}}>{l.import}</Button>
      {dirty && <Button variant="ghost" icon="copy" title={t("library.saveAs")} aria-label={t("library.saveAs")} onClick={saveAs}/>}
      <Button variant="primary" data-dock-save="" data-layout-save="" data-demo-save={dirty?"":undefined}
        title={dirty?t("demo.save"):l.saveAs} onClick={()=>dirty?save():saveAs()}>{t("demo.save")}</Button>
    </footer>
  </section>;
}
