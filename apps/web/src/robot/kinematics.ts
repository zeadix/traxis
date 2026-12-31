import type { FrameXform } from "../scene/parse";
import { rpyToQuat, type UrdfJoint, type UrdfModel } from "../ros/urdf.ts";

type Vec = [number, number, number];
export type RobotMode = "auto" | "tf" | "fk";
export const identity: FrameXform = { t: [0, 0, 0], m: Float32Array.of(1,0,0, 0,1,0, 0,0,1) };

export function rigid(t: Vec, {x,y,z,w}: ReturnType<typeof rpyToQuat>): FrameXform {
  return { t, m: Float32Array.of(
    1 - 2*(y*y+z*z), 2*(x*y-w*z), 2*(x*z+w*y),
    2*(x*y+w*z), 1 - 2*(x*x+z*z), 2*(y*z-w*x),
    2*(x*z-w*y), 2*(y*z+w*x), 1 - 2*(x*x+y*y),
  ) };
}

export function compose(parent: FrameXform, child: FrameXform): FrameXform {
  const m = new Float32Array(9);
  const t = [...parent.t] as Vec;
  for (let i=0; i<3; i++) {
    for (let j=0; j<3; j++) {
      const a = parent.m[i*3+j];
      t[i] += a * child.t[j];
      for (let k=0; k<3; k++) m[i*3+k] += a * child.m[j*3+k];
    }
  }
  return { m, t };
}

const origins = new WeakMap<UrdfJoint, FrameXform>();
function jointTransform(joint: UrdfJoint, q: number | undefined) {
  let origin = origins.get(joint);
  if (!origin) {
    origin = rigid(joint.origin.xyz, rpyToQuat(joint.origin.rpy));
    origins.set(joint, origin);
  }
  if (joint.type === "fixed") return origin;
  if (q === undefined || !Number.isFinite(q)) return;
  const [x, y, z] = joint.axis;
  if (joint.type === "prismatic") {
    return compose(origin, { m: identity.m, t: [x*q, y*q, z*q] });
  }
  if (joint.type !== "revolute" && joint.type !== "continuous") return;
  const s = Math.sin(q / 2);
  return compose(origin, rigid([0,0,0], { x:x*s, y:y*s, z:z*s, w:Math.cos(q/2) }));
}

type Tree = { byChild: Map<string,UrdfJoint>; byName: Map<string,UrdfJoint> };
const trees = new WeakMap<UrdfModel, Tree>();
/** TF overrides are direct fixed-frame poses. FK fills only connected, sampled edges.
 *  Missing joint samples never become a guessed zero or a pose in the wrong frame. */
export function poses(model: UrdfModel, positions: Map<string,number>,
  mode: RobotMode = "fk", tf = new Map<string,FrameXform>(), fixed = model.root) {
  let tree = trees.get(model);
  if (!tree) {
    tree = { byChild: new Map(model.joints.map(j => [j.child,j])), byName: new Map(model.joints.map(j => [j.name,j])) };
    trees.set(model, tree);
  }
  const {byName, byChild} = tree;
  const frames = new Map<string, FrameXform>();
  const missing = new Set<string>();
  const position = (j: UrdfJoint): number | undefined => {
    if (!j.mimic) return positions.get(j.name);
    const from = byName.get(j.mimic.joint);
    const q = from && position(from);
    if (q != null) return q * j.mimic.multiplier + j.mimic.offset;
  };
  function resolve(name: string): FrameXform | undefined {
    if (frames.has(name) || missing.has(name)) return frames.get(name);
    let frame = name === fixed ? identity : mode !== "fk" || name === model.root ? tf.get(name) : undefined;
    if (!frame && mode !== "tf") {
      const joint = byChild.get(name);
      if (joint) {
        const parent = resolve(joint.parent);
        const local = parent && jointTransform(joint, position(joint));
        if (parent && local) frame = compose(parent, local);
      }
    }
    if (frame) frames.set(name, frame);
    else missing.add(name);
    return frame;
  }
  for (const link of model.links) resolve(link.name);
  return frames;
}
