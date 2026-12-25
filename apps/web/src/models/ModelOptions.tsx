import {useId, type ReactNode} from "react";
import {themeColor} from "../theme";
import {Button} from "../ui/Button";
import {Icon, type IconName} from "../ui/Icon";
import {TopicSelect} from "../ui/TopicSelect";
import {jointNames} from "./builtins";
import {label,type Label} from "./controlText";
import {modelMessage} from "./modelText";
import type {ModelBinding,ModelSpec,Triple} from "./types";

export type ModelTopics={frames:string[];poseTopics:string[];sceneTopics:string[];jointNames:string[];jointTopics:string[]};
type Edit={b:ModelBinding;change:(patch:Partial<ModelBinding>)=>void};

function Fold({kind,icon,children,open=false}:{kind:Label;icon:IconName;children:ReactNode;open?:boolean}){
  return <details className="xv-model-fold" data-model-options={kind} open={open}>
    <summary><Icon name={icon} size={14}/>{label(kind)}<Icon name="chevron-right" size={12}/></summary>
    <div>{children}</div>
  </details>;
}

function Topic({kind,names,value,update}:{kind:"frame"|"pose"|"scene"|"jointTopic";names:string[];value?:string;update:(v?:string)=>void}) {
  return <label>{label(kind)}
    <TopicSelect className="xv-select" aria-label={label(kind)} value={value||""}
      data-model-frame={kind==="frame"?"":undefined} data-model-pose={kind==="pose"?"":undefined}
      data-model-scene={kind==="scene"?"":undefined} data-model-joint-topic={kind==="jointTopic"?"":undefined}
      onChange={e=>update(e.target.value||undefined)}>
      <option value="">{label(kind==="jointTopic"?"auto":"none")}</option>
      {value && !names.includes(value) && <option value={value}>{value}</option>}
      {Array.from(new Set(names)).map(name=><option key={name} value={name}>{name}</option>)}
    </TopicSelect>
  </label>;
}

export function EntityTarget({b,change,topics}:Edit & {topics:string[]}) {
  return <>
    <Topic kind="scene" names={topics} value={b.topic} update={topic=>change({topic})}/>
    <label>{label("entityId")}<input data-model-entity="" className="xv-input" maxLength={512}
      value={b.entity??""} onChange={e=>change({entity:e.target.value})}/></label>
    <label>{label("slot")}<input data-model-slot="" className="xv-input" type="number" min={0}
      value={Number.isNaN(b.slot)?"":b.slot??0} onChange={e=>change({slot:e.target.valueAsNumber})}/></label>
  </>;
}

function Axes({b,change,kind,base=[0,0,0]}:Edit & {kind:"size"|"rotation"|"offset";base?:Triple}) {
  const values=b[kind]??base;
  return <div className="xv-model-axis">
    <span>{label(kind)}</span>
    <Button size="sm" variant="ghost" icon="undo" title={label("restore")+" · "+label(kind)}
      disabled={!b[kind]} onClick={()=>change({[kind]:undefined})}/>
    <div>{["X","Y","Z"].map((axis,index)=><label key={axis}>{axis}
      <input type="number" className="xv-input" aria-label={label(kind)+" · "+axis}
        step={kind==="rotation"?1:"any"} min={kind==="size"?.0001:-100000} max={100000}
        data-model-axis={kind+"-"+axis} value={Number.isFinite(values[index])?values[index]:""} onChange={e=>{
          const next:Triple=[...values];
          next[index]=e.target.valueAsNumber;
          change({[kind]:next});
        }}/>
    </label>)}</div>
  </div>;
}

export function ModelOptions({b,change,spec,topics}:Edit & {spec:ModelSpec;topics:ModelTopics}){
  const joints=spec.joints ?? jointNames(spec.shape);
  const id=useId();
  const articulated=["arm","quadruped","humanoid"].includes(spec.shape);
  const opacity=b.opacity??1;
  return <>
    {b.target!=="entity" &&
      <Fold kind="binding" icon="frames" open={b.target==="extra"}>
        <Topic kind="frame" names={topics.frames} value={b.frame} update={frame=>change({frame,poseTopic:undefined})}/>
        <Topic kind="pose" names={topics.poseTopics} value={b.poseTopic} update={poseTopic=>change({poseTopic,frame:undefined})}/>
      </Fold>}
    {joints.length>0 && <Fold kind="joints" icon="link" open={articulated}>
      <label>{label("staticPose")}
        <input data-model-static="" type="checkbox" checked={!!b.staticPose} onChange={e=>change({staticPose:e.target.checked})}/>
      </label>
      {b.staticPose && <small role="status">{modelMessage("staticPose")}</small>}
      <fieldset disabled={b.staticPose}>
        <Topic kind="jointTopic" names={topics.jointTopics} value={b.jointTopic} update={jointTopic=>change({jointTopic})}/>
        <small>{label("jointHelp")}</small>
        <datalist id={id}>{Array.from(new Set(topics.jointNames)).map(name=><option key={name} value={name}/>)}</datalist>
        {joints.map(name=><label key={name} className="xv-model-map">
          <span title={name}>{name}</span>
          <input className="xv-input" autoComplete="off" data-model-map={name} placeholder={name}
            maxLength={512} list={id} value={b.jointMap?.[name]??""} onChange={e=>{
              const jointMap={...b.jointMap};
              if(e.target.value)jointMap[name]=e.target.value;
              else delete jointMap[name];
              change({jointMap});
            }}/>
        </label>)}
      </fieldset>
    </Fold>}
    <Fold kind="dimensions" icon="ruler">
      <Axes kind="size" b={b} change={change} base={spec.size}/>
      <Axes kind="offset" b={b} change={change}/>
      <Axes kind="rotation" b={b} change={change}/>
    </Fold>
    <Fold kind="appearance" icon="sliders">
      <label>{label("style")}
        <select data-model-style="" className="xv-select" value={b.style??"solid"}
          onChange={e=>change({style:e.target.value==="wire"?"wire":"solid"})}>
          <option value="solid">{label("solid")}</option><option value="wire">{label("wire")}</option>
        </select>
      </label>
      <div className="xv-model-line">
        <label>{label("color")}
          <input type="color" data-model-color="" value={b.color??spec.color??themeColor("--xv-accent")}
            onChange={e=>change({color:e.target.value})}/>
        </label>
        <Button size="sm" variant="ghost" icon="undo" title={label("restore")+" · "+label("color")}
          disabled={!b.color} onClick={()=>change({color:undefined})}/>
      </div>
      <label>{label("opacity")}
        <input type="range" data-model-opacity="" value={Math.round(opacity*100)} min={0} max={100}
          onChange={e=>change({opacity:e.target.valueAsNumber/100})}/><output>{Math.round(opacity*100)}%</output>
      </label>
      <label>{label("shadow")}<input type="checkbox" data-model-shadow="" checked={!!b.shadow} onChange={e=>change({shadow:e.target.checked})}/></label>
    </Fold>
  </>;
}
