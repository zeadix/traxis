/**
 * @xvdata/viewer/react：<xvdata-viewer> 的 React 封装（X5.1）。
 *
 *   import { XvdataViewer } from "@xvdata/viewer/react";
 *   <XvdataViewer base="https://viewer.example" pkg="/recordings/ride-42" theme="dark"
 *                 onState={(e) => console.log(e.detail.timeNs)} />
 *
 * 属性与 Web Component 相同；on<Event> 形式的 props 挂成事件监听。
 */
import { createElement, useLayoutEffect, useRef } from "react";

const ATTRS = ["pkg", "t", "layout", "theme", "skin", "lang", "sparse", "ext", "base"];

export function XvdataViewer(props) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const listeners = [];
    for (const [key, value] of Object.entries(props)) {
      if (key.startsWith("on") && typeof value === "function") {
        const event = key.slice(2).toLowerCase();
        el.addEventListener(event, value);
        listeners.push([event, value]);
      }
    }
    return () => {
      for (const [event, fn] of listeners) el.removeEventListener(event, fn);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    for (const attr of ATTRS) {
      const v = props[attr];
      if (v == null) el.removeAttribute(attr);
      else el.setAttribute(attr, String(v));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ATTRS.map((a) => props[a]).join("\u0000")]);
  const rest = {};
  for (const [k, v] of Object.entries(props)) if (!ATTRS.includes(k) && !k.startsWith("on")) rest[k] = v;
  return createElement("xvdata-viewer", { ref, style: { display: "block", width: "100%", height: "100%" }, ...rest });
}
