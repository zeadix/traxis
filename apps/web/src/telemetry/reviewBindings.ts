import type { DataSource } from "../datasource";
import type { GeoBinding, SignalBinding } from "../scene/trackLinks";

// Recognize a demo through its own in-memory identity, never by matching a user URL.
const roles = new WeakMap<object, "tracking" | "regression" | "candidate">();
export function markReview(ds:DataSource, role:"tracking" | "regression" | "candidate") {
  roles.set(ds.recordingIdentity ?? ds, role);
}
export function reviewRole(ds?:DataSource|null) {
  return ds && roles.get(ds.recordingIdentity ?? ds);
}

const targets = {topic:"/tracking/targets",array:"entities",id:"id",matchId:""};
export const trackGeo:GeoBinding = {...targets,lat:"latitude",lon:"longitude"};
export const trackField:SignalBinding = {...targets,value:"distance_m"};
export const truthField = {topic:"/truth/adjacent",path:"distance_m"};
export const candidateField = {topic:"/candidate/side_car",path:"range_m"};
