import { t } from "./i18n";
import { useState, useEffect } from "react";
import { Button } from "./ui/Button";

export interface ConfigWindowProps {
  storageKey?: string;
  projectName?: string;
  webgpu: boolean;
  onResetInner: () => void;
}

export function ConfigWindow(p: ConfigWindowProps) {
  const [status, setStatus] = useState<"idle" | "ok" | "error">("idle");
  const [backends, setBackends] = useState("");
  useEffect(() => {
    const update = () => {
      const nodes = document.querySelectorAll<HTMLElement>("[data-scene-backend]");
      setBackends(Array.from(nodes,n=>n.dataset.sceneBackend==="2d"?"Canvas2D":n.dataset.sceneBackend).filter(Boolean).join(" · "));
    };
    update();
    const observer = new MutationObserver(records => {
      if (records.some(r=>r.type==="attributes" || [...r.addedNodes,...r.removedNodes].some(n=>n instanceof Element &&
          (n.hasAttribute("data-scene-backend") || n.querySelector("[data-scene-backend]"))))) update();
    });
    observer.observe(document.body,{subtree:true,attributes:true,attributeFilter:["data-scene-backend"],childList:true});
    return ()=>observer.disconnect();
  },[]);
  return <div className="xv-preferences">
    <section><h3>{t("desk.prefs")}</h3>
      <div>{t("desk.gpu")}<b>{t(p.webgpu?"desk.yes":"desk.no")}</b></div>
      <div>{t("desk.backend")}<b data-backend-summary>{backends || t("desk.inactive")}</b></div>
      {p.projectName && <div>{t("layouts.pkgLabel")}<b>{p.projectName}</b></div>}
    </section>
    <section><h3>{t("desk.layoutData")}</h3>
      <Button onClick={p.onResetInner}>{t("panel.resetCmd")}</Button>
      {p.storageKey && <Button onClick={()=>{
        if (!window.confirm(t("desk.confirm"))) return;
        try {
          localStorage.removeItem("xv-layout:"+p.storageKey);
          setStatus("ok");
        } catch { setStatus("error"); }
      }}>{t("desk.clear")}</Button>}
      {status!=="idle" && <span role="status">{t(status==="ok"?"layouts.cacheCleared":"desk.clearFail")}</span>}
    </section>
  </div>;
}
