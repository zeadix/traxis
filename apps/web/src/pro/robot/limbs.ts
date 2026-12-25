// Only explicit segment names identify a limb. Motor index alone is not a mapping.
export type LimbId = "FL" | "FR" | "ML" | "MR" | "RL" | "RR" | "L" | "R" |
  "arm:L" | "arm:R" | "body" | "other";

export function limbId(name:string): LimbId {
  const tokens=name.replace(/([a-z])([A-Z])/g,"$1_$2").toLowerCase().split(/[\/_.:-]+/);
  const has=(...parts:string[])=>parts.some(part=>tokens.includes(part));
  const direct=[...new Set(tokens.filter(part=>/^[fmr][lr]$/.test(part)))];
  if (direct.length) return direct.length===1 ? direct[0].toUpperCase() as LimbId : "other";
  if (has("waist","head","neck","spine","torso","trunk","pelvis")) return "body";
  const left=has("left","l"), right=has("right","r");
  if (left===right) return "other";
  const side=left ? "L" : "R";
  // On one arm, left_finger and right_finger are jaws of the same gripper.
  if (has("shoulder","elbow","wrist","arm","hand")) return "arm:"+side as LimbId;
  if (has("front","fore")) return "F"+side as LimbId;
  if (has("rear","hind","back")) return "R"+side as LimbId;
  if (has("mid","middle")) return "M"+side as LimbId;
  if (has("hip","knee","thigh","calf","ankle","foot","leg","toe","shin","wheel","track")) return side;
  return "other";
}

export const limbSide=(id:LimbId) => id.endsWith("L") ? "left" : id.endsWith("R") ? "right" : "other";

export function limbGroups(names:string[]) {
  const result=new Map<LimbId,string[]>();
  for (const name of names) {
    const id=limbId(name);
    const group=result.get(id);
    if (group) group.push(name);
    else result.set(id,[name]);
  }
  return result;
}

export function jointLoad(effort?:number, limit?:number) {
  if (effort!=null && Number.isFinite(effort) && limit!=null && Number.isFinite(limit) && limit>0)
    return Math.abs(effort)/limit;
}
