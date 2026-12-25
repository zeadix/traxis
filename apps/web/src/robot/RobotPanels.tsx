import {useState} from "react";
import {Button} from "../ui/Button";
import {t} from "../i18n";
import { useInput, word, type Input, type Label, type Main, type Props } from "./robotRead";
import { Bar, Binding, Measures, Notice, color, fmtVec, metric } from "./RobotUi";
import { display, frame, list, num, obj, quaternion, radToDeg, rpy, str, valid, vec, type Vec } from "./robotData";
import { JointPanel, PosePanel } from "./RobotMotion";
import { Navigation } from "./RobotMap";
import "./robot-panels.css";

export function RobotPanel(props: Props) {
  const {win, set, t0} = props;
  const input = useInput(props);
  const [expanded,toggle]=useState(false);
  const motion = win.type==="toolpath" || win.type==="endpose";
  const configurable = motion || win.type==="jointplot" || win.type==="navigation";
  const Child = win.type==="joints" || win.type==="jointplot" ? JointPanel :
    win.type==="robotstate" ? Balance : win.type==="navigation" ? Navigation :
    win.type==="gripper" ? Gripper : win.type==="wrench" ? Wrench : Episode;
  // Derive the readout synchronously from the channel the panel actually uses.
  // A model loading or joint sample arriving must never swap out the controls.
  const header=(source:Input, issue:Label|undefined=source.issue)=>
    <Bar>
      <Binding input={source} set={set} label={source.key==="jointChannel" ? "joints" : "topic"}/>
      {configurable && <Button icon="sliders" size="sm" active={expanded} aria-expanded={expanded}
        title={t("settings.title")} onClick={()=>toggle(!expanded)}/>}
      <output className="rb-readout" data-robot-status={issue ?? "ready"}>
        {issue ? word(issue) : <><span>{word("time")} </span>{display((source.ns!-t0)/1e9)} s</>}
      </output>
    </Bar>;
  return <section className="xv-robot-panel" data-robot-panel={win.type} data-compact={configurable}>
    {motion ? <PosePanel {...props} input={input} expanded={expanded} header={header}/> : <>
      {header(input)}
      <Child {...props} input={input} expanded={expanded} key={props.url+"|"+win.type+"|"+input.channel?.id}/>
    </>}
  </section>;
}

function contact(active:unknown) {
  return typeof active==="boolean" ? word(active?"contact":"clear") : "—";
}
function Gripper({input}:Main) {
  const state = obj(input.value.result ?? input.value);
  const index = list(state.name).findIndex(x=>/gripper|finger/i.test(str(x)));
  const pos = num(state.position) ?? num(list(state.position)[index]);
  const force = num(state.force) ?? num(state.effort);
  const effort = num(list(state.effort)[index]);
  const width = num(state.width ?? state.opening);
  const active = state.contact;
  const spacing = width != null && width>=0 ? 70*Math.min(1,width/.2) : undefined;
  return <>
    <Measures items={[
      [word("width"),metric(width,"m",4)],
      [word("position"),display(pos,4)],
      [word(index>=0 ? "effort" : "force"),index>=0 ? display(effort) : metric(force,"N",2)],
      [word("contact"),contact(active)],
    ]}/>
    <svg className="rb-gripper" viewBox="-100 0 200 84" role="img" aria-label={word("dimension")}>
      <path d="M-84 10 H84 M-84 14 H84" className="rb-axis"/>
      {spacing!=null && <>
        {[-1,1].map(sign=><g key={sign} transform={"scale("+sign+",1) translate("+spacing+",0)"}>
          <path d="M0 14 H10 V48 L5 55 H0 Z" fill="var(--xv-text-dim)"/>
          <rect width="3" height="19" y="35" fill={active===true ? color(2) : color(0)}/>
        </g>)}
        <path d={"M -"+spacing+" 58 v8 m0 -4 H"+spacing+" m0 -4 v8"} className="rb-gap"/>
      </>}
      <text y="79" textAnchor="middle">{spacing!=null ? (width!>.2 ? "> 200 mm" : display(width!*1000,1)+" mm") : "—"}</text>
    </svg>
    <Notice>{width===undefined && pos===undefined && force===undefined && !input.issue && word("invalid")}</Notice>
  </>;
}

const axes: Vec[]=[[1,0,0],[0,1,0],[0,0,1]];
// Consistent isometric axes for the two vectors. Magnitude is printed separately.
function arrow([x,y,z]:Vec, scale:number) {
  return [(y-x)*.866*scale,(.5*(x+y)-z)*scale];
}
function Vector({v, label, unit}:{v?:Vec; label:string; unit:string}) {
  const norm = v && Math.hypot(...v);
  const end = v && norm ? arrow(v,34/norm) : undefined;
  return <figure className="rb-vector">
    <figcaption>{label} · {metric(norm,unit,2)}</figcaption>
    <svg viewBox="-55 -50 110 88" role="img" aria-label={label+" XYZ "+fmtVec(v)}>
      {axes.map((a,i)=>{
        const [x,y]=arrow(a,31);
        return <g key={i}><line x2={x} y2={y} className="rb-axis"/>
          <text x={x*1.25} y={y*1.25+3} textAnchor="middle">{"XYZ"[i]}</text></g>;
      })}
      {end && <g><line x2={end[0]} y2={end[1]} className="rb-signal"/>
        <circle cx={end[0]} cy={end[1]} r="3"/></g>}
    </svg>
    <output>{fmtVec(v,2)}</output>
  </figure>;
}
function Wrench({input}:Main) {
  const data = obj(input.value.wrench ?? input.value);
  const force=vec(data.force), torque=vec(data.torque);
  return <>
    <Bar><span>{word("frame")} · {frame(input.value) || "—"}</span><span>XYZ</span></Bar>
    <div className="rb-vectors">
      <Vector label={word("force")} unit="N" v={force}/>
      <Vector label={word("torque")} unit="N·m" v={torque}/>
    </div>
    <Notice>{!force && !torque && !input.issue && word("invalid")}</Notice>
  </>;
}

function Balance(props:Main) {
  const {input,set}=props;
  const imu=useInput(props,"imu","imuChannel",input.channel);
  const raw=input.value;
  const motion = imu.channel ? imu.value : raw;
  const orientation = list(motion.orientation_covariance)[0]===-1 ? undefined :
    rpy(quaternion(motion.orientation))?.map(v=>v*radToDeg);
  const left = num(raw.left_force), right = num(raw.right_force);
  const total=valid(left) && valid(right) ? left+right : undefined;
  const share = valid(total) && total>0 && valid(left) && left>=0 && left<=total ? 100*left/total : undefined;
  const l=vec(raw.left_foot), r=vec(raw.right_foot), centre=vec(raw.center_of_mass);
  const points = [l,r,centre].filter((p):p is Vec=>!!p);
  const ext = Math.max(.1,...points.map(p=>Math.max(Math.abs(p[0]),Math.abs(p[1]))));
  const contacts=[raw.left_contact,raw.right_contact];
  return <>
    <Bar><Binding input={imu} set={set} label="imu"/>
      <span>{word("frame")} · {frame(motion)||"—"}</span>
    </Bar>
    <Measures items={[
      [word("angles")+" · °",fmtVec(orientation,1)],
      [word("omega")+" · rad/s",fmtVec(list(motion.angular_velocity_covariance)[0]===-1 ? undefined :vec(motion.angular_velocity))],
      [word("acceleration")+" · m/s²",fmtVec(list(motion.linear_acceleration_covariance)[0]===-1 ? undefined :vec(motion.linear_acceleration))],
    ]}/>
    <Bar><strong>{word("balance")}</strong><span>{word("frame")} · {frame(raw)||"—"}</span></Bar>
    <div className="rb-balance">
      <svg viewBox="-64 -54 128 108" role="img" aria-label={word("balance")+" XY"}>
        <path d="M -45 0 H 45 M 0 -45 V 45" className="rb-axis"/>
        <text x="49" y="3">X</text><text x="4" y="-41">Y</text>
        {frame(raw) && [l,r].map((foot,i)=>foot &&
          <g key={i} transform={"translate("+foot[0]*35/ext+" "+(-foot[1]*35/ext)+")"}>
            <circle r="9" className="rb-foot" data-down={contacts[i]===true}/>
            <text x={i?12:-12} y={i?13:-9} textAnchor="middle">{"LR"[i]}</text>
          </g>)}
        {frame(raw) && centre && <circle cx={centre[0]*35/ext} cy={-centre[1]*35/ext} r="4"/>}
      </svg>
      <Measures items={[
        [word("com")+" · m", fmtVec(centre,2)],
        [word("left")+" · "+contact(raw.left_contact),metric(left,"N",1)],
        [word("right")+" · "+contact(raw.right_contact),metric(right,"N",1)],
        [word("ratio"),metric(share,"%",1)],
      ]}/>
    </div>
    <Notice>{!frame(raw) && points.length>0 ? word("unrelated") :
      imu.channel && imu.issue && word(imu.issue)}</Notice>
  </>;
}

function Episode({input}:Main) {
  const state=input.value;
  const action=list(state.action), observation=list(state.observation);
  const step=num(state.step), count=num(state.steps ?? state.step_count ?? state.total_steps);
  const length=Math.max(action.length,observation.length);
  const pageSize=100;
  const [page,go]=useState(0);
  const offset=Math.min(page,Math.max(0,Math.floor((length-1)/pageSize)))*pageSize;
  return <>
    <Measures items={[
      [word("episode"),str(state.episode) || num(state.episode)],
      [word("step"),valid(step) ? step+(valid(count)?" / "+count:"") : undefined],
      [word("stage"),str(state.stage ?? state.phase) || "—"],
      [word("reward"),display(state.reward,4)],
      [word("status"),typeof state.done==="boolean" ? word(state.done?"done":"active") : "—"],
    ]}/>
    <div className="rb-scroll">
      <table>
        <thead><tr><th>#</th><th>{word("action")}</th><th>{word("observation")}</th></tr></thead>
        <tbody>{Array.from({length:Math.min(length-offset,pageSize)},(_,i)=><tr key={offset+i}>
          <td>{offset+i}</td><td>{display(action[offset+i],4)}</td><td>{display(observation[offset+i],4)}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <Bar>
      <Button size="sm" disabled={!offset} onClick={()=>go(offset/pageSize-1)}>{word("previous")}</Button>
      <span>{length ? offset+1+"–"+Math.min(length,offset+pageSize)+" / "+length : "—"}</span>
      <Button size="sm" disabled={offset+pageSize>=length} onClick={()=>go(offset/pageSize+1)}>{word("next")}</Button>
    </Bar>
    <Notice>{!length && !input.issue && word("invalid")}</Notice>
  </>;
}
