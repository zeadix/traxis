import {list, num, obj, vec, type Vec} from "../robot/robotData.ts";
import {bodySite} from "./robot/course.ts";
import type {Signals} from "./types.ts";

const rad = Math.PI / 180;
const zero: Vec = [0, 0, 0];
const shaftSide = new Map([["P",1],["port",1],["S",-1],["starboard",-1],["M",0],["shaft",0]]);

export function modelView(data: Signals, orbit: number) {
  const legs = list(data.feet).length > 0;
  const origin = vec(data.body) ?? zero;
  // Robot joints are already world points. Only the chassis and schematic
  // motor mounts use the body transform. Navigation headings turn clockwise.
  const angles: Vec = legs ? vec(data.rpy) ?? zero :
    [(num(data.roll_deg) ?? 0)*rad, -(num(data.pitch_deg) ?? 0)*rad, -(num(data.heading_deg) ?? 0)*rad];
  const site = bodySite(origin, angles);
  const s = Math.sin(orbit), c = Math.cos(orbit);
  const elevation = (legs ? 31 : 60) * rad;
  const sy = Math.sin(elevation), cy = Math.cos(elevation);
  const depth = ([x,y]: Vec) => (x-origin[0])*s - (y-origin[1])*c;
  const y0 = legs ? 87 : 106;
  const project = (v: Vec) => {
    const h = v[2]-origin[2], d = depth(v);
    return {x:105+151*((v[0]-origin[0])*c + (v[1]-origin[1])*s),
      y:y0+151*(sy*d - cy*h), depth:cy*d + sy*h};
  };
  // One affine projection for every part on the deck. The stern and
  // fixed-wing propellers spin in the transverse plane, not the deck plane.
  const local = ([x,y,z]: Vec) => project(site(x/151,y/151,z/151));
  const a = local([1,0,0]), b = local([0,1,0]), up = local([0,0,1]);
  const matrix = ({x,y}: ReturnType<typeof local>, vertical = false) => {
    const u = vertical ? b : a, v = vertical ? up : b;
    return "matrix("+[u.x-105,u.y-y0,v.x-105,v.y-y0,x,y].join(" ")+")";
  };
  // Keep identifiers outside the mechanism, including at steep bank angles.
  const labelAt = (x: number, y: number, body = false) => {
    const angle = orbit - (body ? angles[2] : 0) - Math.atan2(y,x);
    return {x:105+89*Math.cos(angle), y:106+89*Math.sin(angle)};
  };
  return {project, origin, local, depth, matrix, labelAt};
}

export function rotorLayers(data: Signals, view: ReturnType<typeof modelView>) {
  const boat = data.deviceType === "usv" || data.deviceType === "harbor-ais";
  const plane = data.deviceType === "fixed-wing";
  const vertical = boat || plane;
  const hubs = list(data.motors).flatMap(raw => {
    const part = obj(raw), id = String(part.id);
    const slot = ["M1","M2","M3","M4"].indexOf(id);
    const port = shaftSide.get(id);
    // M1 through M4 follow the same front-left, front-right, rear-left,
    // rear-right convention as the scene model. Do not infer from row order.
    const mount: Vec | undefined = boat ? (port == null ? undefined : [-61, port*26,-7]) :
      plane ? (slot === 0 ? [63,0,0] : undefined) :
      slot < 0 ? undefined : [slot<2 ? 35 : -35, slot%2 ? -35 : 35, 6];
    if (!mount) return [];
    const hub = view.local(mount);
    const root = view.local(boat ? [-40,mount[1],-7] : zero);
    return [{id, hub, root, rpm:num(part.rpm), vertical, radius:boat?10:23,
      transform:view.matrix(hub, vertical), label:view.labelAt(mount[0],mount[1],true)}];
  }).sort((a,b)=>a.hub.depth-b.hub.depth);
  return {boat, plane, hubs, far:hubs.filter(m=>m.hub.depth<0), near:hubs.filter(m=>m.hub.depth>=0)};
}
