import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState,
  type HTMLAttributes, type InputHTMLAttributes, type KeyboardEvent, type SelectHTMLAttributes } from "react";
import { createPortal } from "react-dom";
import { t } from "../i18n";
import { Icon } from "./Icon";
import { topicResults, type TopicChoice } from "./topicSearch";
import "./topicSelect.css";

const ROW = 32;
const VISIBLE = 8;

/** The collapsed control keeps the panel's original sizing, selection and form semantics.
 * Read the real options only while searching, including changes to a live source. */
export function TopicSelect(props: SelectHTMLAttributes<HTMLSelectElement>) {
  const {trigger, popup} = useTopicPicker();
  return <>
    <select {...props} {...trigger} data-topic-picker=""
      aria-label={props["aria-label"] || props.title || t("graph.topic")}
      aria-haspopup="listbox" aria-expanded={!!popup} />
    {popup}
  </>;
}

/** DOM-based extension panels can opt in with the same data-topic-picker attribute. */
export function useTopicPicker() {
  const [current, show] = useState<{anchor:HTMLSelectElement; initial:string} | null>(null);
  const close = useCallback(() => show(null), []);
  const isPicker = (target: EventTarget): target is HTMLSelectElement =>
    target instanceof HTMLSelectElement && target.hasAttribute("data-topic-picker") && !target.disabled;
  const trigger: HTMLAttributes<HTMLElement> = {
    onMouseDown(event) {
      if (!isPicker(event.target) || event.button !== 0) return;
      event.preventDefault();
      show({anchor:event.target,initial:""});
    },
    onClick(event) {
      if (!isPicker(event.target)) return;
      event.preventDefault();
      show({anchor:event.target,initial:""});
    },
    onPaste(event) {
      if (!isPicker(event.target)) return;
      event.preventDefault();
      show({anchor:event.target,initial:event.clipboardData.getData("text")});
    },
    onKeyDown(event) {
      if (!isPicker(event.target) || event.metaKey || event.ctrlKey || event.nativeEvent.isComposing) return;
      if (["Enter"," ","ArrowUp","ArrowDown","F4"].includes(event.key)) show({anchor:event.target,initial:""});
      else if (event.key.length === 1 && !event.altKey) show({anchor:event.target,initial:event.key});
      else return;
      event.preventDefault();
      event.stopPropagation();
    },
  };
  const popup = current && <TopicPopup {...current} close={close}
    label={current.anchor.getAttribute("aria-label") || current.anchor.title || t("graph.topic")}/>;
  return {trigger,popup};
}

function readOptions(anchor: HTMLSelectElement) {
  return Array.from(anchor.options).filter(option => !option.disabled).map(option => ({
    value: option.value,
    label: option.dataset.topic ?? option.label,
    detail: option.dataset.schema,
    alias: option.dataset.alias,
  }));
}

function TopicPopup({anchor, initial, label, close}: {
  anchor: HTMLSelectElement; initial: string; label: string; close: () => void;
}) {
  const [options, update] = useState(() => readOptions(anchor));
  const [query, type] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const observer = new MutationObserver(() => anchor.disabled ? close() : update(readOptions(anchor)));
    observer.observe(anchor, {childList:true, subtree:true, characterData:true, attributes:true,
      attributeFilter:["value", "disabled", "data-topic", "data-schema", "data-alias"]});
    input.current?.focus({preventScroll:true});
    return () => observer.disconnect();
  }, [anchor,close]);
  const pick = (option: TopicChoice) => {
    // The source may change between displaying a candidate and committing it.
    const present = Array.from(anchor.options).some(o => !o.disabled && o.value === option.value &&
      (o.dataset.topic ?? o.label) === option.label);
    if (present && !anchor.disabled && anchor.value !== option.value) {
      anchor.value = option.value;
      anchor.dispatchEvent(new Event("change", {bubbles:true}));
    }
  };
  const {bindings, menu} = useTopicList(anchor, options, query, anchor.value, pick, close);
  return menu(<div className="xv-topic-search">
    <Icon name="search" size={15}/>
    <input {...bindings} ref={input} type="search" autoComplete="off" spellCheck={false}
      aria-label={label + " · " + t("topics.searchAria")} placeholder={t("topics.type")}
      value={query} onChange={event => type(event.target.value)} />
  </div>);
}

/** Live subscription and publish fields also accept a new, unadvertised topic. */
export function LiveTopicInput({topics, value, change, ...props}: InputHTMLAttributes<HTMLInputElement> & {
  topics: {topic:string; type:string}[]; value: string; change: (value:string) => void;
}) {
  const [anchor, show] = useState<HTMLInputElement | null>(null);
  const close = useCallback(() => show(null), []);
  const options = useMemo(() => anchor ? topics.map(row => ({
    value:row.topic, label:row.topic, detail:row.type
  })) : [], [anchor, topics]);
  const {bindings, menu} = useTopicList(anchor, options, value, value, item => change(item.value), close);
  return <>
    <input {...props} {...bindings} value={value} autoComplete="off" spellCheck={false}
      onClick={e=>show(e.currentTarget)} onChange={e=>{change(e.target.value); show(e.target);}}
      onKeyDown={e=>{
        if (!anchor && e.key === "ArrowDown") { e.preventDefault(); show(e.currentTarget); }
        else if (anchor) bindings.onKeyDown(e);
      }}/>
    {menu()}
  </>;
}

function useTopicList(anchor: HTMLSelectElement | HTMLInputElement | null, options: TopicChoice[],
  query: string, selected: string, pick: (choice: TopicChoice) => void, close: () => void) {
  const id = useId();
  const popup = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const fuzzyFallback = anchor?.hasAttribute("data-fuzzy-fallback");
  const results = useMemo(() => topicResults(options,query,fuzzyFallback), [options,query,fuzzyFallback]);
  const [cursor, point] = useState<{query:string; value:string} | null>(null);
  useLayoutEffect(() => { point(null); }, [anchor,query]);
  const [start, windowFrom] = useState(0);
  const target = cursor?.query === query ? cursor.value : query.trim() ? undefined : selected;
  const index = Math.max(0, results.findIndex(item => item.value === target));
  const active = results[index];
  useLayoutEffect(() => {
    const panel = popup.current;
    if (!panel || !anchor) return;
    const position = () => {
      const rect = anchor.getBoundingClientRect();
      const width = Math.min(innerWidth - 16, Math.max(rect.width, Number(anchor.dataset.popupWidth) || 350));
      const below = innerHeight - rect.bottom - 12;
      const above = rect.top - 12;
      const up = below < VISIBLE * ROW + 54 && above > below;
      Object.assign(panel.style, {
        width: width+"px", left: Math.max(8, Math.min(rect.left, innerWidth-width-8))+"px",
        top: up ? "auto" : rect.bottom+4+"px",
        bottom: up ? innerHeight-rect.top+4+"px" : "auto",
        maxHeight: Math.max(72, up ? above : below)+"px",
      });
    };
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(anchor)) position();
    };
    const outside = (event: Event) => {
      const node = event.target;
      if (node instanceof Node && node !== anchor && !panel.contains(node)) close();
    };
    position();
    const resize = new ResizeObserver(() => { if (anchor.getClientRects().length) position(); else close(); });
    resize.observe(anchor);
    document.addEventListener("pointerdown",outside,true);
    document.addEventListener("focusin",outside,true);
    document.addEventListener("scroll",onScroll,true);
    window.addEventListener("resize",position);
    return () => {
      resize.disconnect();
      document.removeEventListener("pointerdown",outside,true);
      document.removeEventListener("focusin",outside,true);
      document.removeEventListener("scroll",onScroll,true);
      window.removeEventListener("resize",position);
    };
  }, [anchor,close]);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const y = index * ROW;
    el.scrollTop = Math.max(y + ROW - el.clientHeight, Math.min(el.scrollTop,y));
    windowFrom(Math.max(0,Math.floor(el.scrollTop / ROW)-2));
  }, [anchor, index, query, results.length]);
  const finish = (item?: TopicChoice) => {
    if (item) pick(item);
    close();
    anchor?.focus({preventScroll:true});
  };
  const bindings = {
    role:"combobox", "aria-autocomplete":"list" as const, "aria-expanded":!!anchor,
    "aria-controls":anchor ? id : undefined,
    "aria-activedescendant":active && index >= start && index < start+VISIBLE+5 ? id+"-"+index : undefined,
    onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
      e.stopPropagation();
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      if (e.key === "Tab") { finish(); return; }
      if (e.key === "Escape") { e.preventDefault(); finish(); return; }
      if (e.key === "Enter") { e.preventDefault(); if (active) finish(active); return; }
      const delta = {ArrowDown:1,ArrowUp:-1,PageDown:VISIBLE,PageUp:-VISIBLE}[e.key];
      if (delta === undefined || !active) return;
      e.preventDefault();
      const next = Math.max(0,Math.min(results.length-1,index+delta));
      point({query,value:results[next].value});
    },
  };
  // Bound DOM size independently of topic count. Every result remains scrollable.
  const menu = (search?: React.ReactNode) => anchor && createPortal(
    <div ref={popup} className="xv-topic-popup" onClick={e=>e.stopPropagation()}
      onMouseDown={e=>{if (!(e.target instanceof HTMLInputElement)) e.preventDefault();}}
      onWheel={e=>e.stopPropagation()}>
      {search}
      <div id={id} ref={list} role="listbox" aria-label={t("graph.topic")} className="xv-topic-options"
        style={{maxHeight:VISIBLE*ROW}}
        onScroll={e=>windowFrom(Math.max(0,Math.floor(e.currentTarget.scrollTop/ROW)-2))}>
        <div style={{height:results.length*ROW,position:"relative"}}>
          {results.slice(start,start+VISIBLE+5).map((item,i)=>{
            const pos=start+i;
            const current=item.value===selected;
            return <div key={pos} id={id+"-"+pos} role="option" aria-selected={current}
              aria-posinset={pos+1} aria-setsize={results.length} data-active={index===pos}
              className="xv-topic-option" style={{top:pos*ROW,height:ROW}}
              onClick={()=>finish(item)} title={[item.label,item.detail].filter(Boolean).join(" · ")}>
              {current && <Icon name="check" size={14}/>}
              <span>{item.label}</span>
              {item.detail && <small>{item.detail}</small>}
            </div>;
          })}
        </div>
      </div>
      {!results.length && <div className="xv-topic-none" role="status">{t("topics.none")}</div>}
    </div>, anchor.closest("dialog[open]") ?? document.fullscreenElement ?? anchor.closest(".xv-app") ?? document.body
  );
  return {bindings,menu};
}
