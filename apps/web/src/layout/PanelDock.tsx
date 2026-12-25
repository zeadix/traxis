import { memo, useRef, useState } from "react";
import { localWords, getLang, t, type StringKey } from "../i18n";
import type { PanelType } from "../panels/registry";
import { categories, groupPanels, robotSections, type Category } from "./panelCatalog";
import type { PanelItem } from "./panelLibrary";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import words from "./dockLabels.json";
import "./panelDock.css";

interface Props {
  library: PanelItem[];
  videoFull: boolean;
  add: (type: PanelType, extType?: string) => void;
  openTool: (id: string) => void;
}

function initialPins(): string[] {
  try {
    const values: unknown = JSON.parse(localStorage.getItem("xv.pinned") ?? "[]");
    return Array.isArray(values) ? values.filter(v => typeof v === "string") : [];
  } catch { return []; }
}

type Branch = Category | keyof typeof robotSections;

export const PanelDock = memo(function PanelDock({ library, videoFull, add, openTool }: Props) {
  const [query, setQuery] = useState("");
  const [pins, pin] = useState(initialPins);
  const [collapsed, collapse] = useState<Partial<Record<Branch, boolean>>>({});
  const [searchCollapsed, collapseSearch] = useState<Partial<Record<Branch, boolean>>>({});
  const list = useRef<HTMLDivElement>(null);
  const searching = !!query.trim();
  const folded = searching ? searchCollapsed : collapsed;
  const setFolded = searching ? collapseSearch : collapse;
  const l = localWords(words[getLang()]);
  function search(value: string) {
    setQuery(value);
    collapseSearch({});
    if (list.current) list.current.scrollTop = 0;
  }
  function togglePin(key: string) {
    const next = pins.includes(key) ? pins.filter(k => k !== key) : [key, ...pins];
    pin(next);
    try { localStorage.setItem("xv.pinned", JSON.stringify(next)); } catch { /* session only */ }
  }
  const groups = groupPanels(library, pins, query);
  const anyOpen = groups.some(({ key }) => !folded[key]);
  const foldTitle = t(anyOpen ? "ux.collapseCategories" : "ux.expandCategories");
  function toggleAll() {
    setFolded(anyOpen ? Object.fromEntries(groups.map(({ key }) => [key, true])) : {});
    if (list.current) list.current.scrollTop = 0;
  }
  function addItem(item: PanelItem) {
    if (item.tool) openTool(item.tool);
    else if (item.extension) add("extension",item.extension);
    else if (item.type) add(item.type);
  }
  function row(item: PanelItem) {
    const pinned = pins.includes(item.key);
    const blocked = item.type === "video" && videoFull;
    const pinTitle = t(pinned ? "ux.unpin" : "ux.pin") + " " + item.label;
    return <div className="xv-lib-row" key={item.key}>
      <Button variant="ghost" className="xv-dock-add" title={item.detail ?? item.label}
        disabled={blocked} draggable={!!(item.type||item.extension) && !blocked}
        data-rail-type={item.type} data-pinned={pinned} data-panel-tool={item.tool}
        data-ext-package-menu={item.extension}
        onDragStart={e => {
          if ((!item.type&&!item.extension) || blocked) return;
          if(item.extension)e.dataTransfer.setData("text/x-xv-extension",item.extension);
          e.dataTransfer.setData("text/x-xv-panel-type", item.type??"extension");
          e.dataTransfer.effectAllowed = "copy";
        }} onClick={() => addItem(item)}>
        <Icon name={item.icon} size={15}/>
        <span>{item.label}{blocked ? t("panel.allOpen") : ""}</span>
        <Icon name={item.tool ? "chevron-right" : "plus"} size={13}/>
      </Button>
      <Button variant="ghost" className="xv-dock-pin" title={pinTitle} aria-label={pinTitle}
        onClick={()=>togglePin(item.key)} aria-pressed={pinned}>
        <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
          <path stroke="currentColor" fill={pinned?"currentColor":"none"} strokeWidth="1.5" strokeLinejoin="round"
            d="M3.5 2h9v12L8 10.5 3.5 14Z"/>
        </svg>
      </Button>
    </div>;
  }
  function heading(key: Branch, title: StringKey, count: number, nested = false) {
    const expanded = !folded[key];
    return <Button className={nested ? "xv-panel-subgroup" : "xv-panel-group"} variant="ghost"
      aria-expanded={expanded} onClick={() => setFolded({ ...folded, [key]: expanded })}>
      <b>{t(title)}</b>
      <small>{count}</small>
      <Icon name={expanded ? "chevron-down" : "chevron-right"} size={13}/>
    </Button>;
  }
  return <div className="xv-panel-dock" data-panel-dock="">
    <div className="xv-lib-search"><Icon name="search" size={14}/>
      <input type="search" className="xv-input" value={query} autoComplete="off"
        aria-label={t("desk.panelSearch")} title={l.search} placeholder={t("desk.panelSearch")} onChange={e => search(e.target.value)}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape" && query) { e.stopPropagation(); search(""); }
          if (e.key === "Enter" && searching) {
            const visible = groups.flatMap(({ key, rows, sections }) => {
              if (folded[key]) return [];
              return sections.length ? sections.flatMap(s => folded[s.id] ? [] : s.rows) : rows;
            });
            const first = visible.find(i => i.type !== "video" || !videoFull);
            if (first) addItem(first);
          }
        }}/>
      <Button variant="ghost" icon={anyOpen ? "collapse-all" : "expand-all"} title={foldTitle}
        aria-label={foldTitle} disabled={!groups.length} onClick={toggleAll}/>
    </div>
    <div className="xv-panel-library" ref={list}>
      {!groups.length && <div className="xv-panel-placeholder" role="status">{t("desk.noMatch")}</div>}
      {groups.map(({ key, rows, sections }) =>
        <section key={key} data-panel-category={key}>
          {heading(key, categories[key], rows.length)}
          {!folded[key] && <div className="xv-panel-items">
            {sections.length ? sections.map(({ id, rows: children }) =>
              <div key={id} data-panel-subgroup={id}>
                {heading(id, robotSections[id], children.length, true)}
                {!folded[id] && <div className="xv-panel-children">{children.map(row)}</div>}
              </div>) : rows.map(row)}
          </div>}
        </section>)}
    </div>
    <footer><Icon name="layers" size={14}/>{l.tip}</footer>
  </div>;
});
