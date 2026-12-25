/**
 * @xvdata/viewer（X5.1）：把 traxis 查看器嵌进任意页面。
 *
 * Web Component `<xvdata-viewer pkg="…">`（框架无关），React 封装见 @xvdata/viewer/react。
 * 实现是 iframe 加载查看器部署点 + postMessage API v2（文档站 guide/embed 的 v2 一节）：
 * 属性变化时更新 iframe 的 src，暴露 seek / play / pause / setSpeed / getState /
 * getLayout / getVariables 方法，并把 ready / state / error / layoutChanged 事件以
 * CustomEvent 形式再派发（`addEventListener("state", …)` 即可监听）。
 */

const DEFAULT_BASE = "https://xvdata.example";

/** 属性 → 查询参数（camelCase 属性映射到查看器的 URL 参数名） */
const ATTR_PARAMS = {
  pkg: "pkg",
  t: "t",
  layout: "layout",
  theme: "theme",
  skin: "skin",
  lang: "lang",
  sparse: "sparse",
  ext: "ext",
};

export class XvdataViewerElement extends HTMLElement {
  static get observedAttributes() {
    return Object.keys(ATTR_PARAMS);
  }

  /** 查看器部署点（默认 traxis 官方站点；自托管时改成自己的地址） */
  get base() {
    return this.getAttribute("base") ?? DEFAULT_BASE;
  }

  set base(v) {
    this.setAttribute("base", v);
  }

  #iframe = null;
  #pending = new Map();
  #idSeq = 0;
  #onMessage = (e) => {
    const frame = this.#iframe;
    if (!frame || e.source !== frame.contentWindow) return;
    const d = e.data;
    if (!d || typeof d !== "object") return;
    if (d.type === "xvdata.v2") {
      if (d.event) this.dispatchEvent(new CustomEvent(d.event, { detail: d }));
      if (d.id != null && this.#pending.has(d.id)) {
        this.#pending.get(d.id)(d);
        this.#pending.delete(d.id);
      }
    }
  };

  constructor() {
    super();
    this.attachShadow({ mode: "open" }).innerHTML = `
      <style>
        :host { display: block; }
        iframe { width: 100%; height: 100%; border: 0; display: block; }
      </style>
      <iframe part="frame" allow="clipboard-write" allowfullscreen></iframe>
    `;
    this.#iframe = this.shadowRoot.querySelector("iframe");
  }

  connectedCallback() {
    window.addEventListener("message", this.#onMessage);
    this.#render();
  }

  disconnectedCallback() {
    window.removeEventListener("message", this.#onMessage);
  }

  attributeChangedCallback() {
    if (this.isConnected) this.#render();
  }

  #render() {
    const u = new URL(this.base);
    for (const [attr, param] of Object.entries(ATTR_PARAMS)) {
      const v = this.getAttribute(attr);
      if (v != null) u.searchParams.set(param, v);
    }
    this.#iframe.src = u.href;
  }

  /** 调 v2 动作：返回应答（5 秒超时） */
  #call(action, extra = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.#idSeq;
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error("viewer: " + action + " 超时（查看器加载了吗？）"));
      }, 5000);
      this.#pending.set(id, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
      this.#iframe.contentWindow.postMessage({ type: "xvdata.v2", id, action, ...extra }, "*");
    });
  }

  /** 跳到 t（纳秒） */
  seek(tNs) {
    return this.#call("seek", { t: tNs });
  }
  play() {
    return this.#call("play");
  }
  pause() {
    return this.#call("pause");
  }
  setSpeed(speed) {
    return this.#call("setSpeed", { speed });
  }
  getState() {
    return this.#call("getState");
  }
  getLayout() {
    return this.#call("getLayout");
  }
  getVariables() {
    return this.#call("getVariables");
  }
}

if (typeof customElements !== "undefined" && !customElements.get("xvdata-viewer")) {
  customElements.define("xvdata-viewer", XvdataViewerElement);
}
