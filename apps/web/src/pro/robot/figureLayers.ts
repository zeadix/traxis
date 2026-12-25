import type { Foot, Vec } from "./analysis.ts";

// Horizontal depth in the axonometric instrument. The camera looks across
// the ground towards -X,+Y. Elevation moves joints up, not across the deck.
export const depth = (p: Vec) => .54 * p[0] - .84 * p[1];
export const nearSide = (left?: Vec, right?: Vec, depthAt = depth) =>
  left && right && depthAt(left) > depthAt(right) ? 0 : 1;

export function legLayers(feet: Foot[], body?: Vec, depthAt = depth) {
  const order = feet.filter((f): f is Foot & { position: Vec } => !!f.position)
    .sort((a,b) => depthAt(a.hip ?? a.position) - depthAt(b.hip ?? b.position));
  // Compare the two ends of the same axle. Comparing each hip to the
  // centroid lets a long chassis put its far front knee through the lid.
  const byId = new Map(feet.map(f => [f.id, f]));
  let near: "L" | "R" | undefined;
  for (const axle of ["F", "R", "M", ""]) {
    const a = byId.get(axle+"L"), b = byId.get(axle+"R");
    if (a?.hip && b?.hip) {
      near = nearSide(a.hip,b.hip,depthAt) ? "R" : "L";
      break;
    }
  }
  const front = (f: Foot) => near && /^[FMR]?[LR]$/.test(f.id) ?
    f.id.endsWith(near) : !body || !f.hip || depthAt(f.hip) >= depthAt(body);
  return { order, far: order.filter(f=>!front(f)), near: order.filter(front),
    farTrack: near==="L" ? "R" : "L", nearTrack: near ?? "R" };
}

type Pt = [number,number];
type Anchor = {id:string; toe:Pt; hip?:Pt; knee?:Pt; radius:number};

// Find free space next to the contact instead of writing over another leg.
// Fixed candidate order keeps the default label under the contact as it moves.
export function footMarkers(anchors: Anchor[], tracked:boolean) {
  const obstacles: {a:Pt;b:Pt;r:number}[]=[];
  for(const {id,hip,knee,toe,radius} of anchors) {
    obstacles.push({a:toe,b:toe,r:radius});
    if(hip && knee && !tracked) obstacles.push({a:hip,b:knee,r:9},{a:knee,b:toe,r:6});
    if(tracked && hip) obstacles.push({a:hip,b:toe,r:9});
    if(tracked && id.startsWith("F")) {
      const rear=anchors.find(a=>a.id==="R"+id.slice(1));
      if(rear) obstacles.push({a:rear.toe,b:toe,r:25});
    }
  }
  return anchors.map(({id,toe:[x,y],radius})=>{
    const w=5+3.5*Math.min(id.length,6), d=radius+10, side=x<160?-1:1;
    const choices=tracked ? [[d+3,0],[d,-d],[0,-d],[0,d],[2*d,0],[3*d,0]] :
      [[0,d],[d,d*.7],[d,0],[-d,d*.7],[-d,0]];
    const blocked=(p:Pt)=>obstacles.some(({a,b,r})=>{
      const dx=b[0]-a[0],dy=b[1]-a[1],u=p[0]-a[0],v=p[1]-a[1];
      const t=Math.min(1,Math.max(0,(dx*u+dy*v)/(dx*dx+dy*dy||1)));
      return ((u-dx*t)/(w+r))**2 + ((v-dy*t)/(8+r))**2 < 1;
    });
    const candidates=choices.map(([dx,dy]):Pt=>[
      Math.min(316-w,Math.max(4+w,x+dx*side)),Math.min(210,Math.max(10,y+dy))
    ]);
    let at=candidates.find(p=>!blocked(p));
    // A raised hexapod knee can hide every nearby slot. Search down
    // between the links before falling back to the contact's normal label.
    for(let row=1;!at && row<=3;row++) {
      for(let col=0;col<=8;col++) {
        const u=x+Math.ceil(col/2)*d*.6*(col%2?side:-side), v=y+row*d;
        if(u>w && u<320-w && v<=210 && !blocked([u,v])) {at=[u,v];break;}
      }
    }
    at??=candidates[0];
    obstacles.push({a:at,b:at,r:w});
    return {id,x:at[0],y:at[1]+4,from:[x,y] as Pt,leader:Math.hypot(x-at[0],y-at[1])>d+6};
  });
}
