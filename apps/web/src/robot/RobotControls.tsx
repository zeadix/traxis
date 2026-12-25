import {useRef} from "react";
import type {ChannelLike} from "../panels/registry";
import {Button} from "../ui/Button";
import {TopicSelect} from "../ui/TopicSelect";
import {t} from "../i18n";
import {isDescription, isJoint, type Robot} from "./useRobot";
import type {RobotMode} from "./kinematics";

export function RobotControls({robot,channels,close}: {robot:Robot;channels:ChannelLike[];close:()=>void}) {
  const file = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const {settings,session,model} = robot;
  const choose = (input: HTMLInputElement) => {
    if (input.files?.length) void session.open([...input.files].filter(f=>input!==folder.current || /\.(stl|dae|glb)$/i.test(f.name)));
    input.value="";
  };
  return <aside className="xv-cloud-tools xv-robot-tools" aria-label={t("scene3d.robotModel")}>
    <header>
      <strong>{t("scene3d.robotModel")}</strong>
      <Button size="sm" variant="ghost" icon="close" aria-label={t("scene3d.robotClose")} onClick={close}/>
    </header>
    <section>
      <span role="status">{model ? t("scene3d.robotStatus",{name:model.name || "URDF", count:model.links.length})
        : settings.source==="off" ? t("panel.imageOff") : t("scene3d.robotEmpty")}</span>
      <label>{t("scene3d.robotSource")}
        <TopicSelect className="xv-select" aria-label={t("scene3d.robotSource")} data-robot-description
          value={settings.source} onChange={e=>{
            session.fileEpoch++;
            const id=e.target.value;
            session.set({source:id==="auto"||id==="off"||id==="local"?id:Number(id),selectedJoint:"", tip:""});
          }}>
          <option value="auto">{t("scene3d.robotAuto")}</option>
          <option value="off">{t("panel.imageOff")}</option>
          {settings.local.model && <option value="local">{t("scene3d.robotLocal")}</option>}
          {channels.filter(c=>isDescription(c) || /\/String$/i.test(c.schemaName ?? "") || c.encoding==="json")
            .map(c=><option key={c.id} value={c.id}>{c.topic}</option>)}
        </TopicSelect>
      </label>
      <div className="xv-scene-actions">
        <Button size="sm" icon="folder-open" onClick={()=>file.current?.click()}>{t("scene3d.robotLoad")}</Button>
        <Button size="sm" onClick={()=>folder.current?.click()}>{t("scene3d.robotFolder")}</Button>
        <input hidden ref={file} data-robot-file type="file" multiple accept=".urdf,.stl,.dae,.glb" onChange={e=>choose(e.target)}/>
        <input hidden ref={folder} data-robot-folder type="file" multiple {...{webkitdirectory:""}} onChange={e=>choose(e.target)}/>
        <Button size="sm" icon="eraser" title={t("scene3d.robotClear")} aria-label={t("scene3d.robotClear")}
          disabled={!settings.local.model && !settings.local.error && !settings.files.length}
          onClick={()=>{
            session.fileEpoch++;
            session.set({local:{model:null,error:""},source:"auto",files:[],selectedJoint:"",tip:"",prefix:""});
          }} />
      </div>
      <small>{t("scene3d.robotHelp")}</small>
      <label>{t("scene3d.robotPath")}
        <input className="xv-input" placeholder="assets" defaultValue={settings.prefix}
          onKeyDown={e=>{if (e.key==="Enter") e.currentTarget.blur();}}
          onBlur={e=>session.set({prefix:e.target.value.trim().replace(/\/+$/,"")})}/>
      </label>
    </section>
    <section>
      <label>{t("scene3d.robotMotion")}
        <select className="xv-select" data-robot-mode value={settings.mode} onChange={e=>session.set({mode:e.target.value as RobotMode})}>
          <option value="auto">{t("scene3d.robotPrefer")}</option>
          <option value="tf">{t("scene3d.robotOnlyTf")}</option>
          <option value="fk">{t("scene3d.robotFk")}</option>
        </select>
      </label>
      <label>{t("scene3d.robotJoint")}
        <TopicSelect className="xv-select" aria-label={t("scene3d.robotJoint")} data-robot-joints
          value={settings.jointId ?? ""} onChange={e=>session.set({jointId:e.target.value ? Number(e.target.value) : null})}>
          <option value="">{t("scene3d.robotChoose")}</option>
          {channels.filter(c=>isJoint(c) || c.encoding==="json").map(c=><option key={c.id} value={c.id}>{c.topic}</option>)}
        </TopicSelect>
      </label>
      <label>{t("scene3d.robotTip")}
        <select className="xv-select" data-robot-tip disabled={!model} value={settings.tip} onChange={e=>session.set({tip:e.target.value})}>
          <option value="">{t("scene3d.robotChoose")}</option>
          {model?.links.map(link=><option key={link.name} value={link.name}>{link.name}</option>)}
        </select>
      </label>
      <label>{t("scene3d.robotGoal")}
        <TopicSelect className="xv-select" aria-label={t("scene3d.robotGoal")} data-robot-goal value={settings.goalId}
          onChange={e=>{const id=e.target.value;session.set({goalId:id==="auto"||id==="off"?id:Number(id)});}}>
          <option value="auto">{t("scene3d.robotChoose")}</option>
          <option value="off">{t("panel.imageOff")}</option>
          {channels.filter(c=>/\/Pose(Stamped)?$/i.test(c.schemaName??"") || c.encoding==="json")
            .map(c=><option key={c.id} value={c.id}>{c.topic}</option>)}
        </TopicSelect>
      </label>
      <label>{t("scene3d.robotTrail")}
        <input type="checkbox" disabled={!model} checked={settings.trail} onChange={e=>session.set({trail:e.target.checked})}/>
      </label>
      <small>{t("scene3d.robotGoalHint")}</small>
      <span>{t("scene3d.robotSelected",{name:robot.selectedJoint || t("scene3d.robotNone")})}</span>
    </section>
  </aside>;
}
