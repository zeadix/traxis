/**
 * 扩展面板的宿主组件（X1.2）：给一个面板实例开一个沙箱 iframe，放到自己的容器里。
 *
 * 一个实例一个沙箱（面板要出自己的 DOM，一个 iframe 只能显示在一个地方）；扩展的入口模块在
 * 每个沙箱里各跑一份，所以面板实例之间、面板与后台贡献之间不共享模块级状态。
 * 扩展出错只影响这个面板（容器里显示错误），不会波及主界面。
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { t } from "../i18n";
import { Sandbox, sandboxDocumentUrl } from "./host";
import { preferences,extensionSettings, getExt, noteExtError, subscribeExt } from "./manager";
import { splitExtType } from "./manifest";

export interface SandboxPanelProps {
  /** `<扩展名>/<type>` */
  extType: string;
  /** 面板实例 id（窗口 id） */
  instance: string;
  settings?:Record<string,unknown>;
}

type Phase = { state: "loading" } | { state: "ready" } | { state: "error"; message: string } | { state: "missing"; what: string };

export function SandboxPanel({ extType, instance,settings }: SandboxPanelProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [phase, setPhase] = useState<Phase>({ state: "loading" });
  const [reloadKey, setReloadKey] = useState(0);
  // 扩展是后来装上的（布局依赖的一键安装、扩展视图里的安装）：装上就重试。
  // 快照只看「这个扩展」的落盘状态（版本 / 启停 / 安装时间）：出错通知也会 notify，
  // 面板若跟着重挂就成无限循环（挂载失败 → 错误 → notify → 重挂 → 再失败…）
  const sandbox=useRef<Sandbox|null>(null);
  const extName = splitExtType(extType)?.ext ?? "";
  const peers=preferences(extName).peers??"";
  useEffect(()=>{if(sandbox.current)sandbox.current.peers=peers;},[peers]);
  const state=JSON.stringify(extensionSettings(extName,splitExtType(extType)?.type,settings));
  const initial=useRef(state);
  initial.current=state;
  useEffect(()=>{sandbox.current?.emit("settings",JSON.parse(state));},[state]);
  const extState = useSyncExternalStore(
    subscribeExt,
    () => {
      const e = getExt(extName);
      return e ? `${e.installedAt}:${e.disabled}:${e.manifest.version}` : "missing";
    },
    () => "missing",
  );

  useEffect(() => {
    const host = hostRef.current;
    const parts = splitExtType(extType);
    if (!host || !parts) {
      setPhase({ state: "missing", what: extType });
      return;
    }
    const installed = getExt(parts.ext);
    const def = installed?.manifest.contributes.panels?.find((p) => p.type === parts.type);
    if (!installed || installed.disabled || !def) {
      setPhase({ state: "missing", what: `${parts.ext}/${parts.type}` });
      return;
    }
    let disposed = false;
    setPhase({ state: "loading" });
    const sb = new Sandbox(
      { manifest: installed.manifest, source: installed.source, mount: { panel: parts.type, instance,settings:JSON.parse(initial.current) } },
      {
        onError: (message) => {
          noteExtError(installed.manifest.name, message);
          if (!disposed) setPhase({ state: "error", message });
        },
      },
    );
    // 背景交给容器（.xv-ext-sandbox 是 --xv-bg）；沙箱文档自己的 body 也是透明背景
    sb.iframe.style.cssText = "width:100%;height:100%;border:0;display:block;background:inherit";
    sb.peers=preferences(extName).peers??"";
    sandbox.current=sb;
    host.appendChild(sb.iframe);
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r && r.width > 0 && r.height > 0) sb.emit("resize", { width: Math.round(r.width), height: Math.round(r.height) });
    });
    ro.observe(host);
    sb.ready.then(
      () => {
        if (!disposed) setPhase((p) => (p.state === "loading" ? { state: "ready" } : p));
      },
      () => {
        if (!disposed) setPhase({ state: "error", message: t("ext.sandbox.loadFail") });
      },
    );
    return () => {
      disposed = true;
      ro.disconnect();
      sandbox.current=null;
      sb.dispose();
    };
    // 扩展重装 / 启用时 extType 不变但内容变了：靠 reloadKey 与 extState 重开
  }, [extType, instance, reloadKey, extState]);

  let overlay: React.ReactNode = null;
  if (phase.state === "loading") overlay = <div className="xv-panel-placeholder">{t("ext.sandbox.loading")}</div>;
  else if (phase.state === "error") {
    overlay = (
      <div className="xv-ext-error" role="alert">
        <div>{t("ext.sandbox.error", { ext: extType })}</div>
        <pre>{phase.message}</pre>
        <div className="xv-ext-error__actions">
          <button type="button" className="xv-btn" onClick={() => setReloadKey((k) => k + 1)}>
            {t("ext.sandbox.reload")}
          </button>
        </div>
      </div>
    );
  } else if (phase.state === "missing") overlay = <div className="xv-panel-placeholder">{t("ext.sandbox.missing", { type: phase.what })}</div>;

  return (
    <div ref={hostRef} data-ext-sandbox={extType} data-ext-phase={phase.state} className="xv-ext-sandbox" data-sandbox-doc={sandboxDocumentUrl()}>
      {overlay}
    </div>
  );
}
