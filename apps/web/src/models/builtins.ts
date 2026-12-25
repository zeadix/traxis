import catalog from "./catalog.json" with {type:"json"};
import type {ModelSpec, Triple} from "./types";
import type {SceneEntity} from "../scene/parse";
import {Geometry} from "./geometry.ts";
import {car, truck, motorcycle} from "./road.ts";
import {wheeled, quadruped, humanoid, arm} from "./robots.ts";
import {quad, plane, boat, rov, sensor, buoy, crate} from "./equipment.ts";

const draw = new Map<string,(g:Geometry)=>void>([
  ["sedan",car], ["suv",car], ["truck",truck], ["motorcycle",motorcycle],
  ["wheeled",wheeled], ["quadruped",quadruped], ["humanoid",humanoid], ["arm",arm],
  ["quad",quad], ["plane",plane], ["boat",boat], ["rov",rov],
  ["sensor",sensor], ["buoy",buoy], ["crate",crate],
]);

const wheels = ["steering_joint","front_left_wheel_joint","front_right_wheel_joint","rear_left_wheel_joint","rear_right_wheel_joint"];
const rotors = ["rotor_1_joint","rotor_2_joint","rotor_3_joint","rotor_4_joint"];
const gimbal = ["gimbal_roll","gimbal_pitch","gimbal_yaw"];
const joints = new Map<string,string[]>([
  ["sedan",wheels], ["suv",wheels], ["truck",wheels],
  ["motorcycle",["steering_joint","front_wheel_joint","rear_wheel_joint"]],
  ["wheeled",["left_wheel_joint","right_wheel_joint"]],
  ["quadruped",["FL","FR","RL","RR"].flatMap(id=>[id+"_hip",id+"_knee"])],
  ["humanoid",["waist_yaw","neck_yaw",...["left","right"].flatMap(side=>
    ["shoulder_pitch","elbow","wrist","hip","knee","ankle"].map(part=>side+"_"+part))]],
  ["arm",["shoulder_pan","shoulder_lift","elbow","wrist_pitch_joint","wrist_roll_joint","wrist_yaw_joint"]],
  ["quad",[...rotors,...gimbal]], ["plane",["propeller_joint","aileron_joint","rudder_joint",...gimbal]],
  ["boat",["rudder_joint","propeller_joint"]], ["rov",rotors],
  ["sensor",["scan_joint"]],
]);

export function jointNames(shape:string):string[] {
  return joints.get(shape)?.slice() ?? [];
}

export const builtins:ModelSpec[] = catalog.map(entry=>({
  ...entry, shape:entry.id, size:entry.size as Triple, joints:jointNames(entry.id),
}));

/** Local +X forward, +Y left, +Z up. The mount is centred at the base.
 * Omitted axes use the model's display pose. No motion is inferred from time. */
export function buildBuiltin(spec:ModelSpec, angles:Record<string,number>={}, lod=false):SceneEntity {
  const make = draw.get(spec.shape);
  if (!make || !Array.isArray(spec.size) || spec.size.length!==3 ||
      !spec.size.every(n=>Number.isFinite(n) && n>0 && n<=1e5)) return {};
  const g = new Geometry(spec,angles,lod);
  make(g);
  return g.entity;
}
