import { AuditLimit } from "./eventAudit.ts";
import type { ReviewEvent } from "../EventTrack";

type Edge = {at:number; parent:string; child:string; fixed:boolean};
type Intrinsics = {width:number; height:number; k?:number[]; K?:number[]; d?:number[]; D?:number[]};
type Labels = {stale:string; disconnected:string; cycle:string; badCalibration:string; noCalibration:string};
type Output = (event:ReviewEvent)=>void;

export function validCalibration(input:unknown) {
  const c=input as Intrinsics;
  const k=c?.k??c?.K, d=c?.d??c?.D;
  return !!(Number.isInteger(c?.width) && c.width>0 && Number.isInteger(c.height) && c.height>0 &&
    Array.isArray(k) && k.length===9 && k.every(Number.isFinite) && k[0]>0 && k[4]>0 && k[8]!==0 &&
    (d===undefined || (Array.isArray(d) && d.every(Number.isFinite))));
}
function report(emit:Output,label:string,from:number,to:number) {
  emit({kind:"health",from,at:from,to,original:from,clock:"log",label});
}

// Calibration remains in force until replaced. A bad update must revoke the
// old matrix rather than extending it across the invalid range.
export function calibrationIntervals(rows:{at:number;valid:boolean}[],topic:string,from:number,end:number,w:Labels,emit:Output) {
  let problem=w.noCalibration;
  for (const {at,valid} of rows.sort((a,b)=>a.at-b.at)) {
    const next=valid?"":w.badCalibration;
    if (next===problem) continue;
    if (problem && at>from) report(emit,topic+" · "+problem,from,at);
    from=at;
    problem=next;
  }
  if (problem) report(emit,topic+" · "+problem,from,end);
}

// A transform has a single parent. Detect the lowest shared ancestor without
// requiring unrelated transforms above it to be fresh.
function path(graph:Map<string,Edge>,fixed:string,target:string,ttl:number) {
  const seen=new Map<string,number>();
  let deadline=Infinity;
  for (let node=fixed;;) {
    if (seen.has(node)) return {cycle:true};
    seen.set(node,deadline);
    const e=graph.get(node);
    if (!e) break;
    if (!e.fixed) deadline=Math.min(deadline,e.at+ttl);
    node=e.parent;
  }
  const visited=new Set<string>();
  deadline=Infinity;
  for (let node=target;;) {
    if (visited.has(node)) return {cycle:true};
    if (seen.has(node)) return {expires:Math.min(deadline,seen.get(node)!)};
    visited.add(node);
    const e=graph.get(node);
    if (!e) return {};
    if (!e.fixed) deadline=Math.min(deadline,e.at+ttl);
    node=e.parent;
  }
}

export function transformIntervals(rows:Edge[],start:number,end:number,ttl:number,fixed:string,target:string,w:Labels,emit:Output) {
  const graph=new Map<string,Edge>();
  const pair=fixed && target;
  const describe=fixed+" ↔ "+target+" · ";
  let problem=pair?w.disconnected:"", from=start, expires=Infinity;
  function transition(at:number,next:string) {
    if (problem===next) return;
    if (problem && from<at) report(emit,describe+problem,from,at);
    problem=next;
    from=at;
  }
  function stale(edge:Edge|undefined,to:number) {
    if (edge && !edge.fixed && edge.at+ttl<to) report(emit,edge.parent+" → "+edge.child+" · "+w.stale,edge.at+ttl,to);
  }
  rows.sort((a,b)=>a.at-b.at);
  for (let i=0;i<rows.length;) {
    const at=rows[i].at;
    if (expires<at) transition(expires,w.stale);
    do {
      const edge=rows[i++];
      if (!pair) stale(graph.get(edge.child),at);
      graph.set(edge.child,edge);
      if (graph.size>4096) throw new AuditLimit();
    } while (rows[i]?.at===at);
    if (pair) {
      const state=path(graph,fixed,target,ttl);
      expires=state.expires??Infinity;
      transition(at,state.cycle?w.cycle:state.expires===undefined?w.disconnected:expires<=at?w.stale:"");
      if (expires<=at) expires=Infinity;
    }
  }
  if (!pair) {
    for (const e of graph.values()) stale(e,end);
    return;
  }
  if (expires<end) transition(expires,w.stale);
  if (problem) report(emit,describe+problem,from,end);
}
