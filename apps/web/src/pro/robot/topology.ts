type Joint={name:string; type:string; parent:string; child:string; mimic?:string};
type Tree={root:string; children:Map<string,Joint[]>};
type Result={profile:string; evidence:string[]};

// Read just direct URDF links and joints. Do not execute xacro, expand entities,
// load meshes or mistake a transmission's nested <joint> for a kinematic edge.
// A small bounded reader keeps recognition independent of DOMParser and WebGL.
function topology(xml:string): Tree|undefined {
  if (typeof xml!=="string" || xml.length>8*1024*1024 || /<!DOCTYPE/i.test(xml)) return;
  const tags:string[]=[], links=new Set<string>(), jointNames=new Set<string>();
  const edges:Joint[]=[], names=new Set<string>();
  const token=/([a-zA-Z_][\w:.-]*)/y;
  const attribute=/\s+([\w:.-]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
  let root=false, i=0, current:Joint|undefined;
  while (i<xml.length) {
    const start=xml.indexOf("<",i);
    if (start<0) { if (xml.slice(i).trim()) return; break; }
    if (!tags.length && xml.slice(i,start).trim()) return;
    const until=xml.startsWith("<!--",start) ? "-->" : xml.startsWith("<?",start) ? "?>" :
      tags.length && xml.startsWith("<![CDATA[",start) ? "]]>" : "";
    if (until) {
      const end=xml.indexOf(until,start+2);
      if (end<0) return;
      i=end+until.length;
      continue;
    }
    const close=xml[start+1]==="/";
    token.lastIndex=start+(close?2:1);
    const name=token.exec(xml)?.[1];
    if (!name) return;
    i=token.lastIndex;
    const attrs:Record<string,string>=Object.create(null);
    if (!close) {
      while (true) {
        attribute.lastIndex=i;
        const pair=attribute.exec(xml);
        if (!pair) break;
        if (Object.hasOwn(attrs,pair[1])) return;
        attrs[pair[1]]=pair[2]??pair[3];
        i=attribute.lastIndex;
      }
    }
    while (i<xml.length && /\s/.test(xml[i])) i++;
    const empty=!close && xml[i]==="/";
    if (empty) i++;
    if (xml[i++]!==">") return;
    if (close) {
      if (tags.pop()!==name) return;
      if (tags.length===1) current=undefined;
      continue;
    }
    if (!tags.length) {
      if (root || name!=="robot") return;
      root=true;
    } else if (tags.length===1 && (name==="link" || name==="joint")) {
      const set=name==="link"?links:jointNames;
      const id=attrs.name;
      if (!id || /[\s&]/.test(id) || set.has(id) || set.size>=4096) return;
      set.add(id);
      if (name==="joint") {
        if (!/^(fixed|continuous|revolute|prismatic|planar|floating)$/.test(attrs.type)) return;
        current={name:id,type:attrs.type,parent:"",child:""};
        edges.push(current);
      }
    } else if (tags.length===2 && tags[1]==="joint" && current) {
      if (name==="parent" || name==="child") {
        if (!attrs.link || current[name]) return;
        current[name]=attrs.link;
      }
      if (name==="mimic") current.mimic=attrs.joint;
    }
    if (!empty) tags.push(name);
    if (tags.length>256) return;
  }
  if (tags.length || links.size!==edges.length+1) return;
  const children=new Map<string,Joint[]>();
  for (const edge of edges) {
    if (!links.has(edge.parent) || !links.has(edge.child) || names.has(edge.child)) return;
    if (edge.mimic && (!jointNames.has(edge.mimic) || edge.mimic===edge.name)) return;
    names.add(edge.child);
    const group=children.get(edge.parent);
    if (group) group.push(edge);
    else children.set(edge.parent,[edge]);
  }
  const roots=Array.from(links).filter(link=>!names.has(link));
  if (roots.length!==1) return;
  const seen=[roots[0]];
  for (const link of seen) for (const edge of children.get(link)??[]) seen.push(edge.child);
  if (seen.length===links.size) return {root:roots[0],children};
}

type State={limb?:"leg"|"arm"; first?:string; actuated:number};
function tokens(edge:Joint) {
  return (edge.name+" "+edge.child).replace(/([a-z])([A-Z])/g,"$1_$2").toLowerCase()
    .split(/[^a-z]+/).filter(Boolean);
}

/** Structural hints for panel suggestions only. Do not infer foot order, joint
 * indices, calibration or contact state from this result. */
export function identifyUrdf(xml:string):Result {
  const unknown={profile:"",evidence:[]};
  const tree=topology(xml);
  if (!tree) return unknown;
  const legs=new Map<string,string>(), arms=new Map<string,string>();
  const wheels=new Set<string>(), rollingLegs=new Set<string>();
  const queue:{link:string; state:State}[]=[{link:tree.root,state:{actuated:0}}];
  for (const {link,state} of queue) {
    const branch=tree.children.get(link)??[];
    for (const edge of branch) {
      const words=tokens(edge);
      const has=(...s:string[])=>s.some(key=>words.includes(key));
      const leg=has("hip","knee","thigh","shin","leg","calf","coxa","femur","tibia");
      const arm=has("arm","shoulder","forearm","elbow");
      const foot=has("foot","toe","ankle","paw","sole","tarsus");
      const tool=has("wrist","tool","gripper","hand","tcp","effector","flange");
      const wheel=has("wheel","tire","tyre") && !has("steer","steering","suspension") &&
        !edge.mimic && (edge.type==="continuous" || edge.type==="revolute");
      // Shared waist/torso joints do not count towards each independent limb.
      const next:State=branch.length>1 && !state.limb ? {actuated:0} : {...state};
      if (leg!==arm && (leg || arm)) {
        const limb=leg?"leg":"arm";
        if (next.limb && next.limb!==limb) {next.first=undefined;next.actuated=0;}
        next.limb=limb;
      }
      if (wheel) {
        wheels.add(edge.child);
        if (next.first && next.limb==="leg" && next.actuated>=2) {
          rollingLegs.add(next.first);
          legs.set(next.first,edge.child);
        }
      } else if (!edge.mimic && /^(continuous|revolute|prismatic)$/.test(edge.type)) {
        next.first??=edge.name;
        next.actuated++;
      }
      // Multiple toes or gripper jaws downstream of the same moving joint
      // still count as one leg or arm.
      if (next.first && next.actuated>=2) {
        if (foot && next.limb!=="arm") legs.set(next.first,edge.child);
        if (tool && next.limb!=="leg") arms.set(next.first,edge.child);
      }
      queue.push({link:edge.child,state:next});
    }
  }
  const result=(profile:string,...links:string[]):Result=>({profile,evidence:[...new Set(links)].sort()});
  if (rollingLegs.size>=2) return result("wheel-leg",...legs.values(),...wheels);
  if (legs.size===2 && arms.size>=2) return result("humanoid",...legs.values(),...arms.values());
  if (wheels.size>=2 && arms.size) return result("mobile-pick",...wheels,...arms.values());
  if (legs.size>=2) return result(legs.size===4?"quadruped":legs.size===6?"hexapod":"legs",...legs.values());
  if (arms.size>=2) return result("bimanual",...arms.values());
  if (wheels.size>=2) return result("wheeled",...wheels);
  return unknown;
}
