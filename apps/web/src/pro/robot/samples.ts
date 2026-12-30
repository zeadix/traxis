/** All demo poses are in odom or workcell coordinates (metres, Z up); angles are radians.
 * Keep these generators separate from real-message interpretation. */
import { list, number, obj, readFeet, rows, vec } from "./analysis.ts";
import { bodySite, crawler, wheelAngle } from "./course.ts";

export const moments: Record<string, number[]> = {
  quadruped: [2, 12.08, 14],
  "wheel-leg": [2, 12.08, 14],
  tracked: [2, 12.08, 14],
  hexapod: [2, 12.08, 14],
  bimanual: [4, 12, 19],
  "mobile-pick": [4, 12, 19],
  "quad-load": [5, 13, 21],
  biped: [6, 12.5, 13.5],
};

const contactFields = ["feet", "foot_ids", "foot_force", "foot_force_N", "contacts", "planned_contacts",
  "left_contact", "right_contact", "left_force", "right_force"];
const poseFields = ["frame_id", "foot_position_body", "left_foot", "right_foot"];
export const fields: Record<string, string[]> = {
  R1: [...contactFields, ...poseFields],
  R2: contactFields,
  R3: [...contactFields, ...poseFields, "groundZ"],
  R4: [...contactFields, ...poseFields, "center_of_mass", "center_of_pressure"],
  R5: ["feet", "driveMode"],
  R6: ["arms", "left_tool_pose", "right_tool_pose", "left_grip", "right_grip", "left_width_m", "right_width_m"],
  R7: ["fingers"],
  R8: ["mobile", "base_pose", "tool_pose", "mount_pose", "target_pose", "base_speed_mps", "grip", "width_m"],
};

type Point = [number, number, number];
const { PI, sin, cos, sqrt, hypot, min, max } = Math;
const smooth = (x: number, start: number, end: number) => {
  const u = min(1, max(0, (x - start) / (end - start)));
  return u * u * (3 - 2 * u);
};
const windowAt = (t: number, a: number, b: number, lead: number) =>
  smooth(t, a - lead, a) * (1 - smooth(t, b, b + lead));
const rounded = (n: number) => Math.round(n * 1e5) / 1e5 + 0; // canonicalize -0 before JSON round trips
const point = (x: number, y: number, z: number): Point => [rounded(x), rounded(y), rounded(z)];
const mm = (x: number) => Math.round(x * 1000) / 1000 + 0;

function kneePoint(hip: Point, tip: Point, biped = false): Point | undefined {
  const dx=tip[0]-hip[0], dy=tip[1]-hip[1], dz=tip[2]-hip[2];
  const d=hypot(dx,dy,dz);
  const link = biped ? .36 : .235;
  if (d>2*link || !hypot(dx,dz)) return;
  // Two equal links. Intersect the spheres in the sagittal plane.
  const bend=(biped ? -1 : 1)*sqrt(max(0,link ** 2 - d ** 2 / 4)) / hypot(dx,dz);
  return point((hip[0]+tip[0])*.5+bend*dz,(hip[1]+tip[1])*.5,(hip[2]+tip[2])*.5-bend*dx);
}

/** Synthetic sagittal joint encoders and torque due to ground reaction.
 * Missing leg telemetry drops its readings without changing the joint names. */
export function jointState(data:Record<string,unknown>, target=false) {
  const name:string[]=[], position:(number|null)[]=[], effort:(number|null)[]=[];
  if (data.deviceType==="bimanual" || data.deviceType==="mobile-pick") {
    const arms=rows(data.arms), motors=rows(data.motors);
    for(const side of data.deviceType==="bimanual"?["L","R"]:[""]) {
      const arm=side ? arms.find(a=>a.id===side) : obj(data.mobile);
      const joints=list(target?arm?.commandRad:arm?.jointRad);
      for(let j=0;j<6;j++) {
        const id=side+"J"+(j+1);
        name.push((side?side+"_":"")+"arm_J"+(j+1));
        position.push(number(joints[j])??null);
        effort.push(number(motors.find(m=>m.id===id)?.effort)??null);
      }
    }
  }
  if (["quadruped","wheel-leg","hexapod","biped"].includes(String(data.deviceType))) {
    for (const foot of readFeet(data)) {
      const end = target ? foot.target : foot.position;
      const tip:Point|undefined=end && [end[0],end[1],end[2]+(foot.radius??0)];
      const hip=target && data.hip_targets ? vec(obj(data.hip_targets)[foot.id]) : foot.hip;
      const knee=target ? hip && tip && kneePoint(hip,tip,data.deviceType==="biped") : foot.knee;
      name.push(foot.id+"_hip",foot.id+"_knee");
      if (hip && knee && tip) {
        const upper=Math.atan2(hip[0]-knee[0],hip[2]-knee[2]);
        const lower=Math.atan2(knee[0]-tip[0],knee[2]-tip[2]);
        position.push(rounded(upper),rounded(lower-upper));
        for (const pivot of [hip,knee]) {
          effort.push(foot.force==null?null:mm((pivot[0]-tip[0])*foot.force));
        }
      } else {
        position.push(null,null);
        effort.push(null,null);
      }
    }
  }
  return target ? {name,position} : {name,position,effort};
}

function motor(id: string, rpm: number, effort: number) {
  return {
    id, rpm: mm(rpm), current: mm(Math.abs(effort) * 1.43 + .14),
    temp: mm(39 + Math.abs(effort) * 1.6), effort: mm(effort),
    command: mm(Math.min(100, Math.abs(effort) * 7)),
  };
}

function walking(id: string, t: number) {
  const wheels = id === "wheel-leg";
  const track = id === "tracked";
  const six = id === "hexapod";
  const legs = six ? ["FL", "FR", "ML", "MR", "RL", "RR"] : ["FL", "FR", "RL", "RR"];
  const lift = wheels ? windowAt(t, 12, 12.4, .45) : 0;
  const route = track ? crawler(t) : undefined;
  const turn = route?.turn??0;
  const speed = track ? .51 : wheels ? .7 : .34;
  const start = 1.6;
  const end = track ? 14 : 28;
  const velocity = t >= start && t < end ? speed : 0;
  const [x,y,ground] = route?.ground ?? [speed*max(0,min(t,end)-start),0,0];
  const height = track ? ground+.245 : .362 - lift * .036 + .008 * sin(t * 5 * PI);
  const body = point(x, y, height);
  const roll = .048 * cos(PI * t * 2.5);
  const pitch = route?.pitch ?? (lift * -.14 + .024 * sin(PI * t * 2.5));
  const yaw = route?.yaw??0;
  const world = (dx: number, dy: number, z: number) =>
    point(x + dx * cos(yaw) - dy * sin(yaw), y + dx * sin(yaw) + dy * cos(yaw), z);
  const support = legs.map((name, i) => {
    const side = name[1] === "L" ? 1 : -1;
    const axle = name[0] === "F" ? 1 : name[0] === "R" ? -1 : 0;
    const anchor = axle * (six ? .34 : .252);
    const forward = track ? anchor*cos(pitch) : anchor;
    const floor = track ? ground-anchor*sin(pitch) : ground;
    const span = (track ? .201 : .244) * side;
    const hip = world(forward, span * .64, height - anchor * sin(pitch) + side * .11 * sin(roll));
    // Alternate diagonal pairs (or tripods). At 12.00 s the rear right toe
    // is 80 ms late. Integer ticks avoid rounding a landing into the next sample.
    const tick = Math.round(t * 100);
    const phase = (i + (i >> 1)) % 2 * 40;
    const step = Math.floor((tick - phase) / 80) * 80 + phase;
    const lag = id === "quadruped" && name === "RR" && step === 1200 ? 8 : 0;
    const extra = id === "quadruped" && name === "RR" && step === 1120 ? 8 : 0;
    const gait = !track && !wheels && tick >= 160 && tick < end * 100;
    const age = tick - step;
    const spanTicks = 28 + (age<lag ? lag : extra);
    const swing = gait ? (age >= 52 ? (age - 52) / spanTicks : age < lag ? (age + 28) / spanTicks : 0) : 0;
    const clearance = wheels && axle === 1 ? lift * .135 : .098 * Math.sin(PI * swing) ** 2;
    const planned = wheels ? clearance < .002 : !gait || age < 52;
    const contact = wheels ? planned : !gait || (age < 52 && age >= lag);
    const lost = six && name === "ML" && tick >= 1160 && tick < 1360;
    // The first stance starts at rest. The short final steps put both sets
    // of feet at the stopping line before gait playback switches back to idle.
    const stance = (stamp:number) => stamp<=160 ? 0 : stamp>=end*100-40 ?
      speed*(end-start) : (stamp/100-start+.26)*speed;
    const travel = smooth(swing, 0, 1);
    const stanceStart = age < lag ? step-80 : step;
    const toeX = gait ? stance(stanceStart)*(1-travel)+stance(stanceStart+80)*travel : x;
    const bias = (stamp: number) => stamp<=160 || stamp>=end*100-40 ? 0 :
      id==="quadruped" && name==="RR" && stamp===1200 ? .026 : .006 * sin(stamp / 32 + i);
    const deviation = bias(stanceStart) * (1-travel) + bias(stanceStart+80) * travel;
    const lateral = span + (gait ? .036 * sin(PI * swing) : 0);
    const pos = world(forward + (toeX - x) + (gait ? deviation : 0), lateral, floor + clearance);
    const target = world(forward + (gait ? stance(age>=52?step+80:step) - x : 0), span, floor);
    const footCentre = point(pos[0],pos[1],pos[2] + (wheels ? .074 : track ? .086 : 0));
    const dx = footCentre[0] - hip[0], dy = footCentre[1] - hip[1], dz = footCentre[2] - hip[2];
    const length = hypot(dx, dy, dz);
    const knee = kneePoint(hip,footCentre);
    const normal = contact ? 1 + .083 * sin(t * 4 + i) - axle * pitch : 0;
    const radius = track ? .086 : .074;
    const reference = velocity - side * turn * .21;
    const omega = reference / radius * (1 + (side < 0 ? (track ? turn : lift) * .28 : 0));
    return { normal, lost, id: name, position: pos, target, planned, contact, hip, knee,
      ...(wheels || track ? {
        rpm: mm(omega * 30 / PI), radiusM: radius, referenceMps: mm(reference), rollingSign: 1,
        rotationRad: rounded(route ? (side>0 ? route.left : route.right) : wheelAngle(t,side)),
        legM: mm(length), travelM: mm(height - hip[2] + clearance),
      } : {}) };
  });
  const total = support.reduce((v, s) => v + s.normal, 0);
  const feet = support.map(({ normal, lost, ...s }) => lost ? { id: s.id, planned: s.planned } :
    { ...s, forceN: total > 0 ? mm(normal / total * (track ? 595 : 293)) : 0 });
  // In this fixture all contacts exert a known vertical point force.
  // No analogous assumption is made by the panel for an uploaded recording.
  const weighted=(axis:0|1|2)=>support.reduce((sum,s)=>sum+s.position[axis]*s.normal,0)/total;
  const cop=total>0 && !support.some(s=>s.lost) ? point(weighted(0),weighted(1),weighted(2)) : undefined;
  return {
    deviceType: id, frame_id: "odom", body, rpy: point(roll, pitch, yaw), groundZ:rounded(ground),
    ...(id==="quadruped" && {missed_contacts:support.filter(f=>f.planned && !f.contact).length,
      rr_force_n:feet.flatMap(f=>f.id==="RR" && "forceN" in f ? [f.forceN]:[])[0]}),
    demoCourse:track?"ramp":"level",
    center_of_mass: point(x + .011, y+.028 * sin(PI * t * 2.5), height),
    ...(cop?{center_of_pressure:cop}:{}),
    driveMode: track ? (turn > .01 ? "turn" : velocity ? "track" : "stop") :
      wheels ? (lift > .01 ? "step" : "roll") : "walk",
    feet,
    motors: feet.flatMap((s, i) => "forceN" in s ? [
      motor(s.id, s.rpm ?? (s.contact ? -17 : 34 + 12 * sin(t * 7 + i)), s.forceN * .057),
    ] : []),
  };
}

function bodyFrame(origin:Point,rpy:Point) {
  const site=bodySite(origin,rpy);
  return (dx:number,dy:number,dz:number)=>point(...site(dx,dy,dz));
}

// A 22 kg chassis with a 10 kg sliding load. The four stance points stay
// fixed. Splitting by both lever arms preserves weight and both moments.
function loadTransfer(t: number) {
  const shift = smooth(t,5,13) * (1-smooth(t,13,21));
  const crouch = windowAt(t,1.5,2,1.5) + windowAt(t,25,26,2.5);
  const body = point(0,0,.36-.012*shift-.038*crouch);
  const rpy = point(-.115*shift,.094*shift,0);
  const world = bodyFrame(body,rpy);
  const payload = world(.165*shift,.095*shift,.145);
  const offset = point(payload[0],payload[1],payload[2]-body[2]);
  const com = point(offset[0]*10/32,offset[1]*10/32,body[2]+offset[2]*10/32);
  const hipTargets: Record<string,Point> = {};
  const feet = ["FL","FR","RL","RR"].map(id => {
    const front = id[0]==="F" ? 1 : -1, side = id[1]==="L" ? 1 : -1;
    const x=.252*front, y=.244*side;
    const position=point(x,y,0), hip=world(x,.15*side,0);
    hipTargets[id]=point(x,.15*side,body[2]); // requested level torso
    const forceN=mm(32*9.81*(1+com[0]/x)*(1+com[1]/y)/4);
    return {id, position, target:position, hip, knee:kneePoint(hip,position)!,
      contact:true, planned:true, forceN};
  });
  return {
    deviceType:"quadruped", frame_id:"odom", body, rpy, feet, groundZ:0,
    payload_offset_m:offset, payload_center_m:payload, hip_targets:hipTargets,
    center_of_mass:com, center_of_pressure:point(com[0],com[1],0),
    left_load_N:mm(feet[0].forceN+feet[2].forceN), right_load_N:mm(feet[1].forceN+feet[3].forceN),
  };
}

// 26 alternating steps including a short first and last step. Foot placements
// are indexed by touchdown, not by frame, so a stance foot never slides on seek.
function bipedStride(t: number) {
  const elapsed=min(26,max(0,t-2));
  const step=min(25,Math.floor(elapsed)), phase=elapsed-step;
  const swingSide=step%2===0 ? 1 : -1;
  const swing=min(1,max(0,(phase-.175)/.65));
  const progress=smooth(swing,0,1), lift=sin(PI*swing)**2;
  const transfer=smooth(phase,0,.175)*(1-smooth(phase,.825,1));
  const sway=-swingSide*sin(PI*phase);
  const x=.2*(step===0 ? .5*phase**2 : step===25 ? 25-.5*(1-phase)**2 : elapsed-.5);
  // A transient lateral disturbance followed by a damped recovery.
  const disturbance=t<12 || t>=14 ? 0 : .055*sin(PI*(t-12)) * sin(PI*(t-12)/2)**2;
  const body=point(x,.056*sway+disturbance,.666+.013*sway**2);
  const twist=swingSide*(2*progress-1)*(step===0 ? phase : step===25 ? 1-phase : 1);
  const rpy=point(.024*sway,.05,-.045*twist);
  const world=bodyFrame(body,rpy);
  const feet=["L","R"].map((id,i)=>{
    const side=i===0 ? 1 : -1;
    const moving=side===swingSide;
    const start=moving ? max(0,step-1) : step, end=moving ? min(step+1,25) : step;
    const goal=.2*(start+(end-start)*progress);
    const drift=(n:number)=>n===0||n===25 ? 0 : .006*sin(1.6*n);
    const error=drift(start)*(1-progress)+drift(end)*progress;
    const y=.095*side, height=moving ? .092*lift : 0;
    const position=point(goal+error,y,height), target=point(goal,y,height);
    const hip=world(0,.092*side,0);
    const contact=!moving || swing===0 || swing===1;
    const forceN=mm(22*9.81*(1+(moving ? -transfer : transfer))/2);
    return {id, position, target, hip, knee:kneePoint(hip,position,true)!, contact, planned:contact, forceN};
  });
  const [left,right]=feet;
  const pressure=(axis:0|1)=>(left.position[axis]*left.forceN+right.position[axis]*right.forceN)/(left.forceN+right.forceN);
  const shoulders: Point[]=[], elbows: Point[]=[], wrists: Point[]=[];
  // Opposite arm and leg advance together, with fixed upper arm and forearm lengths.
  for(const side of [1,-1]) {
    const angle=-side*.46*twist, bend=angle+.36;
    const xe=.235*sin(angle), ze=.36-.235*cos(angle);
    shoulders.push(world(0,side*.19,.36));
    elbows.push(world(xe,side*.19,ze));
    wrists.push(world(xe+.21*sin(bend),side*.19,ze-.21*cos(bend)));
  }
  return {
    deviceType:"biped", frame_id:"odom", body, rpy, feet, groundZ:0,
    shoulders, elbows, wrists, head:world(.012,0,.555),
    center_of_mass:point(x+.005,body[1],body[2]+.085), center_of_pressure:point(pressure(0),pressure(1),0),
    lateral_correction_m:disturbance,com_lateral_m:body[1],cop_lateral_m:pressure(1),
    left_force:left.forceN, right_force:right.forceN, left_contact:left.contact, right_contact:right.contact,
  };
}

// Knee drives with a 6:1 reducer. Use the preceding 100 Hz sample directly so
// the motor telemetry is independent of playback direction and call order.
function balanceDemo(id: string, t: number) {
  const generate=id==="biped" ? bipedStride : loadTransfer;
  const now=generate(t), previous=generate(max(0,t-.01));
  const angles=jointState(now), prior=jointState(previous);
  const motors=now.feet.map(({id},i)=>{
    const knee=2*i+1;
    const angle=angles.position[knee], last=prior.position[knee], effort=angles.effort?.[knee];
    if (angle==null || last==null || effort==null) throw new Error("Unreachable synthetic knee pose");
    return motor(id,(angle-last)*100*6*30/PI,effort/6);
  });
  return {...now,motors,demoCourse:"level"};
}

// Shoulder yaw and two planar links solve for the wrist, followed by three
// intersecting wrist axes. The 140 mm flange-to-TCP offset is along local +X.
function solveArm(shoulder: Point, tcp: Point, yaw: number, pitch: number) {
  const link = .37;
  const wrist = point(tcp[0]-.14*cos(pitch)*cos(yaw), tcp[1]-.14*cos(pitch)*sin(yaw), tcp[2]+.14*sin(pitch));
  const dx = wrist[0]-shoulder[0], dy = wrist[1]-shoulder[1], dz = wrist[2]-shoulder[2];
  const pan = Math.atan2(dy,dx), d = hypot(dx,dy,dz);
  if (d>2*link || d===0) throw new Error("Unreachable synthetic wrist pose");
  const bend = Math.acos(d/(2*link));
  const lift = -Math.atan2(dz,hypot(dx,dy))-bend;
  const elbow = point(shoulder[0]+link*cos(lift)*cos(pan), shoulder[1]+link*cos(lift)*sin(pan),
    shoulder[2]-link*sin(lift));
  return {elbow,wrist,angles:[pan,lift,2*bend,-lift-2*bend,yaw-pan,pitch].map(rounded)};
}

function armPoses(two: boolean, t: number) {
  if (two) {
    const near = windowAt(t,11.5,12.75,5);
    const arms = [1,-1].map((side,i)=>{
      const grasp = i ? windowAt(t,12,18.45,.55) : windowAt(t,4,12.2,.55);
      const yaw = -.5*PI*side, shoulder = point(0,side*.45,.18);
      // Raise the part clear of the pedestal before traversing. Both tools
      // pause over the common transfer fixture until the left jaw opens.
      const lift = windowAt(t,7.5,16.75,1.5);
      const target = point(.35+.12*near,side*(.35-.302*near),.16+.19*lift);
      const position = point(target[0]+.003*sin(PI*near),target[1],target[2]);
      const {elbow,wrist,angles} = solveArm(shoulder,position,yaw,0);
      return {
        id:i?"R":"L", frame_id:"workcell", grip:grasp>.92, widthM:mm(.089-.061*grasp),
        mount:point(0,side*.45,0), shoulder, elbow, wrist, position, target, yaw, pitch:0,
        jointRad:angles, commandRad:solveArm(shoulder,target,yaw,0).angles, grasp,
      };
    });
    const held = t<12.2 ? arms[0].position : arms[1].position;
    const workpiece = {
      frame_id:"workcell", center:point(held[0],held[1]+(t<12.2?-.048:.048),held[2]),
      size:point(.028,.146,.05), stations:[point(.35,.302,.135),point(.35,-.302,.135)],
    };
    return {arms, workpiece, actuators:arms};
  }

  const travel = smooth(t,0,4)*1.75+smooth(t,25,30);
  const base = point(travel,.5+.07*sin(travel),0);
  const shoulder = point(base[0],base[1],.45);
  const grasp = windowAt(t,19,25,.75);
  // Approach from above, lift before moving sideways, then place on a second
  // station out of the chassis path. The loading lift retracts after pickup.
  const reach = smooth(t,4,10), transfer = smooth(t,21.2,23.8);
  const pickup = windowAt(t,12,20,1.2), drop = windowAt(t,24.9,25.8,1.1);
  const depart = smooth(t,27,30);
  const x = .33+.31*reach-.25*transfer-.06*depart-(base[0]-1.75)*drop;
  const y = (.57-base[1])*reach+.465*(transfer-depart);
  const z = .56-.26*pickup-.24*drop;
  const target = point(max(1.75,base[0])+x,base[1]+y,z);
  const error = 1-max(pickup,drop);
  const tool = point(base[0]+x+.012*sin(2*t)*error,base[1]+y+.006*sin(t)*error,z);
  const {elbow,wrist,angles} = solveArm(shoulder,tool,0,PI/2);
  const mobile = {
    frame_id:"odom", base, shoulder, tool, elbow, wrist, target, grip:grasp>.92, widthM:mm(.089-.061*grasp),
    yaw:0, pitch:PI/2, baseYaw:Math.atan(.07*cos(travel)), wheelRad:rounded(travel/.087),
    jointRad:angles, commandRad:solveArm(shoulder,point(base[0]+x,base[1]+y,z),0,PI/2).angles, grasp,
    speedMps:mm(1.75*(smooth(t+.01,0,4)-smooth(t-.01,0,4))/.02+
      (smooth(t+.01,25,30)-smooth(t-.01,25,30))/.02),
  };
  const workpiece = {
    frame_id:"odom", center:t<19 ? point(2.39,.57,.3) : t>25 ? point(2.14,1.035,.32) : tool, size:point(.082,.028,.064),
    stations:[point(2.39,.57,.268*(1-smooth(t,21.2,23))),point(2.14,1.035,.288)],
  };
  return {mobile, workpiece, actuators:[mobile]};
}

function manipulation(id: string, t: number) {
  const two = id==="bimanual";
  const {actuators,...scene} = armPoses(two,t);
  const previous = armPoses(two,max(0,Math.round(t*100)-1)/100).actuators;
  const squeeze = max(...actuators.map(a=>a.grasp));
  const fingers = ["T", "I", "M", "R", "P"].map((name, i) => {
    const force = max(0, squeeze * (10 + 3 * sin(i * 2 + 2 * t)) * (1 - .1 * i));
    // Four rows of three taxels, a synthetic 4 × 4 mm sensel pitch.
    const shape = Array.from({length: 12}, (_, j) =>
      Math.exp(-1.2 * ((j % 3 - 1 - .32 * sin(i + t)) ** 2 + .5 * (Math.floor(j / 3) - 1.25) ** 2)));
    const sum = shape.reduce((a, b) => a + b, 0);
    return {
      id: name, forceN: mm(force), angles: [rounded(.11 + .88 * squeeze), rounded(.23 + .94 * squeeze), rounded(.11 + .43 * squeeze)],
      rows: 4, cols: 3, pitchM: .004,
      pressureKpa: shape.map(s => mm(force * s / sum / .016)),
    };
  });
  const motors = actuators.flatMap((arm,i)=>arm.jointRad.map((angle,j)=>{
    const rpm = (angle-previous[i].jointRad[j])*100*30/PI;
    return motor((two?(i?"R":"L"):"")+"J"+(j+1),rpm,4+3*sin(t+(6*i+j)/3));
  }));
  return {deviceType:id, ...scene, fingers, motors};
}

export function sample(id: string, t: number): Record<string, unknown> {
  if (!Object.hasOwn(moments, id) || !Number.isFinite(t) || t < 0 || t > 30) return {};
  if (id==="quad-load" || id==="biped") return balanceDemo(id,t);
  return id === "bimanual" || id === "mobile-pick" ? manipulation(id, t) : walking(id, t);
}
