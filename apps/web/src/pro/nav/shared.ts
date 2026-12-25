import { clamp, delta, num, rad, sticks, valid, windTo } from "./navigation";
import { compass, deg, fmt, graph, type Draw } from "./paint";

export const controls: Draw = (z, {data,settings}) => {
  const {w,h,p,tx,box,line,circle,ink,muted,mint,blue,rule,fill,word,bg} = z;
  const {values,axes,normalized} = sticks(data,settings);
  const n = clamp(values.length,4,64), rows=Math.ceil(n/2);
  const top = Math.max(108,h-Math.min(h*.5,rows*20+7)-20);
  const r=Math.min((top-29)*.5,w*.17);
  const y=(top-19)/2;
  for(let i=0;i<2;i++){
    const x=w*(.25+i*.5),color=i?mint:blue;
    const a=axes[i*2], b=axes[i*2+1];
    box(x-r-4,y-r-4,r*2+8,r*2+8,fill,r*.27,rule);
    box(x-r,y-r,r*2,r*2,bg,r*.2,rule);
    for(const j of [-.5,0,.5]){
      line(x+j*r,y-r,x+j*r,y+r,j===0?muted:rule);
      line(x-r,y+j*r,x+r,y+j*r,j===0?muted:rule);
    }
    if (valid(a)&&valid(b)) {
      const u=x+a*(r-7), v=y-b*(r-7);
      line(x,y,u,v,muted,3);
      circle(u,v,7,ink,bg,2);
      circle(u,v,4,color);
      circle(u,v,1.7,bg);
    } else tx(x,y,"—",15,muted);
    tx(x,top-10,(i?"R":"L")+"   "+fmt(a,"",2)+"   "+fmt(b,"",2),11.5,color,650);
  }
  tx(w/2,15,typeof data.mode==="string"?data.mode:"RC",10.5,ink,650,"center",Math.max(26,w*.5-2*r-11));
  line(10,top,w-10,top);
  const row=(h-top-24)/rows;
  for(let i=0;i<n;i++){
    const v=values[i], left=(i%2)*w/2+10, yy=top+row*(.5+Math.floor(i/2));
    tx(left,yy,"CH"+(i+1),10.5,muted,500,"left");
    const right=left+w/2-20;
    tx(right,yy,fmt(v,"",normalized?2:0),11.5,ink,600,"right");
    const x=left+36, len=right-x-40;
    if(normalized&&len>5){
      box(x,yy-2,len,5,rule,2);
      if(valid(v)&&Math.abs(v)<=1) box(x+len/2,yy-2,v*len/2,5,i>=4?z.amber:i>=2?mint:blue,2);
      line(x+len/2,yy-4,x+len/2,yy+5,muted);
    } else if (!normalized && len>22) tx(x+len*.5,yy,word("raw"),10,muted);
  }
  line(10,h-21,w-10,h-21);
  const reply=valid(data.rudder_deg)?[word("rudder")+" "+fmt(data.rudder_deg,"°")]:
    [word("roll")+" "+fmt(data.roll_deg,"°"),word("pitch")+" "+fmt(data.pitch_deg,"°")];
  tx(w/2,h-10,word("actual")+" · "+reply.join("   "),11,muted,550,"center",w-12);
  if (values.length && axes.some(a=>a==null)) {
    const width=Math.min(200,w*.79);
    p.save();
    box((w-width)/2,y-12,width,24,bg,4,rule);
    tx(w/2,y,word("map"),11,muted,500,"center",width-4);
    p.restore();
  }
};

export const wind:Draw=(z,props)=>{
  const {data}=props;
  const {p,w,h,tx,line,word,blue,muted,mint,ink,poly}=z;
  const left=w*.49, x=left*.5, y=h*.47, r=Math.min(x-9,h*.425);
  const bearing=num(data.wind_from_deg), heading=num(data.heading_deg), apparent=num(data.apparent_wind_deg);
  const radius=compass(z,x,y,r);
  function arrow(degrees:number,color:string,dashed:boolean) {
    p.save();
    p.translate(x,y);
    p.rotate(degrees*rad);
    if(dashed)p.setLineDash([4,3]);
    line(0,-radius,0,radius*.56,color,2.5);
    p.setLineDash([]);
    poly([[0,radius*.82],[-5,radius*.49],[5,radius*.49]],color);
    z.circle(0,-r+5,3,color,z.bg);
    p.restore();
  }
  if (bearing!=null) arrow(bearing,blue,false);
  if (heading!=null&&apparent!=null) arrow(heading+apparent,mint,true);
  if (heading!=null) z.pointer(x,y,8,heading,ink);
  const label=(n:number,key:"from"|"apparent"|"relativeBearing"|"east"|"north"|"to",angle:string,speed:string,color:string)=>{
    const y=13+n*clamp(h/5.4,20,32);
    const width=w-left-20;
    tx(left+4,y,word(key)+"  "+angle,11,color,600,"left",width*(speed ? .6 : 1));
    if (speed) tx(w-9,y,speed,12,ink,650,"right",width*.4);
  };
  const components=props.settings.windPlot==="components";
  if(components){
    const vector=windTo(data);
    label(0,"east","",fmt(vector?.[0]," m/s"),blue);
    label(1,"north","",fmt(vector?.[1]," m/s"),mint);
    label(2,"to",deg(bearing!=null?bearing+180:undefined),"",muted);
  }else{
    label(0,"from",deg(bearing),fmt(data.wind_mps," m/s"),blue);
    label(1,"apparent",fmt(apparent,"°"),fmt(data.apparent_wind_mps," m/s"),mint);
    label(2,"relativeBearing",fmt(num(data.relative_true_wind_deg) ?? (bearing!=null&&heading!=null?delta(bearing-heading):undefined),"°"),"",muted);
  }
  p.save();
  p.translate(left-3,0);
  graph({...z,w:w-left},props,Math.min(106,h*.56),h-23,components?
    [{read:d=>windTo(d)?.[0],color:blue},{read:d=>windTo(d)?.[1],color:mint}]:
    [{read:d=>num(d.wind_mps),color:blue},{read:d=>num(d.apparent_wind_mps),color:mint}]);
  p.restore();
}
