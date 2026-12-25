import {type Geometry, tire, steel, lamp, red, glass, bright, dark, highlight, sides} from "./geometry.ts";

/** The axle is local Y, and a front wheel's rolling frame follows its steering frame. */
export function wheel(g:Geometry,x:number,y:number,r:number,width:number,name:string,steering=0) {
  const [l,,h]=g.size, radius=h*r;
  const hub=g.at([x,y,r],[0,g.angle(name),steering]);
  const w=width/2;
  if(y===0 && !g.lod) {
    // Open motorcycle rim. Keep the brake disk and the fork visible.
    const p=(i:number):[number,number,number]=>[.84*radius/l*Math.cos(i),0,.84*r*Math.sin(i)];
    for(let i=0;i<16;i++) hub.rod(p(i*Math.PI/8),p((i+1)*Math.PI/8),radius*.32,tire);
    hub.rod([0,-w,0],[0,w,0],radius*.82,steel);
  }else{
    hub.rod([0,-w,0],[0,w,0],radius*2,tire);
  }
  for(const side of y?[Math.sign(y)]:sides) {
    const face=side*w;
    if(y)hub.rod([0,.94*face,0],[0,1.04*face,0],radius*1.35,steel);
    if(g.lod) continue;
    const faceY=1.07*face;
    hub.rod([0,face,0],[0,faceY*1.09,0],radius*.48,dark);
    const spokes=y?5:7;
    for(let k=0;k<spokes;k++){
      const a=k*2*Math.PI/spokes;
      const reach=y?.615:.79;
      hub.rod([0,faceY,0],[reach*radius/l*Math.cos(a),y?faceY:0,reach*r*Math.sin(a)],
        radius*(y?.108:.072),bright);
    }
  }
}

function axle(g:Geometry,x:number,r:number,front:boolean) {
  for(const s of sides){
    const key=(front?"front_":"rear_")+(s>0?"left":"right")+"_wheel_joint";
    wheel(g,x,s*.431,r,.115,key,front?g.angle("steering_joint"):0);
  }
}

export function car(g:Geometry) {
  const suv=g.spec.shape==="suv", patrol=g.spec.kit==="patrol";
  const roof=patrol?.906:suv?.952:1;
  const top=suv?.643:.579;
  const x=suv?-.111:-.042, length=suv?.589:.39;
  const r=suv?.209:.224;
  g.box([0,0,.234],[.94,.764,.185],tire);
  g.shell([0,.228,.95,.887],[0,top-.13,1,.91],g.color);
  g.shell([0,top-.13,1,.91],[-.009,top,suv?.953:.908,.857],g.color);
  const glassRear=suv?-.443:-.396, glassFront=suv?.31:.275;
  g.shell([(glassRear+glassFront)/2,top,glassFront-glassRear,.833],[x,roof-.042,length,.701],glass);
  g.box([x,0,roof-.022],[length+.018,.727,.044],g.color);
  g.box([.497,0,.35],[.017,.487,.137],tire);
  g.box([.497,0,.263],[.014,.789,.064],dark);
  g.box([-.497,0,.43],[.01,.22,.079],bright);
  for(const s of sides){
    g.box([.485,.337*s,top-.08],[.035,.191,.058],lamp,[0,suv?-.436:-.7,0]);
    g.box([-.493,.321*s,top-.106],[.02,.209,.071],red);
    if(g.lod)continue;
    g.box([.178,.446*s,top+.046],[.056,.107,.058],g.color);
    g.box([.434,.436*s,top-.076],[.089,.027,.042],lamp);
    g.box([-.449,.437*s,top-.097],[.065,.026,.034],red);
    g.box([-.025,s*.453,.314],[.382,.025,.056],dark);
    g.rod([-.063,s*.419,top],[-.068,s*.35,roof-.02],.042*g.size[2],steel);
    if(suv)g.rod([-.286,s*.416,top],[-.286,s*.354,roof-.025],.033*g.size[2],g.color);
    for(const i of sides){
      g.box([i*.11-.084,s*.446,top-.09],[.047,.014,.021],bright);
      g.rod([i<0?glassRear:glassFront,s*.413,top],[x+i*length/2,s*.35,roof-.02],.027*g.size[2],g.color);
    }
    if(suv)g.box([x,s*.316,roof+.019],[length*.947,.038,.045],dark);
    if(patrol)g.box([0,s*.454,.45],[.68,.017,.076],bright);
  }
  if(!g.lod) {
    g.box([x,0,roof+.001],[length*.74,.54,.006],glass);
    for(let i=0;i<3;i++)g.box([.504,0,.306+.043*i],[.007,.409,.01],steel);
  }
  if(patrol){
    g.box([0,0,.933],[.093,.61,.057],dark);
    for(const s of sides)g.box([0,s*.154,.976],[.086,.281,.048],s>0?red:lamp);
  }
  axle(g,.304,r,true);
  axle(g,-.301,r,false);
}

export function truck(g:Geometry) {
  const cargo=g.spec.kit==="cargo";
  const r=cargo?.142:.168, cabTop=cargo?.861:1;
  g.box([0,0,.278],[.974,.739,.145],dark);
  g.box([.377,0,.424],[.238,.954,.32],g.color);
  g.shell([.377,.577,.235,.937],[.35,cabTop-.065,.18,.888],glass);
  g.box([.348,0,cabTop-.0325],[.219,.93,.065],g.color);
  g.box([.497,0,.396],[.011,.544,.194],tire);
  g.box([-.131,0,.378],[.735,1,.08],steel);
  if(cargo) {
    g.box([-.131,0,.708],[.726,.948,.584],bright);
    if(!g.lod) {
      for(const s of sides) {
        for(let i=0;i<12;i++)g.box([-.472+i*.062,s*.475,.705],[.008,.022,.558],steel);
        g.box([-.498,s*.21,.725],[.008,.017,.523],dark);
      }
    }
  }else{
    for(const s of sides)g.box([-.131,s*.468,.518],[.729,.061,.2],g.color);
    for(const x of [-.482,.222])g.box([x,0,.518],[.022,.947,.2],g.color);
  }
  if(!g.lod) {
    for(let i=0;i<4;i++)g.box([.503,0,.331+.044*i],[.009,.49,.012],steel);
    for(const s of sides){
      g.box([.498,.372*s,.346],[.015,.161,.068],lamp);
      g.box([-.49,.322*s,.302],[.022,.203,.063],red);
      g.rod([.494,s*.455,.574],[.439,s*.431,cabTop-.04],.022*g.size[2],g.color);
    }
  }
  axle(g,.348,r,true);
  axle(g,-.352,r,false);
  axle(g,-.204,r,false);
}

export function motorcycle(g:Geometry) {
  const race=g.spec.kit==="racing",[,w,h]=g.size;
  const steer=g.angle("steering_joint");
  const r=.253;
  wheel(g,.35,0,r,.16,"front_wheel_joint",steer);
  wheel(g,-.35,0,r,.207,"rear_wheel_joint");
  const fork=g.at([.35,0,r],[0,0,steer]);
  g.box([-.192,0,.664],[.279,.321,.09],tire,[0,.184,0]);
  g.box([-.25,0,.62],[.227,.33,.103],g.color,[0,.221,0]);
  g.box([-.36,0,.663],[.028,.215,.063],red);
  g.oval([.046,0,.636],[.274,.48,.247],g.color);
  g.box([-.086,0,.595],[.171,.288,.163],dark,[0,-.08,0]);
  g.box([.01,0,.357],[.215,.396,.27],dark,[0,-.18,0]);
  g.rod([0,-.226,.346],[0,.226,.346],h*.177,steel);
  fork.box([-.07,0,.494],[.102,.352,.178],g.color,[0,-.21,0]);
  fork.box([-.025,0,.516],[.032,.276,.075],lamp);
  fork.box([-.111,0,.628],[.026,race?.39:.265,race?.241:.179],glass,[0,-.57,0]);
  if(race) {
    g.shell([.017,.136,.205,.347],[.075,.442,.327,.501],g.color);
    g.box([.124,0,.5],[.121,.531,.139],bright,[0,-.5,0]);
  }
  for(const s of sides) {
    g.rod([-.35,.127*s,r],[-.08,.17*s,.323],h*.057,steel);
    g.rod([-.087,.135*s,.301],[-.228,.135*s,.639],h*.042,dark);
    g.rod([-.08,.17*s,.323],[.205,.17*s,.692],h*.044,bright);
    fork.rod([0,.129*s,0],[-.131,.129*s,.596],h*.044,highlight);
    fork.rod([-.13,0,.578],[-.152,.475*s,.606],w*.06,steel);
    if(g.lod)continue;
    fork.rod([-.14,.2*s,.59],[-.104,.38*s,.703],w*.023,steel);
    fork.box([-.104,.38*s,.703],[.033,.113,.087],dark);
    g.rod([-.072,.16*s,.343],[-.272,.203*s,.41],h*.09,steel);
    g.rod([-.086,.16*s,.324],[-.086,.283*s,.324],w*.05,tire);
  }
}
