/*
 * 扩展沙箱的运行时（X1.2）。宿主给每个扩展实例开一个 <iframe sandbox="allow-scripts">，指到这里；
 * 本文档是不透明源，和宿主只通 postMessage。
 *
 * 这是一份独立的普通脚本：不走打包、不引任何模块、不用内联（桌面壳的内容安全策略不许内联脚本，
 * 而 iframe 文档要从网络地址加载才不继承宿主的策略）。入口模块的源码由宿主在 init 里发过来，
 * 在本文档里做成 blob 再 import（blob 得由沙箱自己建才是同源）。
 *
 * 消息形状见 src/extensions/protocol.ts。这里不能引用应用里的任何代码，只认 `xv: 3`。
 */
(() => {
  "use strict";

  const send = (m) => parent.postMessage(Object.assign({ xv: 3 }, m), "*");
  const pending = new Map(); // call id → { resolve, reject }
  const listeners = new Map(); // 事件名 → 回调集合
  const registrations = new Map(); // `panel:<type>` / `layer:<name>` / … → 处理函数
  const cleanups = new Map(); // 面板实例 → 清理函数
  let nextId = 1;
  let errorCount = 0;

  /** 调用宿主的能力。应答的类型由调用点自己断言（传输层只知道是 unknown）。 */
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      send({ kind: "call", id, method, params });
    });
  const onEvent = (name, fn) => {
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name).add(fn);
    return () => {
      listeners.get(name)?.delete(fn);
    };
  };
  const stringOf = (v) => {
    try {
      return typeof v === "string" ? v : (JSON.stringify(v) ?? String(v));
    } catch {
      return String(v);
    }
  };

  /** 没拿到 network 能力：连接类的 API 一律换成不可用的（CSP 的 connect-src 'none' 之外再拦一道）。 */
  const guardNetwork = () => {
    const deniedMessage = "这个扩展没有 network 能力：清单的 permissions 里加上 network（并在 hosts 里写明可连的地址）";
    // fetch 按规范不同步抛：返回永远拒绝的 Promise（扩展用 .then(…, e => …) 能拿到原因）
    const deniedFetch = () => Promise.reject(new Error(deniedMessage));
    // 其余是构造器 / 同步语义（new WebSocket、XMLHttpRequest…）：同步抛
    const denied = function Denied() {
      throw new Error(deniedMessage);
    };
    // Worker 不在其中：它不算联网（入口只能是本文档建的 blob，继承本文档的 CSP，里面照样连不出去）
    for (const [name, value] of [["fetch", deniedFetch], ["WebSocket", denied], ["EventSource", denied], ["XMLHttpRequest", denied], ["RTCPeerConnection", denied], ["WebTransport", denied]]) {
      try {
        Object.defineProperty(self, name, { value, configurable: false, writable: false });
      } catch {
        /* 有的环境里某个名字不存在或不许改 */
      }
    }
    try {
      Object.defineProperty(navigator, "sendBeacon", { value: denied, configurable: false });
    } catch {
      /* ignore */
    }
  };

  /** 宿主发来的设计令牌（--xv-*）：挂到本文档的根上，扩展的样式照常用 var(--xv-accent)。 */
  const applyTheme = (tokens) => {
    if (!tokens || typeof tokens !== "object") return;
    const root = document.documentElement;
    for (const [k, v] of Object.entries(tokens)) {
      if (/^--[a-z0-9-]+$/i.test(k) && typeof v === "string") root.style.setProperty(k, v);
    }
    const rootEl = document.getElementById("xv-root");
    if (rootEl) {
      const cs = getComputedStyle(root);
      rootEl.style.color = cs.getPropertyValue("--xv-text").trim() || "inherit";
      rootEl.style.fontFamily = cs.getPropertyValue("--xv-font-ui").trim() || "system-ui, sans-serif";
      rootEl.style.fontSize = cs.getPropertyValue("--xv-font-size-sm").trim() || "13px";
    }
    for (const fn of listeners.get("theme") ?? []) {
      try {
        fn(tokens);
      } catch (e) {
        void call("log", { args: [`事件 theme 的回调出错：${stringOf(e)}`] });
      }
    }
  };

  let locale,settings={};
  const register=(what,key,fn)=>{
    if(typeof fn!=="function")throw Error("Expected function");
    registrations.set(what+":"+key,fn);
    send({kind:"reg",what,key});
  };
  const api = (extName) => ({
    version: 3,
    get locale(){return locale;},
    get settings(){return settings;},
    registerCommand:(id,fn)=>register("command",id,fn),
    registerOverlay:(id,fn)=>register("draw",id,fn),
    registerDerivedTopic:(id,fn)=>register("derive",id,fn),
    registerDecoder:(id,fn)=>register("transform",id,p=>fn(p.base64,p.meta)),
    sendEvent:(name,value)=>call("bus",{name,value}),
    query:(channelId,start,end,limit)=>call("query",{channelId,start,end,limit}),
    bytes:(channelId,tNs)=>call("bytes",{channelId,tNs}),
    // Jobs run inside a sandbox-owned worker. The host never evaluates plugin code.
    runWorker:(fn,buffer,timeout=5000)=>new Promise((resolve,reject)=>{
      const src="onmessage=async e=>postMessage(await ("+fn.toString()+")(e.data))";
      const url=URL.createObjectURL(new Blob([src],{type:"text/javascript"}));
      let worker;
      try{worker=new Worker(url);}finally{URL.revokeObjectURL(url);}
      const done=()=>{clearTimeout(timer);worker.terminate();};
      const timer=setTimeout(()=>{done();reject(Error("Worker timeout"));},Math.min(timeout,30000));
      worker.onmessage=e=>{done();resolve(e.data);};
      worker.onerror=e=>{done();reject(Error(e.message));};
      try{worker.postMessage(buffer,buffer instanceof ArrayBuffer?[buffer]:[]);}catch(e){done();reject(e);}
    }),
    runWasm:(buffer,method,args=[])=>self.xvdata.runWorker(async data=>{
      const {instance}=await WebAssembly.instantiate(data.buffer);
      return instance.exports[data.method](...data.args);
    },{buffer,method,args}),
    extName,
    registerPanel(type, def) {
      if (typeof type !== "string" || !type || !def || typeof def.mount !== "function") {
        throw new Error("registerPanel(type, { mount }) ：type 要是非空字符串，mount 要是函数");
      }
      registrations.set(`panel:${type}`, (p) => {
        const body = document.getElementById("xv-root") ?? document.body;
        body.replaceChildren();
        const ret = def.mount(body, {
          panel: p.panel,
          instance: p.instance,
          onEvent,
          onResize: (fn) => onEvent("resize", (x) => fn(x)),
        });
        if (typeof ret === "function") cleanups.set(p.instance, ret);
      });
      send({ kind: "reg", what: "panel", key: type });
    },
    registerLayer(name, def) {
      if (typeof name !== "string" || !name || !def || typeof def.build !== "function") {
        throw new Error("registerLayer(name, { build })");
      }
      registrations.set(`layer:${name}`, (p) => def.build(p));
      send({ kind: "reg", what: "layer", key: name });
    },
    registerTransform(name, def) {
      if (typeof name !== "string" || !name || !def || typeof def.transform !== "function") {
        throw new Error("registerTransform(name, { transform })");
      }
      registrations.set(`transform:${name}`, (p) => def.transform(p.base64, p.meta));
      send({ kind: "reg", what: "transform", key: name });
    },
    registerDataSource(id, def) {
      if (typeof id !== "string" || !id || !def || typeof def.open !== "function") {
        throw new Error("registerDataSource(id, { open })");
      }
      registrations.set(`datasource:${id}:probe`, (p) => (typeof def.probe === "function" ? def.probe(p.url) : null));
      registrations.set(`datasource:${id}:open`, (p) => def.open(p.url,p.file));
      send({ kind: "reg", what: "datasource", key: id });
    },
    publishMessage: (m) => call("dsPublish", m),
    finishSource: () => call("dsFinish", {}),
    onEvent,
    channels: () => call("channels", {}),
    timeRange: () => call("timeRange", {}),
    rawMessage: (channelId, tNs) => call("rawMessage", { channelId, tNs }),
    message: (channelId, tNs) => call("message", { channelId, tNs }),
    series: (channelId, path, t0Ns, t1Ns, filter) => call("series", { channelId, path, t0Ns, t1Ns, filter }),
    tfTree: (tNs) => call("tfTree", { tNs }),
    subscribe: (channelIds) => call("subscribe", { channelIds }),
    unsubscribe: () => call("unsubscribe", {}),
    seek: (tNs) => call("seek", { tNs }),
    play: () => call("play", {}),
    pause: () => call("pause", {}),
    setPlaybackRate: (rate) => call("setPlaybackRate", { rate }),
    playbackState: () => call("playbackState", {}),
    layout: () => call("layout", {}),
    storage: {
      get: (key) => call("storageGet", { key }),
      set: (key, value) => call("storageSet", { key, value }),
      delete: (key) => call("storageDelete", { key }),
      keys: () => call("storageKeys", {}),
    },
    log: (...args) => call("log", { args: args.map(stringOf) }),
  });

  const reportError = (where, e) => {
    // 一个扩展刷屏不能把宿主的控制台淹了
    if (errorCount >= 20) return;
    errorCount += 1;
    send({ kind: "error", message: `${where}：${stringOf(e?.message ?? e).slice(0, 300)}` });
  };

  const onMessage = (d) => {
    if (d.kind === "reply") {
      const p = pending.get(d.id);
      if (!p) return;
      pending.delete(d.id);
      if (d.ok) p.resolve(d.result);
      else p.reject(Object.assign(new Error(d.error?.message ?? "调用失败"), { code: d.error?.code ?? "error" }));
      return;
    }
    if (d.kind === "invoke") {
      const reply = (ok, payload) => send(Object.assign({ kind: "result", id: d.id, ok }, payload));
      const handler = registrations.get(d.key);
      if (!handler) {
        reply(false, { error: `没有登记这一项：${d.key}` });
        return;
      }
      let ret;
      try {
        ret = handler(d.args);
      } catch (e) {
        reply(false, { error: stringOf(e?.message ?? e) });
        return;
      }
      Promise.resolve(ret).then((r) => reply(true, { result: r }), (e) => reply(false, { error: stringOf(e?.message ?? e) }));
      return;
    }
    // 事件：面板的 mount / unmount 走登记的处理函数，theme 换令牌，其余交给扩展订阅的回调
    if (d.name === "mount") {
      try {
        registrations.get(`panel:${d.params.panel}`)?.(d.params);
      } catch (e) {
        reportError(`面板 ${d.params.panel} 挂载失败`, e);
      }
      return;
    }
    if (d.name === "unmount") {
      const cleanup = cleanups.get(d.params.instance);
      cleanups.delete(d.params.instance);
      try {
        cleanup?.();
      } catch (e) {
        reportError("面板清理函数出错", e);
      }
      return;
    }
    if(d.name==="locale")locale=document.documentElement.lang=d.params;
    if(d.name==="settings")settings=d.params;
    if (d.name === "theme") return applyTheme(d.params);
    for (const fn of listeners.get(d.name) ?? []) {
      try {
        fn(d.params);
      } catch (e) {
        void call("log", { args: [`事件 ${d.name} 的回调出错：${stringOf(e)}`] });
      }
    }
  };

  const boot = async (init) => {
    // 先把网络口子按清单收紧，再跑扩展的代码：动态插进去的 CSP meta 对之后发起的请求生效
    const connect = Array.isArray(init.connectSrc) && init.connectSrc.length > 0 ? init.connectSrc.join(" ") : "'none'";
    const meta = document.createElement("meta");
    meta.httpEquiv = "Content-Security-Policy";
    meta.content = `connect-src ${connect}`;
    document.head.appendChild(meta);
    if (connect === "'none'") guardNetwork();
    applyTheme(init.theme);
    // 标上是谁（排查与 e2e 用：从宿主侧能按 iframe 认出哪个沙箱是哪个面板）
    document.body.dataset.xvExt = init.ext;
    if (init.mount) document.body.dataset.xvPanel = init.mount.panel;
    document.documentElement.dataset.xvExtReady = "1";
    locale=document.documentElement.lang=init.locale;
    settings=init.mount?.settings??init.settings??{};
    self.xvdata = api(init.ext);
    self.addEventListener("error", (e) => reportError("未捕获的错误", e.error ?? e.message));
    self.addEventListener("unhandledrejection", (e) => reportError("未处理的 Promise 拒绝", e.reason));

    // 入口模块：等它顶层代码跑完（登记都发生在这一步）再挂面板
    const url = URL.createObjectURL(new Blob([init.source], { type: "text/javascript" }));
    try {
      await import(url);
    } catch (e) {
      reportError("入口模块执行失败", e);
    } finally {
      URL.revokeObjectURL(url);
    }
    send({ kind: "loaded" });
    if (init.mount) {
      const handler = registrations.get(`panel:${init.mount.panel}`);
      if (!handler) {
        reportError("入口模块没有登记这个面板", `清单里声明了 contributes.panels 里的 ${init.mount.panel}，运行时却没有 xvdata.registerPanel("${init.mount.panel}", …)`);
        return;
      }
      try {
        handler(init.mount);
      } catch (e) {
        reportError(`面板 ${init.mount.panel} 挂载失败`, e);
      }
    }
  };

  addEventListener("message", (ev) => {
    if (ev.source !== parent) return; // 只听宿主的（嵌进来的第三方内容发的不算）
    const d = ev.data;
    if (!d || typeof d !== "object" || d.xv !== 3) return;
    if (d.kind === "init") boot(d).catch((e) => reportError("沙箱启动失败", e));
    else onMessage(d);
  });
  send({ kind: "ready" });
})();
