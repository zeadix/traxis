import {type Geometry, bright, dark, glass, highlight, lamp, red, sides, steel, tire} from "./geometry.ts";
import {wheel} from "./road.ts";

export function wheeled(g:Geometry) {
  const [,w,h]=g.size, cargo=g.spec.kit==="cargo";
  const deck=cargo?.424:.764;
  g.box([0,0,.424*deck],[.947,.765,.525*deck],dark);
  g.box([0,0,.767*deck],[1,.84,.346*deck],g.color);
  g.box([0,0,.949*deck],[.93,.87,.102*deck],bright);
  g.box([.497,0,.802*deck],[.018,.621,.145*deck],glass);
  for(const s of sides) {
    for(const x of [-.312,.312])wheel(g,x,s*.435,.324*deck,.108,s>0?"left_wheel_joint":"right_wheel_joint");
    g.box([.51,s*.202,.802*deck],[.008,.117,.045*deck],lamp);
    if(!g.lod)g.box([-.5,s*.264,.784*deck],[.016,.184,.057*deck],red);
  }
  if(cargo) {
    g.box([-.061,0,.699],[.735,.811,.549],steel);
    g.box([-.061,0,.967],[.749,.853,.066],bright);
    for(const s of sides)g.box([-.058+s*.232,0,.716],[.038,.861,.574],tire);
  }else if(!g.lod) {
    for(let i=0;i<6;i++)g.box([-.34+i*.063,0,.764],[.029,.47,.019],steel);
  }
  const x=cargo?.392:.267;
  g.rod([x,0,deck],[x,0,cargo?.541:1],Math.min(w*(cargo?.171:.29),h*.52),dark);
  g.rod([x,0,cargo?.491:.88],[x,0,cargo?.511:.934],Math.min(w*(cargo?.176:.30),h*.534),lamp);
}

export function quadruped(g:Geometry) {
  const [,w,h]=g.size, rescue=g.spec.kit==="rescue";
  const k=rescue?.829:1;
  g.box([0,0,.764*k],[.887,.62,.216*k],g.color);
  g.box([-.023,0,.876*k],[.807,.539,.065*k],bright);
  g.box([.462,0,.791*k],[.076,.54,.122*k],glass);
  for(const s of sides) {
    g.box([.5,.152*s,.793*k],[.01,.082,.048*k],lamp);
    if(!g.lod)g.box([0,.309*s,.77*k],[.482,.022,.069*k],dark);
  }
  if(rescue) {
    g.box([-.036,0,.766],[.517,.56,.033],tire);
    g.box([-.036,0,.889],[.475,.669,.218],red);
    g.box([-.036,0,.998],[.04,.312,.006],bright);
    g.box([-.036,0,.998],[.165,.084,.007],bright);
  }else{
    g.rod([.239,0,.908],[.239,0,1],w*.268,dark);
    if(!g.lod)for(let i=0;i<5;i++)g.box([-.326+i*.053,0,.91],[.028,.342,.012],steel);
  }
  // Pitch signs match the encoder convention in pro/robot/samples.ts.
  const hipRest=.49;
  const length=(.748-.041)/(2*Math.cos(hipRest))*k;
  for(const a of sides)for(const s of sides) {
    const id=(a>0?"F":"R")+(s>0?"L":"R");
    const leg=g.at([a*.322,s*.389,.748*k],[0,g.angle(id+"_hip",hipRest),0]);
    leg.rod([0,-.12,0],[0,.12,0],h*.148*k,dark);
    leg.rod([0,0,0],[0,0,-length],h*.093*k,bright,.71);
    const shin=leg.at([0,0,-length],[0,g.angle(id+"_knee",-2*hipRest),0]);
    shin.rod([0,-.069,0],[0,.069,0],h*.102*k,steel);
    shin.rod([0,0,0],[0,0,-length],h*.062*k,dark,.59);
    shin.oval([0,0,-length],[.066,.099,.082*k],tire);
    if(g.lod)continue;
    leg.rod([0,.119*s,0],[0,.132*s,0],h*.082*k,g.color);
    shin.rod([0,.066*s,0],[0,.089*s,0],h*.064*k,g.color);
    leg.box([0,.032*s,-length*.436],[.064,.059,length*.52],g.color);
  }
}

export function humanoid(g:Geometry) {
  const [,w,h]=g.size;
  g.box([0,0,.53],[.548,.43,.082],dark);
  const torso=g.at([0,0,.554],[0,0,g.angle("waist_yaw")]);
  torso.rod([0,0,0],[0,0,.136],w*.314,steel);
  torso.shell([0,.083,.529,.39],[0,.263,.68,.611],bright);
  torso.box([.325,0,.203],[.073,.433,.067],g.color);
  torso.rod([0,0,.261],[0,0,.345],w*.147,tire);
  const head=torso.at([0,0,.374],[0,0,g.angle("neck_yaw")]);
  head.oval([0,0,0],[.628,.404,.144],bright);
  head.box([.222,0,.004],[.227,.35,.067],glass);
  head.box([.34,0,.004],[.017,.231,.013],lamp);
  for(const s of sides) {
    const prefix=s>0?"left_":"right_";
    const shoulder=torso.at([0,s*.367,.219],[0,g.angle(prefix+"shoulder_pitch"),0]);
    shoulder.rod([0,-.115,0],[0,.115,0],h*.099,g.color);
    shoulder.rod([0,0,0],[0,0,-.176],w*.202,bright,.759);
    const elbow=shoulder.at([0,0,-.176],[0,g.angle(prefix+"elbow",-.39),0]);
    elbow.rod([0,-.105,0],[0,.105,0],w*.208,tire);
    elbow.rod([0,0,0],[0,0,-.171],w*.171,steel,.722);
    const wrist=elbow.at([0,0,-.174],[g.angle(prefix+"wrist"),0,0]);
    wrist.box([0,0,-.032],[.302,.136,.075],dark);
    const hip=g.at([0,s*.155,.505],[0,g.angle(prefix+"hip"),0]);
    hip.rod([0,0,0],[0,0,-.211],w*.252,bright,.732);
    const knee=hip.at([0,0,-.211],[0,g.angle(prefix+"knee"),0]);
    knee.rod([0,-.114,0],[0,.114,0],w*.223,dark);
    knee.rod([0,0,0],[0,0,-.213],w*.211,steel,.644);
    const ankle=knee.at([0,0,-.213],[0,g.angle(prefix+"ankle"),0]);
    ankle.rod([0,0,.012],[0,0,-.032],w*.139,tire);
    ankle.box([.09,0,-.045],[.721,.215,.062],dark);
    ankle.box([.09,0,-.076],[.743,.221,.01],g.color);
    if(g.lod)continue;
    shoulder.rod([0,.111*s,0],[0,.131*s,0],w*.146,dark);
    knee.rod([0,.11*s,0],[0,.117*s,0],w*.13,g.color);
    wrist.box([.142,0,-.056],[.089,.15,.072],bright,[0,-.367,0]);
    for(const finger of [-.072,.023,.118])wrist.box([finger,0,-.088],[.072,.087,.058],steel);
  }
}

/** The six joint axes and names mirror the arm ROS example. The mount stays
 * fixed, and the rotated wrist carries the entire tool rather than its tip. */
export function arm(g:Geometry) {
  const [,w]=g.size, industrial=g.spec.kit==="industrial";
  g.rod([0,0,0],[0,0,.068],w,tire);
  g.rod([0,0,.067],[0,0,.135],w*.903,steel,.762);
  const base=g.at([0,0,.126],[0,0,g.angle("shoulder_pan")]);
  base.rod([0,0,0],[0,0,.196],w*.616,g.color);
  base.box([-.117,0,.11],[.156,.498,.159],dark);
  const upper=base.at([0,0,.196],[0,g.angle("shoulder_lift",-1.667),0]);
  const fore=upper.at([.631,0,0],[0,g.angle("elbow",1.876),0]);
  const wrist=fore.at([.532,0,0],[0,g.angle("wrist_pitch_joint",-.209),0]);
  for(const [part,r] of [[upper,1],[fore,.813],[wrist,.594]] as const) {
    part.rod([0,-.383*r,0],[0,.383*r,0],w*.728*r,dark);
    for(const s of sides) {
      part.rod([0,.373*r*s,0],[0,.419*r*s,0],w*.594*r,g.color);
      if(!g.lod)part.rod([0,.412*r*s,0],[0,.43*r*s,0],w*.286*r,steel);
    }
  }
  upper.box([.315,0,0],[.645,.496,.143],g.color);
  fore.box([.266,0,0],[.54,.409,.116],bright);
  if(!g.lod) {
    for(const s of sides) {
      upper.box([.297,s*.249,0],[.287,.024,.062],dark);
      fore.box([.255,s*.207,0],[.309,.03,.047],g.color);
    }
    if(industrial)upper.rod([.078,0,.099],[.554,0,.099],.17*w,steel);
  }
  wrist.rod([0,0,0],[.132,0,0],w*.375,steel);
  const roll=wrist.at([.128,0,0],[g.angle("wrist_roll_joint"),0,0]);
  roll.rod([0,0,0],[.058,0,0],w*.404,g.color);
  roll.rod([.038,0,0],[.038,0,-.108],w*.238,dark);
  const tool=roll.at([.038,0,-.108],[0,0,g.angle("wrist_yaw_joint")]);
  tool.box([0,0,0],[.075,.468,.042],steel);
  for(const s of sides) {
    tool.box([0,.183*s,-.059],[.055,.074,.119],industrial?highlight:tire);
    tool.box([0,.15*s,-.118],[.051,.138,.024],dark);
    if(industrial)tool.rod([0,.183*s,-.116],[0,.183*s,-.171],w*.124,tire,1,.478);
  }
}
