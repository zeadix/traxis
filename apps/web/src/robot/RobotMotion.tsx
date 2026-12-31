import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getLang } from "../i18n";
import { useDevices } from "../pro/context";
import { scope } from "../pro/signals";
import { jointLoad, limbGroups, limbId, limbSide } from "../pro/robot/limbs";
import { labels as robotLabels, percent } from "../pro/robot/ui";
import "../pro/robot/limbs.css";
import { Button } from "../ui/Button";
import { TopicSelect } from "../ui/TopicSelect";
import { poses } from "./kinematics";
import { jointDiagram } from "./jointDiagram";
import { isJointFeedback } from "./robotSignals";
import { useRobot, type Robot } from "./useRobot";
import { angleError, atOrBefore, commandAgeNs, display, distance, jointSide, jointValues, list, pose,
  radToDeg, rotationQuat, rpy, sameFrame, str, valid, violations, type Joint, type Metric,
  type Pose, type Sample, type Vec } from "./robotData";
import { useHistory, useInput, word, type Main, type Input, type Label } from "./robotRead";
import { Bar, Binding, Choices, Measures, Notice, color, fmtVec, metric } from "./RobotUi";

const units = ["position","velocity","effort"] as const;
type Mode = "actual"|"target"|"error";
const modes = ["actual","target","error"] as const;
const sides = ["all","left","right","other"] as const;
const planes = ["XY","XZ","YZ"] as const;
const span = (n:unknown) => n===10 || n===2 ? n : 5;

function HistorySpan({p}:{p: Main}) {
  return <select aria-label={word("history")} className="xv-select"
    value={span(p.win.settings?.seconds)} onChange={e=>p.set("seconds",Number(e.target.value))}>
    {[2,5,10].map(n=><option key={n} value={n}>{n} s</option>)}
  </select>;
}
function aligned(actual: number|undefined, command: number|undefined) {
  return actual!=null && command!=null && actual>=command && actual-command<=commandAgeNs;
}
function select(robot:Robot, channel:Input, name:string) {
  if (channel.channel && robot.settings.jointId!==channel.channel.id) robot.session.set({jointId:channel.channel.id});
  robot.selectJoint(name);
}

function JointFigure({robot,rows,body}:{robot:Robot;rows:Map<string,Joint>;body:boolean}) {
  const {model,selectedJoint}=robot;
  const drawing=useMemo(()=>model && jointDiagram(model,rows,body),[model,rows,body]);
  if (!drawing) return <div className="rb-rig">{word("incompleteJoints")}</div>;
  const {pieces,pivots,viewBox,radius,missing}=drawing;
  return <div className="rb-rig">
    <svg data-joint-diagram={body?"body":"arm"} viewBox={viewBox} role="img"
      aria-label={word("joints")+" · "+word("actual")+" · "+model?.name}>
      {pieces.map(({outline,tone,link,joint},index)=>
        <path key={index} data-tone={tone} data-active={!!joint&&joint===selectedJoint} d={outline}>
          <title>{link}</title>
        </path>)}
      {pivots.map(({x,y,joint})=><g key={joint} transform={"translate("+x+" "+y+")"}
        data-joint-pivot={joint} data-active={joint===selectedJoint}>
        <title>{joint}</title>
        <circle r={radius*(joint===selectedJoint?1.6:1)}/>
        <circle r={radius*.54}/>
      </g>)}
    </svg>
    {missing && <small>{word("incompleteJoints")}</small>}
  </div>;
}

export function JointPanel(p:Main) {
  const {input,ds,timeNs,channels,win,set}=p;
  const robot=useRobot(ds,channels,timeNs);
  const command=useInput(p,"jointCommand","commandChannel",input.channel,input.ns);
  const linked=aligned(input.ns,command.ns);
  // An unmatched desired-only command cannot drive the feedback diagram.
  const rows=useMemo(()=>jointValues(input.value.desired != null && input.value.actual == null
    ? {...input.value,desired:undefined} : input.value),[input.value]);
  const commands=useMemo(()=>jointValues(command.value),[command.value]);
  const specs=useMemo(()=>new Map(robot.model?.joints.map(j=>[j.name,j])),[robot.model]);
  const [query,search]=useState("");
  const side=sides.find(s=>win.settings?.group===s) ?? "all";
  // Keep controls mounted across sparse misses, but never carry numeric data forward.
  const [known,remember]=useState(()=>({ds,id:input.id,names:Array.from(rows.keys())}));
  if (known.ds!==ds || known.id!==input.id) remember({ds,id:input.id,names:Array.from(rows.keys())});
  else if (rows.size) {
    const old=new Set(known.names);
    const extra=Array.from(rows.keys()).filter(name=>!old.has(name));
    if (extra.length) remember({ds,id:input.id,names:old.size+extra.length<=1024
      ? [...known.names,...extra] : Array.from(rows.keys())});
  }
  const labels=useMemo(()=>known.names.filter(name=>{
    const limb=limbId(name);
    return (side==="all" || (limb==="other"?jointSide(name):limbSide(limb))===side) &&
      name.toLowerCase().includes(query.trim().toLowerCase());
  }),[known,query,side]);
  const plot=win.type==="jointplot";
  const diagram=win.settings?.jointDiagram;
  // Limit the secondary SVG view to primitive-based, reasonably sized models.
  // The full feedback table remains usable for mesh robots and larger rigs.
  const rig=useMemo(()=>!plot && (diagram==="arm" || diagram==="body") &&
    robot.model && robot.model.joints.length<=128 &&
    robot.model.links.some(link=>link.visuals.some(v=>v.type!=="mesh")) &&
    robot.model.links.reduce((count,link)=>count+link.visuals.length,0)<=256,[robot.model,diagram,plot]);
  const l=robotLabels(getLang()!=="zh");
  const groups=useMemo(()=>limbGroups(labels),[labels]);
  const grouped=groups.size>1;
  const collapsed=list(win.settings?.collapsedLimbs).filter((id): id is string=>typeof id==="string");
  const {active,choose}=useDevices();
  const device=input.channel ? scope(input.channel) : "";
  const focused=device ? active[device] : undefined;
  const selected=focused && rows.has(focused) ? limbId(focused) : focused;
  const table=useRef<HTMLTableElement>(null);
  const lastFocus=useRef("");
  const focusJoint=(name:string)=>{
    select(robot,input,name);
    const limb=limbId(name);
    if (device) choose(device,limb==="other" || limb==="body" ? name : limb);
  };
  // Respond once to deliberate limb selection, never to a playback tick.
  useEffect(()=>{
    if (!focused || !device) { lastFocus.current=""; return; }
    const token=JSON.stringify([device,focused]);
    if (lastFocus.current===token || plot || !rows.size) return;
    const group=Array.from(groups).find(([id])=>id===selected);
    if (!group) return;
    const [limb,joints]=group;
    const name=joints.find(n=>n===focused) ?? joints.find(n=>n===robot.selectedJoint) ??
      joints.find(n=>/ankle|knee/i.test(n)) ?? joints[0];
    if (!rows.has(name)) return;
    lastFocus.current=token;
    if (collapsed.includes(limb)) set("collapsedLimbs",collapsed.filter(id=>id!==limb));
    // Following a limb highlights the joint without overriding the layout’s joint source.
    if (robot.selectedJoint!==name) robot.selectJoint(name);
    const target=Array.from(table.current?.tBodies??[]).find(body=>body.dataset.limb===limb);
    if (target) target.scrollIntoView({block:"nearest",inline:"nearest"});
  },[device,focused,selected,plot,groups,rows,collapsed,set,robot,input]);
  const issue = !input.issue && !rows.size ? word("invalid") :
    command.channel && !linked && !input.issue ? word("delayed") : "";
  return <>
    {(!plot || p.expanded) && <Bar>
      <Binding input={command} set={set} label="target"/>
      <select className="xv-select" value={side} onChange={e=>set("group",e.target.value)} aria-label={word("group")}>
        {sides.map(s=><option key={s} value={s}>{word(s)}</option>)}
      </select>
      <input type="search" className="xv-input" aria-label={word("search")} placeholder={word("search")}
        value={query} onChange={e=>search(e.target.value)}/>
    </Bar>}
    {plot ? <JointHistory p={p} command={command} robot={robot} names={labels} focusJoint={focusJoint}/> :
      <div className="rb-joint-body">
      {rig && <JointFigure robot={robot} body={diagram==="body"} rows={rows}/>}
      <div className="rb-scroll">
        <table className="rb-joints" ref={table}>
          <thead><tr>
            <th>{word("joint")}</th><th>{word("position")}</th>
            <th title={word("align")}>{word("target")}</th><th title={word("align")}>Δ {word("position")}</th>
            <th>{word("effort")}</th><th title={l("loadLimit")}>{l("loadRatio")}</th>
            <th>{word("velocity")}</th><th>{word("limit")}</th><th>{word("status")}</th>
          </tr></thead>
          {Array.from(groups,([limb,joints])=>{
            const closed=grouped && collapsed.includes(limb);
            return <tbody key={limb} data-limb={limb} data-active={selected===limb}>
              {grouped && <tr className="rb-limb"><td colSpan={9}>
                <Button size="sm" variant="ghost" icon={closed?"chevron-right":"chevron-down"}
                  aria-expanded={!closed} active={selected===limb}
                  onClick={()=>set("collapsedLimbs",closed?collapsed.filter(id=>id!==limb):[...collapsed,limb])}>
                  {l(limb==="R"?"rightLeg":limb)} <small>{joints.length}</small>
                </Button>
              </td></tr>}
              {!closed && joints.map(name=>{
                const spec=specs.get(name), limit=spec?.limit;
                const j=rows.get(name);
                const flags=j ? violations(j,limit) : [];
                const load=jointLoad(j?.effort,limit?.effort);
                const unit=spec?.type==="prismatic" ? "m" : spec ? "rad" : "";
                const hasRange=valid(limit?.lower) && valid(limit.upper) && limit.upper>limit.lower;
                const target=linked ? commands.get(name)?.position : undefined;
                const delta=valid(j?.position) && valid(target) ? j.position-target : undefined;
                const hasLimit = !!limit && ((valid(j?.position) && (valid(limit.lower)||valid(limit.upper))) ||
                  (valid(j?.velocity) && valid(limit.velocity)) || (valid(j?.effort) && valid(limit.effort)));
                return <tr key={name} aria-selected={robot.selectedJoint===name} data-violation={flags.length>0}>
                  <td><Button size="sm" variant="ghost" disabled={!units.some(k=>valid(j?.[k]))} active={robot.selectedJoint===name}
                    aria-pressed={robot.selectedJoint===name} onClick={()=>focusJoint(name)}>{name}</Button></td>
                  <td data-exceeded={flags.includes("position")}>{display(j?.position)}</td>
                  <td>{display(target)}</td><td>{display(delta)}</td>
                  <td data-exceeded={flags.includes("effort")}>{display(j?.effort)}</td>
                  <td className="rb-load" data-exceeded={flags.includes("effort")}>
                    {load!=null && <meter min={0} max={1} value={load} aria-label={name+" "+l("loadRatio")}/>}
                    {percent(load)}</td>
                  <td data-exceeded={flags.includes("velocity")}>{display(j?.velocity)}</td>
                  <td>{hasRange && valid(j?.position) && <meter min={limit!.lower} max={limit!.upper}
                    value={j.position} aria-label={name+" "+word("limit")}/>}
                    {hasRange ? display(limit?.lower,2)+"…"+display(limit?.upper,2)+" "+unit : "—"}</td>
                  <td data-exceeded={!!flags.length}>{flags.length ? word("over")+" · "+flags.map(word).join(" / ") :
                    hasLimit ? word("ok") : "—"}</td>
                </tr>;
              })}</tbody>;
          })}
        </table>
      </div>
      </div>}
    {plot ? <Notice>{issue}</Notice> :
      <small className="rb-explain" data-warning={!!issue}>{issue || word("units")}</small>}
  </>;
}

type JointMap = Map<string, Joint>;
function JointHistory({p,command,robot,names,focusJoint}:{p:Main;command:Input;robot:Robot;names:string[];focusJoint:(name:string)=>void}) {
  const {win,timeNs,input,set,seek}=p;
  const metricName:Metric=units.find(k=>k===win.settings?.metric) ?? "position";
  const mode:Mode=modes.find(k=>k===win.settings?.comparison) ?? "actual";
  const seconds=span(win.settings?.seconds);
  const actual=useHistory(p,input,seconds,jointValues);
  const target=useHistory(p,command,seconds+.1,jointValues);
  const from=Math.max(p.t0,timeNs-seconds*1e9);
  const duration=Math.max(1,timeNs-from);
  const custom=Array.isArray(win.settings?.jointNames);
  const wanted=list(win.settings?.jointNames);
  const selection=names.filter(n=>custom ? wanted.includes(n) :
    !robot.selectedJoint || !names.includes(robot.selectedJoint) || n===robot.selectedJoint);
  const source=mode==="target" ? target.samples : actual.samples;
  const series=useMemo(()=>{
    const points=source.map(({ns,value}:Sample<JointMap>)=>{
      const other=mode==="error" ? atOrBefore(target.samples,ns) : undefined;
      return selection.map(name=>{
        const v=value.get(name)?.[metricName], cmp=other?.get(name)?.[metricName];
        return mode==="error" ? valid(v)&&valid(cmp) ? v-cmp : undefined : v;
      });
    });
    let low=Infinity, high=-Infinity;
    for (const values of points) for (const x of values) if (valid(x)) { low=Math.min(low,x); high=Math.max(high,x); }
    const floor=low===high ? low-1 : low;
    const range=low===high ? 2 : high-low;
    const lines=selection.map((name,index)=>{
      let d="",contiguous=false;
      for (let i=0;i<source.length;i++) {
        const y=points[i][index];
        if (!valid(y) || source[i].ns<from) { contiguous=false; continue; }
        const x=(source[i].ns-from)/duration*500;
        d+=(contiguous ? "L" : "M")+x.toFixed(2)+","+(123-116*(y-floor)/range).toFixed(2);
        contiguous=true;
      }
      return {name,d};
    });
    return {lines,low,high};
  },[mode,source,selection,metricName,target.samples,from,duration]);
  const seekAt=(fraction:number)=>seek?.(Math.round(from+Math.max(0,Math.min(1,fraction))*duration));
  return <>
    <Bar>
      <Choices label="signal" options={units.map(k=>[k,word(k)])} current={metricName} change={v=>set("metric",v)}/>
      <select className="xv-select" aria-label={word("signal")} title={word("align")} value={mode}
        onChange={e=>set("comparison",e.target.value)}>
        {modes.map(k=><option key={k} value={k} disabled={k!=="actual" && !command.channel}>{word(k)}</option>)}
      </select>
      <HistorySpan p={p}/>
    <div className="rb-legend" role="group" aria-label={word("jointMask")}>
      <Button size="sm" active={selection.length===names.length} disabled={!names.length}
        onClick={()=>{set("jointNames",null);robot.selectJoint("");}}>{word("all")}</Button>
      {names.map((name,i)=>{
        const active=selection.includes(name);
        return <Button key={name} size="sm" active={active} aria-pressed={active} disabled={!!input.issue}
          onClick={()=>{
            const next=active ? selection.filter(n=>n!==name) : [...selection,name];
            set("jointNames",next);
            if (next.length===1) focusJoint(next[0]);
          }}>
          <span className={i>=8 ? "rb-key rb-dashed" : "rb-key"} style={{borderColor:color(i)}}/>{name}
        </Button>;
      })}
    </div>
    </Bar>
    <div className="rb-graph" title={mode==="error" ? word("align") : word("units")}>
      <svg viewBox="0 0 500 130" preserveAspectRatio="none" role="slider"
        aria-label={word("series")+" · "+word("timeline")} tabIndex={seek && source.length ? 0 : -1}
        aria-disabled={!seek || !source.length} aria-valuemin={0} aria-valuemax={(p.t1-p.t0)/1e9}
        aria-valuenow={(timeNs-p.t0)/1e9} aria-valuetext={display((timeNs-p.t0)/1e9)+" s"}
        onKeyDown={e=>{
          if (!seek || !source.length || (e.key!=="ArrowLeft" && e.key!=="ArrowRight")) return;
          e.preventDefault();e.stopPropagation();
          seek(Math.max(p.t0,Math.min(p.t1,timeNs+(e.key==="ArrowLeft"?-1e8:1e8))));
        }}
        onClick={e=>{const box=e.currentTarget.getBoundingClientRect();if (box.width && source.length) seekAt((e.clientX-box.left)/box.width);}}>
        <path d="M0 7H500 M0 65H500 M0 123H500 M125 0V130 M250 0V130 M375 0V130" className="rb-axis"/>
        {series.lines.map(line=><path key={line.name} d={line.d} vectorEffect="non-scaling-stroke"
          strokeDasharray={names.indexOf(line.name)>=8 ? "5 3" : undefined}
          stroke={color(names.indexOf(line.name))} strokeWidth="1.8" fill="none"><title>{line.name}</title></path>)}
      </svg>
      <span>{display(series.high)}</span><span>{display(series.low)}</span>
    </div>
    <div className="rb-scrubber">
      <small>{display((from-p.t0)/1e9,2)} s</small>
      <small>{mode==="error" ? word("align") : metricName==="position" ? "rad / m" :
        metricName==="velocity" ? "rad/s · m/s" : "N·m / N"}</small>
      <small>{display((timeNs-p.t0)/1e9,2)} s</small>
      {(actual.limited || target.limited) && <small>{word("limited")}</small>}
    </div>
  </>;
}

function byLink(robot:Robot, link:string, source:Map<string,Joint>): Pose {
  if (!robot.model) return {frame:""};
  const values = new Map<string,number>();
  for (const [name,joint] of source) if (valid(joint.position)) values.set(name,joint.position);
  const tf = poses(robot.model,values).get(link);
  return {frame:robot.root, p:tf?.t, q:tf && rotationQuat(tf.m)};
}
export function PosePanel(p:Main & {header:(source:Input, issue?:Label)=>ReactNode}) {
  const {input,ds,channels,timeNs,set,win}=p;
  const robot = useRobot(ds,channels,timeNs);
  const links = robot.model?.links.map(l=>l.name) ?? [];
  const assigned = str(win.settings?.link);
  const arm=jointSide(input.channel?.topic ?? "");
  const sideTip = arm!=="other" && links.find(n=>jointSide(n)===arm && /tool0|effector|tcp/i.test(n));
  const link = assigned || sideTip || links.find(n=>/^tool0$/i.test(n)) || links.find(n=>/tool0|effector|tcp/i.test(n)) ||
    links.find(n=>!robot.model?.joints.some(j=>j.parent===n)) || "";
  const feedback = useInput(p,"joints","jointChannel",input.channel);
  const fk = win.settings?.poseSource==="fk" || (win.settings?.poseSource==null && !win.settings?.unbound &&
    (input.channel ? isJointFeedback(input.channel) : !!feedback.automatic || p.win.settings?.jointChannel!=null));
  const active=fk ? feedback : input;
  const cursor=active.ns;
  const target=useInput(p,"poseCommand","commandChannel",input.channel,cursor);
  const actual=useMemo(()=>fk ? byLink(robot,link,jointValues(feedback.value)) : pose(input.value),
    [fk,robot.model,link,feedback.value,input.value]);
  const desired=pose(target.value);
  const alignedTarget=aligned(cursor,target.ns);
  const same=sameFrame(actual.frame,desired.frame);
  const issue=active.issue ?? (fk && !robot.model ? "noModel" : fk && !links.includes(link) ? "noLink" :
    !actual.p ? (fk ? "incompleteJoints" : "invalid") : undefined);
  const problem=fk && robot.error ? robot.error : issue ? "" : !actual.frame ? word("unrelated") :
    target.channel && !alignedTarget ? word("delayed") :
    target.channel && !same ? word("unrelated") : "";
  const path=win.type==="toolpath";
  return <>
    {p.header(active,issue)}
    {p.expanded && <Bar>
      <Choices label="signal" options={[["topic",word("measured")],["fk",word("fk")]]}
        current={fk ? "fk" : "topic"} change={v=>set("poseSource",v)}/>
      <TopicSelect className="xv-select" value={link} disabled={!fk || !links.length}
        aria-label={word("link")} title={word("link")} onChange={e=>set("link",e.target.value)}>
        {!links.includes(link) && <option value={link}>{link || word("link")}</option>}
        {links.map(name=><option value={name} key={name}>{name}</option>)}
      </TopicSelect>
      <Binding input={target} set={set} label="targetPose"/>
    </Bar>}
    <Bar>
      {path && <Choices label="projection" current={planes.find(k=>k===win.settings?.plane) ?? "XY"}
        options={planes.map(k=>[k,k])} change={v=>p.set("plane",v)}/>}
      <span title={word("frame")}>{actual.frame || "—"}{fk && " / "+link}</span>
      <span title={word("distance")+" · "+word("align")}>Δ {metric(alignedTarget ? distance(actual,desired) : undefined,"m",4)}</span>
      {!path && <span title={word("angleError")}>Δ {metric(alignedTarget ? angleError(actual,desired) : undefined,"°",2)}</span>}
      {path && <HistorySpan p={p}/>}
    </Bar>
    {path ?
      <ToolPath p={p} fk={fk} feedback={feedback} target={target} robot={robot} link={link} frame={actual.frame}/> :
      <Measures items={[
        ["XYZ · m",fmtVec(actual.p,4)],
        [word("angles")+" · °",fmtVec(rpy(actual.q)?.map(v=>v*radToDeg),2)],
        [word("quat")+" · XYZW",fmtVec(actual.q,4)],
        [word("targetPose")+" · m "+desired.frame,fmtVec(desired.p,4)],
      ]}/>}
    <Notice>{problem}</Notice>
  </>;
}

function ToolPath({p, fk, feedback, target, robot, link, frame}:{
  p:Main; fk:boolean; feedback:Input; target:Input; robot:Robot; link:string; frame:string;
}) {
  const seconds=span(p.win.settings?.seconds);
  const plane=planes.find(k=>k===p.win.settings?.plane) ?? "XY";
  const x=plane==="YZ" ? 1 : 0, y=plane==="XY" ? 1 : 2;
  const project=useMemo(()=>fk ? (v: Parameters<typeof jointValues>[0])=>byLink(robot,link,jointValues(v)) : pose,
    [fk,robot.model,link]);
  const actual=useHistory(p,fk ? feedback : p.input,seconds,project);
  const desired=useHistory(p,target,seconds,pose);
  const lines=[actual.samples,desired.samples].map(samples=>samples.map(({value})=>
    sameFrame(frame,value.frame) ? value.p : undefined));
  let left=Infinity,right=-Infinity,bottom=Infinity,top=-Infinity;
  for (const line of lines) for (const v of line) if (v) {
    left=Math.min(left,v[x]);right=Math.max(right,v[x]);
    bottom=Math.min(bottom,v[y]);top=Math.max(top,v[y]);
  }
  const scale=Math.min(320/Math.max(.001,right-left),136/Math.max(.001,top-bottom));
  const px=(v:Vec)=>180+(v[x]-(left+right)/2)*scale;
  const py=(v:Vec)=>85-(v[y]-(bottom+top)/2)*scale;
  const path=(points:(Vec | undefined)[])=>points.map((v,i)=>v ?
    (points[i-1] ? "L" : "M")+px(v).toFixed(2)+","+py(v).toFixed(2) : "").join("");
  return <>
    <svg className="rb-plane" viewBox="0 0 360 170" role="img" aria-label={word("toolpath")+" · "+plane}>
      <path className="rb-axis" d="M 20 0 V 152 H 360 M 20 85 H 360 M 180 0 V 152" />
      <text x="6" y="12">{plane[1]}</text><text x="349" y="164">{plane[0]}</text>
      <text x="24" y="164">{display((left+right)/2-160/scale)} m</text>
      <text x="334" y="164" textAnchor="end">{display((left+right)/2+160/scale)} m</text>
      {lines.map((line,i)=><path key={i} d={path(line)} fill="none" stroke={color(i)}
        strokeWidth="2" strokeDasharray={i ? "5 3" : undefined}/>)}
      {[1,0].map(i=>{
        const last=lines[i].at(-1);
        return last && <circle key={i} cx={px(last)} cy={py(last)} r={i?7:4}
          fill={i?"none":color(0)} stroke={i?color(1):"var(--xv-canvas-bg)"} strokeWidth={i?2:1}/>;
      })}
    </svg>
    <div className="rb-scrubber">
      <span><span className="rb-key" style={{borderColor:color(0)}}/>{word("actual")}</span>
      <span><span className="rb-key rb-dashed" style={{borderColor:color(1)}}/>{word("target")}</span>
      {(actual.limited || desired.limited) && <small>{word("limited")}</small>}
    </div>
  </>;
}
