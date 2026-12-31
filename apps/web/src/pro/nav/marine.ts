import type { ProProps, Signals } from "../types";
import { beamScan, binSpacing, clamp, cpa, delta, fix, list, num, offset, rad, targets, valid, velocity, type XY } from "./navigation";
import { compass, deg, fmt, graph, type Draw, type Kit } from "./paint";

export const helm: Draw = (z, {data,settings}) => {
  const {w,h,p,word,mint,blue,amber,muted,ink,tx,line,poly,metric} = z;
  const {heading_deg:hdg,cog_deg:cog,magnetic_heading_deg:mag} = data;
  const wide = w > 305, x = wide ? w*.36 : w*.315, y=h*.5;
  const r = Math.min(wide?w*.32:w*.285,h*.45);
  const radius=compass(z,x,y,r);
  if (valid(cog)) {
    p.save();
    p.translate(x,y);
    p.rotate(cog*rad);
    p.setLineDash([5,3]);
    line(0,0,0,-radius,mint,2);
    p.restore();
    z.circle(x+(r-6)*Math.sin(cog*rad),y-(r-6)*Math.cos(cog*rad),4,mint,z.bg);
  }
  if (valid(hdg)) {
    p.save();
    p.translate(x,y);
    p.rotate(hdg*rad);
    const a=radius*.76;
    line(0,0,0,-radius,blue,2);
    poly([[0,-a],[.275*a,-.42*a],[.27*a,.77*a],[-.27*a,.77*a],[-.275*a,-.42*a]],blue,ink,1.5);
    poly([[0,-a*.8],[.16*a,-.3*a],[-.16*a,-.3*a]],z.bg);
    z.box(-.16*a,.02*a,.32*a,.28*a,z.bg,1);
    poly([[-4,-r+7],[4,-r+7],[0,-r]],blue);
    p.restore();
  } else tx(x,y,"—",17,muted);
  const start=x+r+8, col=(w-start)*.5, row=h/3;
  line(start,10,start,h-10);
  const knots=settings.speedUnit!=="m/s";
  const speed = (v:unknown)=>fmt(valid(v)? v*(knots?3600/1852:1) : undefined);
  const unit=knots?"kn":"m/s";
  const size = clamp(col*.27,12,21);
  metric(start+col*.5,row*.5,col-3,word("heading"),deg(hdg),blue,size);
  metric(start+col*1.5,row*.5,col-3,"COG",deg(cog),mint,size);
  metric(start+col*.5,row*1.5,col-3,"SOG · "+unit,speed(data.groundspeed_mps),ink,size);
  metric(start+col*1.5,row*1.5,col-3,"STW · "+unit,speed(data.stw_mps),ink,size);
  metric(start+col*.5,row*2.5,col-3,word("turn"),fmt(data.turn_dps,"°/s"),amber,size*.9);
  metric(start+col*1.5,row*2.5,col-3,word("magnetic"),deg(mag),ink,size*.9);
};

function screw(z:Kit, x:number,y:number,r:number,rpm:unknown) {
  const {p,tx,muted,mint,blue,ink,bg} = z;
  // A speed glyph, not a rotor phase estimate. Blade count is illustrative.
  z.circle(x,y,r+2,z.fill,z.rule);
  if (!valid(rpm)) return tx(x,y,"—",12,muted);
  p.save();
  p.translate(x,y);
  p.rotate((rpm < 0 ? -1 : 1)*.42);
  if (rpm < 0) p.scale(-1,1);
  for(let i=0;i<3;i++) {
    p.rotate(2*Math.PI/3);
    p.beginPath();
    p.moveTo(0,0);
    p.bezierCurveTo(-.44*r,-.27*r,-.55*r,-r,0,-r*.89);
    p.bezierCurveTo(.83*r,-.7*r,.09*r,-.28*r,0,0);
    p.fillStyle=rpm===0?muted:rpm>0?blue:mint;
    p.fill();
  }
  z.circle(0,0,.22*r,ink,bg,1);
  p.restore();
}

// The dial reads the measured rudder angle directly. Wheel travel cannot be
// inferred from it without a steering ratio. The outer tick is the set point.
function rudderDial(z:Kit, x:number, y:number, r:number, actual?:number, command?:number) {
  const {p, line, circle, bg, muted, blue, amber, ink} = z;
  p.save();
  p.translate(x,y);
  p.lineCap="round";
  circle(0,0,r*.71,z.fill,muted,2);
  line(0,-r*1.04,0,-r*.94,muted,2);
  if(command!=null) {
    p.save();
    p.rotate(command*rad);
    z.poly([[-4,-r*1.14],[4,-r*1.14],[0,-r*.92]],amber);
    p.restore();
  }
  if(actual!=null) {
    p.rotate(actual*rad);
    for(let i=0;i<8;i++) {
      line(0,0,0,-r*.84,i===0?blue:muted,i===0?3:2);
      circle(0,-r*.84,r*.07,i===0?blue:ink);
      p.rotate(Math.PI/4);
    }
    circle(0,0,r*.15,bg,ink,1.5);
    circle(0,0,r*.07,blue);
  } else z.tx(0,0,"—",14,muted);
  p.restore();
}

export const drive: Draw = (z, {data,settings}) => {
  const {p,w,h,word,ink,muted,blue,mint,amber,rule,fill,bg,tx,line,poly,box} = z;
  const area=h-48, x=w/2, y=area*.5;
  const r=Math.min(area*.44,w*.202);
  const mode=settings.driveType&&settings.driveType!=="automatic"?settings.driveType:data.drive;
  const twin = mode==="differential" || mode==="twin" || mode!=="single" && (valid(data.port_rpm) || valid(data.starboard_rpm));
  const noRudder = mode==="differential";
  const rudder = num(data.rudder_deg), target=num(data.target_rudder_deg);
  // Hull and aft propulsors.
  p.save();
  p.translate(x,y);
  p.beginPath(); p.moveTo(0,-r);
  for(const side of [1,-1]){
    if(side<0) p.moveTo(0,-r);
    p.quadraticCurveTo(side*r*.42,-r*.73,side*r*.4,-r*.17);
    const stern=twin?.48:.36;
    p.lineTo(side*r*.33,r*stern); p.lineTo(0,r*stern);
  }
  p.fillStyle=fill;p.fill();p.strokeStyle=muted;p.lineWidth=1.8;p.stroke();
  poly([[0,-.75*r],[r*.28,-.31*r],[-r*.28,-.31*r]],blue);
  box(-.255*r,-.24*r,.51*r,.49*r,ink,4);
  line(-.16*r,-.12*r,.16*r,-.12*r,bg,1.4);
  line(-.16*r,.12*r,.16*r,.12*r,bg,1);
  if (twin) {
    for (const side of [-1,1]) {
      line(side*.445*r,-r*.41,side*r*.445,r*.45,muted,Math.max(2,r*.1));
      screw(z,side*r*.38,r*.71,r*.19,side<0?data.port_rpm:data.starboard_rpm);
    }
  } else screw(z,0,r*.54,r*.14,data.shaft_rpm);
  if (!noRudder) {
    const pivot=twin?.56:.75;
    for (const [angle,color] of [[target,amber],[rudder,blue]] as const) {
      if (angle==null) continue;
      // The longer set point remains visible when tracking error is small.
      const length=r*(1.04-pivot)*(color===blue?.76:1);
      line(0,r*pivot,length*Math.sin(angle*rad),r*pivot+length*Math.cos(angle*rad),color,color===blue?4:2);
    }
    if(rudder!=null || target!=null) z.circle(0,r*pivot,2,ink,bg);
  }
  p.restore();
  const half=w*.245;
  const shaftValues=twin?[data.port_rpm,data.starboard_rpm]:[data.shaft_rpm,data.thruster_rpm];
  const max=Math.max(1000,...shaftValues.map(n=>Math.abs(num(n)??0)));
  shaftValues.forEach((rpm,i)=>{
    const cx=i?w*.8:w*.2;
    const label=twin?(i?"starboard":"port"):(i?"thruster":"shaft");
    if (!twin && i===1) {
      rudderDial(z,cx,y-7,Math.min((y-10)/1.14,w*.133),rudder,target);
      tx(cx,area-9,word(label)+" "+fmt(rpm," rpm",0),11,muted,550,"center",w*.31);
      return;
    }
    tx(cx,y-27,word(label),12,muted,550);
    tx(cx,y-4,fmt(rpm,"",0),clamp(w*.057,15,27),ink,700,"center",half);
    tx(cx,y+14,"rpm",10.5,muted);
    box(cx-half*.5,y+26,half,5,rule,2);
    if(valid(rpm)) box(cx,y+26,half*.5*rpm/max,5,rpm>=0?blue:mint,2);
    line(cx,y+23,cx,y+34,muted);
  });
  const diff=valid(data.port_rpm)&&valid(data.starboard_rpm)?data.port_rpm-data.starboard_rpm:undefined;
  const error=valid(data.heading_deg)&&valid(data.target_heading_deg)?delta(data.heading_deg-data.target_heading_deg):undefined;
  z.strip(noRudder ? [[word("difference"),fmt(diff," rpm",0),blue],[word("target"),deg(data.target_heading_deg)],
    [word("steerError"),fmt(error,"°"),amber]]
    : [[word("rudder"),fmt(rudder,"°"),blue],[word("rudderTarget"),fmt(target,"°"),amber],[word("steerError"),fmt(error,"°")]]);
};

export function vessels(props:ProProps) {
  return targets(props.data,num(props.settings.aisExpiry)??30);
}

export const ais: Draw = (z,props) => {
  const {w,h,tx,p,line,rule,muted,ink,blue,mint,amber,word,pointer} = z;
  const {data,history,selected} = props;
  const ships = vessels(props);
  const ship = ships.find(item=>item.id===selected) ?? ships[0];
  const origin=fix(data);
  const r=Math.min(w*.25,h*.445), x=w*.275,y=h*.5;
  line(x-r,y,x+r,y);
  line(x,y-r,x,y+r);
  for (const b of [.33,.66,1]) z.circle(x,y,r*b,undefined,rule,b===1?1.6:1);
  tx(x,y-r+9,"N",11,muted,600);
  let scaleLimit=30;
  for (const row of ships) if(row.range!=null) scaleLimit=Math.max(scaleLimit,row.range);
  const scale = r*.87/scaleLimit;
  const xy=([e,n]:XY):XY=>[x+e*scale,y-n*scale];
  let minimum=Infinity, previous:XY|undefined;
  if (ship) {
    const expiry=num(props.settings.aisExpiry)??30;
    for(const row of history) {
      const sample=targets(row.data,expiry).find(item=>item.id===ship.id);
      if (sample?.range != null) minimum=Math.min(minimum,sample.range);
      const v=sample && !sample.stale ? offset(origin,fix(sample.row)) : undefined;
      if (previous && v && Math.hypot(...previous)<r/scale && Math.hypot(...v)<r/scale)
        line(...xy(previous),...xy(v),mint,1.6);
      previous=v;
    }
  }
  // Own ship and contact glyphs must occlude every range line and vector,
  // including those from later rows. Clip long vectors before the readouts.
  p.save();
  z.circle(x,y,r);
  p.clip();
  if (ship?.rel) {
    p.setLineDash([3,4]);line(x,y,...xy(ship.rel),mint);p.setLineDash([]);
  }
  const ownVelocity=velocity(data);
  let vectors=false;
  for (const row of ships) {
    if(!row.rel) continue;
    const [u,v]=xy(row.rel);
    const active=row===ship;
    const velocityVector=velocity(row.row);
    if (velocityVector && ownVelocity && !props.live && data.source_clock!=="sequence") {
      const east=velocityVector[0]-ownVelocity[0],north=velocityVector[1]-ownVelocity[1];
      const seconds=Math.min(8,r*.34/scale/Math.max(.1,Math.hypot(east,north)));
      const dx=scale*east*seconds,dy=-scale*north*seconds;
      if(Math.hypot(dx,dy)>8){
        const color=active?mint:muted;
        line(u,v,u+dx,v+dy,color,1.5);
        pointer(u+dx,v+dy,5,Math.atan2(east,north)/rad,color);
        vectors=true;
      }
    }
  }
  p.restore();
  for (const row of ships) {
    if(row.rel && row!==ship) pointer(...xy(row.rel),8,row.row.cog_deg,muted);
  }
  if(ship?.rel) pointer(...xy(ship.rel),8,ship.row.cog_deg,mint);
  if(origin) pointer(x,y,9,data.heading_deg,blue);
  else tx(x,y,word("noFix"),11,muted);
  if(ship?.rel) z.circle(...xy(ship.rel),11,undefined,mint,1.3);
  if(vectors)tx(8,h-9,word("relativeVector"),10,muted,500,"left",w*.46);
  const start=w*.55, width=w-start-9, step=h/5;
  const estimate=ship && !props.live && data.source_clock!=="sequence" ? cpa(data,ship.row,ship.rel) : undefined;
  tx(start,step*.45,ship?.id??word("noTarget"),clamp(width*.115,12,18),ink,650,"left",width);
  const metric=(i:number,title:string,value:string,color=ink)=>{
    tx(start,step*i+3,title,10.5,muted,550,"left",width);
    tx(start,step*i+step*.55,value,clamp(step*.42,12,18),color,650,"left",width);
  };
  metric(1,word("distance"),ship?.stale?word("expire"):fmt(ship?.range," m"),ship?.stale?amber:mint);
  metric(2,word("minimum"),fmt(minimum," m"));
  metric(3,"CPA · "+word("constant"),props.live ? word("live"):fmt(estimate?.metres," m"));
  metric(4,"TCPA",fmt(estimate?.seconds," s"));
};

export const depthValue=(d:Signals)=>d.depth_valid!==false && valid(d.depth_m) && d.depth_m>=0 ? d.depth_m : undefined;
export function shallow(props:ProProps) {
  let value=Infinity, t:number|undefined;
  for(const point of props.history) {
    if (point.data.depth_ref !== props.data.depth_ref) continue;
    const n=depthValue(point.data);
    if (n!=null && n<value) {value=n; t=point.t;}
  }
  return {value,t};
}

export const depth: Draw = (z,props) => {
  const {data}=props;
  const {word,w,h,blue,muted,metric}=z;
  const ref=data.depth_ref;
  const label=ref==="keel"||ref==="transducer"||ref==="surface" ? word(ref):word("reference");
  metric(w*.17,23,w*.31,label,fmt(depthValue(data)," m",2),blue);
  metric(w*.5,23,w*.31,word("offset"),fmt(data.depth_offset_m," m"));
  metric(w*.83,23,w*.31,word("shallow"),fmt(shallow(props).value," m",2),muted);
  graph(z,props,54,h-21,[{read:d=>d.depth_ref===ref?depthValue(d):undefined,color:blue}],true);
  const start=props.history[0]?.t;
  if(start!=null&&props.t>start){
    let label=false;
    for(let i=props.history.length-1;i>0;i--){
      if(props.history[i-1].data.depth_ref===props.history[i].data.depth_ref)continue;
      const x=43+(w-53)*(props.history[i].t-start)/(props.t-start);
      z.p.setLineDash([3,3]);z.line(x,54,x,h-21,z.amber,1.5);z.p.setLineDash([]);
      if(!label)z.tx(x,62,word("datumChange"),11,z.amber,650,x>w/2?"right":"left",w*.36);
      label=true;
    }
  }
};

// Normalized intensity palette for a single, calibrated range line per ping.
const heat = Array.from({length:256},(_,i)=>{
  const t=i/255;
  const mix=(lo:number,hi:number,f:number)=>Math.round(lo+(hi-lo)*f);
  const stops=[[9,22,47],[18,64,119],[0,178,190],[251,208,93],[255,248,218]];
  const n=Math.min(3,Math.floor(t*4)), f=t*4-n;
  return stops[n].map((low,k)=>mix(low,stops[n+1][k],f));
});

const buffers = new WeakMap<CanvasRenderingContext2D, HTMLCanvasElement>();
const palette=heat.map(c=>"rgb("+c.join(",")+")");
export const fanRadius=(w:number,h:number)=>Math.max(1,Math.min(w*.5-12,h-58));
export function fan(z:Kit,props:ProProps,cursor:number) {
  const scan=beamScan(props.data);
  const {p,w,h,tx,word,muted,ink}=z;
  if(!scan) {
    tx(w/2,h/2,word("beamData"),12,muted,500,"center",w-20);
    return;
  }
  const {beams,count,spacing}=scan;
  const r=fanRadius(w,h),cx=w*.5,cy=30;
  const maxAngle=Math.max(Math.abs(beams[0].start),Math.abs(beams.at(-1)!.end));
  const cursorBin=clamp(Math.floor(count*cursor),0,count-1);
  let peak:number|undefined;
  for(const {start,end,echo} of beams) {
    const value=echo[cursorBin];
    if(valid(value)&&value>=0&&value<=1)peak=Math.max(value,peak??value);
    // Radial bins smaller than a screen pixel are combined by peak intensity
    // within that beam, retaining narrow returns while keeping angles separate.
    const step=Math.max(1,Math.ceil(count/(2*r)));
    for(let i=0;i<count;i+=step){
      const last=Math.min(count,i+step);
      let level=-1;
      for(let j=i;j<last;j++){
        const amplitude=echo[j];
        if(valid(amplitude)&&amplitude>=0&&amplitude<=1)level=Math.max(level,amplitude);
      }
      if(level<0)continue;
      const a=(90-end)*rad,b=(90-start)*rad;
      p.beginPath();
      p.arc(cx,cy,r*last/count,a,b);
      p.arc(cx,cy,r*i/count,b,a,true);
      p.closePath();
      p.fillStyle=palette[Math.round(255*level)];p.fill();
    }
  }
  const sweep=(radius:number)=>{
    p.beginPath();p.arc(cx,cy,radius*r,(90-maxAngle)*rad,(90+maxAngle)*rad);
    p.stroke();
  };
  p.save();
  p.setLineDash([3,3]);p.strokeStyle=muted;p.lineWidth=1;
  for(const f of [.25,.5,.75,1])sweep(f);
  p.setLineDash([]);p.strokeStyle="#ffffff";p.lineWidth=1.5;sweep((cursorBin+.5)/count);
  p.restore();
  tx(8,13,word("range")+" "+fmt(spacing*count," m"),11,muted,550,"left",w*.35);
  tx(w-8,13,fmt(cursorBin*spacing," m",2)+" · "+word("peak")+" "+fmt(peak==null?undefined:peak*100,"%",0),11,ink,600,"right",w*.6);
  tx(12,h-14,word("port")+" "+fmt(beams[0].start,"°"),11,muted,550,"left",w*.38);
  tx(w/2,h-14,"× "+beams.length,11,ink,650);
  tx(w-12,h-14,word("starboard")+" "+fmt(beams.at(-1)!.end,"°"),11,muted,550,"right",w*.38);
}

export function sonar(z: Kit, props: ProProps, cursor:number) {
  const {data,history,t} = props;
  const {p,w,h,tx,muted,line,word} = z;
  const left=43,top=28,bottom=h-20,right=w-10;
  const spacing = binSpacing(data);
  const bins = list(data.sonar), count = bins.length;
  const start=history[0]?.t ?? t;
  if (!spacing || !count || !bins.some(valid) || count>8192 || !valid(spacing*count)) {
    tx(w/2,h/2,word("sonarData"),12,muted,500,"center",w-20);
    return;
  }
  const range=count*spacing;
  const index=clamp(Math.floor(cursor*count),0,count-1);
  const intensity=num(bins[index]);
  tx(8,13,word("range")+" "+fmt(range," m"),11,muted,550,"left",w*.35);
  tx(w-8,13,fmt(index*spacing," m",2)+" · "+word("echo")+" "+fmt(intensity != null && intensity >= 0 && intensity <= 1 ? intensity*100 : undefined,"%",0),11,z.ink,600,"right",w*.6);
  let buffer=buffers.get(p);
  if (!buffer) {buffer=document.createElement("canvas");buffers.set(p,buffer);}
  const rows=Math.max(1,Math.min(count,Math.floor((bottom-top)*2)));
  const columns=Math.max(1,history.length);
  if(buffer.width!==columns)buffer.width=columns;
  if(buffer.height!==rows)buffer.height=rows;
  const ctx=buffer.getContext("2d");
  if(!ctx)return;
  const pixels=ctx.createImageData(columns,rows);
  let sample=0;
  for(let x=0;x<columns;x++) {
    const time=start+(t-start)*x/Math.max(1,columns-1);
    while(sample+1<history.length && history[sample+1].t<=time)sample++;
    const ping=history[sample];
    if (!ping || time-ping.t>1 || binSpacing(ping.data)!==spacing)continue;
    const values=list(ping.data.sonar);
    if(values.length!==count)continue;
    for(let y=0;y<rows;y++) {
      const value=values[Math.floor(y*count/rows)];
      if(!valid(value)||value>1||value<0)continue;
      const k=(y*columns+x)*4, color=heat[Math.round(value*255)];
      pixels.data[k]=color[0];pixels.data[k+1]=color[1];pixels.data[k+2]=color[2];pixels.data[k+3]=255;
    }
  }
  ctx.putImageData(pixels,0,0);
  p.drawImage(buffer,left,top,right-left,bottom-top);
  for(const n of [0,.25,.5,.75,1]) {
    const y=top+n*(bottom-top);
    tx(left-6,y,fmt(n*range),10,muted,500,"right",left-7,false);
  }
  const y=top+(index+.5)/count*(bottom-top);
  p.setLineDash([3,3]);
  line(left,y,right,y,"#ffffff",1.2);
  p.setLineDash([]);
  tx(left,bottom+11,fmt(start,"s"),10,muted,500,"left");
  tx(right,bottom+11,fmt(t,"s"),10,muted,500,"right");
}
