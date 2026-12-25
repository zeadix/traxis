import { deg, fmt, graph, tag, type Draw, type Kit, type Label } from "./paint";
import { clamp, fix, mission, num, offset, rad, valid, type XY, footprint } from "./navigation";

function tape(z: Kit, edge: number, sign: number, width: number, height: number,
              value: unknown, step: number, label: string, unit: string) {
  const {tx, muted, ink, line, box, bg} = z;
  tx(edge + sign * width * 0.5, 15, label, 11, muted, 600, "center", width - 3);
  tx(edge + sign * width * 0.5, height - 10, unit, 11, muted);
  const mid = height * 0.5;
  if (valid(value)) {
    const center = Math.round(value / step);
    for (let i = -10; i <= 10; i++) {
      const v = (center + i) * step, y = mid - (v-value) / step * 12;
      // Leave a full line of clearance around the foreground value pill.
      if (y < 28 || y > height - 26 || Math.abs(y-mid)<19 || (sign < 0 && v < 0)) continue;
      const big = (center + i) % 2 === 0;
      line(edge + sign*3,y,edge+sign*(big?10:6),y,muted);
      if (big) tx(edge+sign*13, y, fmt(v,"",0), 11, muted, 500, sign < 0 ? "right" : "left", width - 16, false);
    }
  }
  box(edge + (sign<0 ? -width : 0),mid-13,width,26,ink,4);
  tx(edge + sign * width * .5,mid,fmt(value),width>58?17:14,bg,700,"center",width-6);
}

export const flight: Draw = (z, {data}) => {
  const {p, w, h, tx, line, box, circle, poly, muted, ink, bg, rule, blue, amber, word} = z;
  const top = h - 47, cx = w/2, y = top/2;
  const pad = clamp(w*.16, 48, 72), r = Math.min((w-2*pad-16)/2,top/2-7);
  const {pitch_deg: pitch, roll_deg: roll, heading_deg: heading} = data;
  tape(z, pad, -1, pad-3, top, data.airspeed_mps, 2, word("air"), "m/s");
  tape(z, w-pad, 1, pad-3, top, data.altitude_m, 5, word("altitude"), "m");
  circle(cx,y,r+3,bg,rule,2);
  if (valid(pitch) && valid(roll)) {
    const sky = "#176994", earth = "#8a542d", snow = "#ffffff";
    p.save();
    circle(cx,y,r);
    p.clip();
    p.translate(cx,y);
    p.rotate(-roll*rad);
    const shift = clamp(pitch,-90,90)*r/40;
    box(-r,-r,r*2,r*2,sky);
    box(-r,shift,r*2,r*4,earth);
    line(-r,shift,r,shift,snow,2);
    for (let n=-80;n<=80;n+=5) {
      if (!n || n%10!==0 && r<84) continue;
      const sy = shift - n*r/40;
      if (Math.abs(sy)>r*.66) continue;
      const length = n%10===0 ? r*.27 : r*.13;
      if (n<0) p.setLineDash([3,2]);
      line(-length,sy,length,sy,snow,1.25);
      p.setLineDash([]);
      if (n%10===0 && r>=65) {
        tx(length+5,sy,String(n),10,snow,600,"left",25,false);
        tx(-length-5,sy,String(n),10,snow,600,"right",25,false);
      }
    }
    for (const n of [-60,-45,-30,-20,-10,0,10,20,30,45,60]) {
      p.save(); p.rotate(n*rad);
      line(0,-r+3,0,-r+(n%30===0 ? 12:7),snow,1.7);
      p.restore();
    }
    p.restore();
    poly([[cx-5,y-r+13],[cx+5,y-r+13],[cx,y-r+4]],"#ffe159","#202935");
    for (const sign of [-1,1]) {
      for (const [c,b] of [["#202935",6],["#ffe159",3]] as const) {
        line(cx+sign*r*.65,y,cx+sign*r*.19,y,c,b);
        line(cx+sign*r*.19,y,cx+sign*r*.19,y+7,c,b);
      }
    }
    circle(cx,y,3.5,"#ffe159","#202935",1.5);
  } else tx(cx,y,word("horizon"),12,muted);
  const hw = Math.min(78,r*1.1);
  box(cx-hw/2,y+r-21,hw,22,ink,4);
  tx(cx,y+r-10,deg(heading),14,bg,700,"center",hw-5);
  if (w>415 && r < w*.22) {
    z.metric((pad+cx-r)/2,y, cx-r-pad-5, word("roll"),fmt(roll,"°"),blue,14);
    z.metric((w-pad+cx+r)/2,y, cx-r-pad-5, word("pitch"),fmt(pitch,"°"),amber,14);
  }
  z.strip([[word("ground"),fmt(data.groundspeed_mps," m/s")],
    [word("climb"),fmt(data.climb_mps," m/s"),blue],
    [word("relative"),fmt(data.relative_alt_m," m")],[word("agl"),fmt(data.agl_m," m")]]);
};

export const route: Draw = (z, props) => {
  const {w,h,word,blue,mint,muted,rule,tx,line,circle,pointer} = z;
  const {data, history} = props;
  const high = Math.max(62,h*.46);
  const origin = fix(data);
  const plan = mission(data);
  const home = offset(origin,plan.origin);
  const route = plan.points.map(point=>offset(origin,point));
  const track = history.map(row=>offset(origin,fix(row.data)));
  let east = 0, west = 0, north = 0, south = 0;
  for (const v of [home,...route,...track]) if (v) {
    east=Math.max(east,v[0]); west=Math.min(west,v[0]); north=Math.max(north,v[1]); south=Math.min(south,v[1]);
  }
  const scale = Math.min((w-48)/Math.max(1,east-west),(high-26)/Math.max(1,north-south));
  const map = (v:XY): XY => [w*.5+(v[0]-(east+west)/2)*scale,high*.5-(v[1]-(north+south)/2)*scale];
  for(let x=14;x<w;x+=34) line(x,0,x,high,rule,.5);
  for(let y=12;y<high;y+=34) line(0,y,w,y,rule,.5);
  if (origin) {
    for (const points of [route,track]) {
      const planned = points === route;
      z.p.setLineDash(planned?[4,4]:[]);
      let prev: XY | undefined;
      points.forEach((point,i)=>{
        if (!point) { prev=undefined; return; }
        const xy = map(point);
        if (prev && (planned || history[i].t - history[i-1].t <= 1)) line(...prev,...xy,planned?muted:blue,planned?1.5:2.4);
        prev=xy;
      });
    }
    // A dashed stroke belongs to the planned path only. Both paths are
    // under the waypoint symbols, even after crossing a waypoint twice.
    for (const point of route) if (point) circle(...map(point),3,z.bg,muted,1.5);
    if (home) {
      const [x,y]=map(home);
      z.box(x-8,y-8,16,16,z.ink,3);
      tx(x,y,"H",11,z.bg,600);
    }
    pointer(...map([0,0]),10,data.heading_deg,blue);
    const focus = props.selected==="home" ? home : route.find((_,i)=>props.selected==="wp:"+(i+1));
    if (focus) circle(...map(focus),13,undefined,z.amber,2.5);
    tx(11,12,"↑ N",11,muted,650,"left");
    tx(w-10,12,word("home")+" "+fmt(home && Math.hypot(...home)," m"),11,muted,600,"right");
  } else tx(w/2,high/2,word("noFix"),12,muted);
  tx(10,high+14,word("altitude")+" "+fmt(data.altitude_m," m"),12,blue,600,"left",w*.47);
  tx(w-10,high+14,word("target")+" "+fmt(data.target_alt_m," m"),12,mint,600,"right",w*.47);
  graph(z,props,high+31,h-20,[{color:blue, read:d=>num(d.altitude_m)},{color:mint,read:d=>num(d.target_alt_m)}]);
};

const stateKeys = ["mode","armed","failsafe","landed","fix_type","estimator","requested_mode"] as const;
function stateValue(key: typeof stateKeys[number], v: unknown, word: Kit["word"]) {
  if (typeof v !== "boolean") return tag(v);
  if (key === "armed") return word(v?"armed":"locked");
  if (key === "landed") return word(v?"landed":"flying");
  return word(v?"active":"normal");
}
export function events(history: Parameters<Draw>[1]["history"], word: Kit["word"]) {
  const changes: {t:number; text:string}[] = [];
  for (let i=history.length-1;i>0 && changes.length<48;i--) {
    const {t,data}=history[i], prev = history[i-1];
    for (const key of stateKeys) {
      if (data[key]==null || prev.data[key]==null || data[key]===prev.data[key] || t-prev.t>1) continue;
      const label: Label = key==="requested_mode"?"requested":key==="armed"?"arming":key==="landed"?"flight":key==="fix_type"?"fix":key==="estimator"?"estimated":key;
      changes.push({t,text:word(label)+" · "+stateValue(key,data[key],word)});
    }
  }
  return changes;
}

export const health: Draw = (z, {data,history}) => {
  const {w,h,word,tx,line,metric,ink,muted,mint,red,blue,rule} = z;
  const sh = clamp(h/3.8,40,61), col = w/3;
  const state = (key:typeof stateKeys[number]) => stateValue(key,data[key],word);
  metric(.5*col,sh*.5,col-10,word("mode"),state("mode"),blue);
  metric(1.5*col,sh*.5,col-10,word("arming"),state("armed"),ink);
  metric(2.5*col,sh*.5,col-10,word("failsafe"),state("failsafe"),data.failsafe===true?red:ink);
  line(10,sh,w-10,sh,rule);
  metric(.5*col,sh*1.5,col-10,word("satellites")+" / "+word("fix"),tag(data.sats)+" / "+state("fix_type"),ink,14);
  metric(1.5*col,sh*1.5,col-10,word("estimated"),state("estimator"),ink,14);
  metric(2.5*col,sh*1.5,col-10,word("requested"),state("requested_mode"),ink,14);
  line(10,sh*2,w-10,sh*2,rule);
  tx(12,sh*2+15,word("changes"),11,muted,600,"left");
  tx(w-12,sh*2+15,state("landed"),11,mint,650,"right");
  const items = events(history,word);
  if (!items.length) tx(w/2,sh*2+37,word("noEvent"),12,muted);
  const rows = Math.floor((h-sh*2-23)/21);
  items.slice(0,rows).forEach((event,i)=>{
    const y=sh*2+37+i*21;
    z.circle(15,y,3,blue);
    tx(24,y,fmt(event.t," s",2),11,blue,600,"left",65);
    tx(96,y,event.text,12,ink,500,"left",w-105);
  });
};

export const gimbal: Draw = (z, {data}) => {
  const {w,h,p,word,tx,line,rule,mint,blue,muted,ink,poly} = z;
  const area = h-46, w1 = w*.42, r = Math.min(w1*.38,area*.34);
  const pitch = num(data.gimbal_pitch_deg), yaw = num(data.gimbal_yaw_deg);
  p.save();
  p.translate(w1/2,area/2-2);
  z.circle(0,0,r+4,z.fill,rule);
  for (let a=-90;a<=90;a+=15) {
    const pt = (l:number): XY => [l*Math.cos(a*rad),-l*Math.sin(a*rad)];
    line(...pt(r+4),...pt(r+(a%45===0?10:7)),muted);
  }
  if (pitch != null) {
    p.rotate(-pitch*rad);
    line(0,0,r+10,0,blue,2);
    z.box(-r*.62,-r*.46,1.12*r,.92*r,ink,r*.2);
    z.box(.32*r,-.34*r,r*.38,r*.68,muted,3);
    line(.59*r,-.29*r,.59*r,.29*r,mint,3);
    z.circle(-r*.06,0,r*.23,z.fill);
    z.circle(-r*.06,0,r*.13,muted);
  }
  p.restore();
  line(w1,10,w1,area-10);
  const result=footprint(data);
  const x=w1+(w-w1)/2, y=area/2+7;
  const title=!result?"noView":result.points?"footprint":result.open?"noIntersect":"noGround";
  tx(x,13,word(title),11,muted,600,"center",w-w1-5);
  if (result) {
    const points=result.points ?? result.rays.map(([n,e]):XY=>[e,n]);
    const size=Math.min((w-w1)/2-13,area/2-20);
    const scale=size/Math.max(.01,...points.map(([e,n])=>Math.max(Math.abs(e),Math.abs(n))));
    const xy=points.map(([e,n]):XY=>[x+e*scale,y-n*scale]);
    line(x-size,y,x+size,y);line(x,y-size,x,y+size);
    p.save();p.globalAlpha=.12;
    poly(xy,blue);
    p.restore();
    for (const point of xy) line(x,y,...point,rule);
    for (let i=0;i<4;i++) line(...xy[i],...xy[(i+1)%4],blue,1.8);
    z.pointer(x,y,9,data.heading_deg,ink);
    tx(w-8,area-11,"↑ N",10,muted,550,"right");
  } else tx(x,y,"—",22,muted);
  z.strip([[word("yaw"),fmt(yaw,"°")],[word("pitch"),fmt(pitch,"°")],[word("roll"),fmt(data.gimbal_roll_deg,"°")]]);
};
