import { useLayoutEffect, useRef } from "react";
import { t } from "../i18n";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { demos, type DemoId } from "./projects";
import { useDevices } from "../pro/context";
import { useTelemetryMoment } from "./Selection";
import "./demo.css";
export { LayoutDock as DemoDock } from "../layout/LayoutDock";

export const humanMoments = [[2,"pro.support"],[2.5,"pro.right"],[3.5,"pro.left"]] as const;
export function DemoMoments({project, seconds, jump,children}: {
  children?:React.ReactNode;
  project: DemoId|"humanoid"; seconds: number; jump: (time: number) => void;
}) {
  const select = useTelemetryMoment();
  const {choose}=useDevices();
  const moments=project==="humanoid"?humanMoments:demos[project].moments;
  return <section className="xv-demo-moments" aria-label={t("demo.moments")}>
    <strong><Icon name="target"/>{t("demo.moments")}</strong>
    {moments.map(([at, key], index) =>
      <Button key={key} size="sm" variant="ghost" data-moment={index}
        aria-pressed={Math.abs(at - seconds) < 0.25}
        onClick={() => { select(index);
          if(project==="quadruped"&&index===1)choose("/quadruped","RR");
          if(project==="quad-load")choose("/quad-load",index===1?"FL":"");
          if(project==="biped")choose("/biped",["","L","R"][index]);
          if(project==="hexapod"&&index===1)choose("/hexapod","ML");
          if(project==="humanoid")choose("/",["","R","L"][index]);
          jump(at); }}>
        <time>00:{at.toFixed(2).padStart(5,"0")}</time>
        {t(key)}
      </Button>)}
    {children}
  </section>;
}

export function SavePrompt({name, cancel, discard, save}: {
  name: string; cancel: () => void; discard: () => void; save: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-labelledby="xv-demo-save-question" className="xv-demo-prompt" onCancel={cancel}>
    <h3 id="xv-demo-save-question">{t("demo.confirm", {name})}</h3>
    <footer>
      <Button onClick={cancel}>{t("demo.cancel")}</Button>
      <Button data-demo-discard="" onClick={discard}>{t("demo.discard")}</Button>
      <Button data-demo-save="" variant="primary" onClick={save}>{t("demo.save")}</Button>
    </footer>
  </dialog>;
}
