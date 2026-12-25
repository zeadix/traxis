import {type Geometry, bright, dark, glass, highlight, lamp, red, sides, steel, tire} from "./geometry.ts";
import type {Triple} from "./types";

function camera(g:Geometry,x:number,z:number) {
  const survey=g.spec.kit==="survey";
  const [l,w,h]=g.size;
  const d=h*(survey?.301:.217);
  const head=g.at([x,0,z],[g.angle("gimbal_roll"),g.angle("gimbal_pitch"),g.angle("gimbal_yaw")]);
  head.oval([0,0,0],[d/l,d/w,d/h],survey?bright:dark);
  head.rod([d*.247/l,0,0],[d*.677/l,0,0],d*.722,glass);
  if(!g.lod) {
    head.rod([d*.662/l,0,0],[d*.695/l,0,0],d*.411,lamp);
    head.box([.47*d/l,0,.303*d/h],[.24*d/l,.439*d/w,.158*d/h],g.color);
  }
}

export function quad(g:Geometry) {
  const [,w,h]=g.size, survey=g.spec.kit==="survey";
  g.shell([0,.398,.31,.19],[0,.667,.39,.225],g.color);
  g.box([0,0,.703],[.338,.201,.086],bright);
  g.box([.183,0,.608],[.024,.139,.102],glass);
  for(const s of sides) {
    g.rod([-.184,s*.173,.033],[.183,s*.173,.033],h*.066,dark);
    for(const a of sides)g.rod([a*.101,s*.071,.471],[a*.101,s*.173,.041],h*.061,steel);
  }
  let n=0;
  for(const a of [1,-1])for(const s of [1,-1]) {
    const x=a*.291,y=s*.291;
    const rotor=g.at([x,y,.944],[0,0,g.angle("rotor_"+(++n)+"_joint",.24*a*s)]);
    g.rod([a*.084,s*.059,.548],[x,y,.717],w*.044,dark);
    g.rod([x,y,.584],[x,y,.918],w*.081,steel);
    rotor.box([0,0,0],[.423,.025,.031],tire);
    if(g.lod)continue;
    for(const d of sides)rotor.box([.195*d,0,0],[.031,.026,.036],g.color);
    g.rod([x,y,.881],[x,y,1],w*.036,bright,.41);
    g.rod([x,y,.564],[x,y,.633],w*.077,a===1?lamp:red);
  }
  g.box([.104,0,.398],[.071,.086,.172],steel);
  camera(g,.104,.254);
  if(survey)g.rod([-.081,0,.745],[-.081,0,.951],.147*w,steel,.83);
}

export function plane(g:Geometry) {
  const [,,h]=g.size;
  g.oval([.14,0,.395],[.667,.072,.377],bright);
  g.rod([.036,0,.404],[-.474,0,.442],h*.281,g.color,.355);
  g.oval([.164,0,.53],[.244,.055,.242],glass);
  g.box([-.392,0,.475],[.114,.357,.051],bright);
  g.box([-.404,0,.711],[.095,.014,.572],g.color,[0,-.256,0]);
  const tail=g.at([-.449,0,.717],[0,0,g.angle("rudder_joint")]);
  tail.box([-.018,0,0],[.045,.013,.461],steel,[0,-.256,0]);
  for(const s of sides){
    const wing=g.at([.047,0,.398],[s*.052,0,-s*.108]);
    wing.box([0,.255*s,0],[.169,.491,.079],g.color);
    wing.box([0,.473*s,0],[.17,.051,.09],bright);
    const flap=wing.at([-.079,.319*s,0],[0,s*g.angle("aileron_joint"),0]);
    flap.box([-.021,0,0],[.042,.25,.046],steel);
    if(g.lod)continue;
    wing.rod([.079,.484*s,.006],[.091,.484*s,.006],.058*h,s>0?red:lamp);
    g.rod([.098,.023*s,.319],[.116,.067*s,.081],.033*h,dark);
    g.rod([.116,.061*s,.074],[.116,.083*s,.074],.148*h,tire);
  }
  const rotor=g.at([.481,0,.395],[g.angle("propeller_joint",.436),0,0]);
  rotor.box([0,0,0],[.013,.131,.073],dark);
  g.rod([.431,0,.395],[.5,0,.395],h*.18,g.color,.319);
  camera(g,.206,.215);
  if(!g.lod) {
    g.rod([-.288,0,.432],[-.352,0,.036],.03*h,steel);
    g.rod([-.352,-.008,.044],[-.352,.008,.044],.088*h,tire);
  }
  if(g.spec.kit==="survey")g.box([-.066,0,.55],[.134,.05,.137],steel);
}

export function boat(g:Geometry) {
  const [,,h]=g.size;
  g.shell([-.088,.059,.723,.591],[-.071,.368,.829,.95],g.color);
  // A tapered stem aligns with the forward section of the hull.
  const bow:Triple[]=[[.273,-.2955,.059],[.273,.2955,.059],[.457,0,.132],
    [.3435,-.475,.368],[.3435,.475,.368],[.5,0,.39]];
  g.entity.triangles.push({points:bow.map(([x,y,z])=>({x:x*g.size[0],y:y*g.size[1],z:z*h})),
    indices:[0,1,2,3,5,4,0,2,5,0,5,3,1,4,5,1,5,2],color:g.color});
  g.box([-.067,0,.381],[.837,.954,.044],bright);
  g.box([.038,0,.464],[.318,.61,.143],bright);
  g.shell([.031,.531,.307,.57],[.014,.694,.22,.471],glass);
  g.box([.015,0,.704],[.287,.615,.036],bright);
  g.rod([-.038,0,.716],[-.038,0,.984],h*.027,steel);
  g.box([-.038,0,.944],[.048,.247,.04],bright);
  const rudder=g.at([-.448,0,.119],[0,0,g.angle("rudder_joint")]);
  rudder.box([-.025,0,0],[.055,.017,.21],steel);
  const prop=g.at([-.413,0,.072],[g.angle("propeller_joint",.34),0,0]);
  prop.box([0,0,0],[.015,.151,.043],highlight);
  for(const s of sides) {
    if(!g.lod) {
      g.box([-.067,s*.477,.34],[.831,.032,.048],tire);
      g.box([.014,s*.31,.709],[.043,.023,.041],s>0?red:lamp);
      for(const x of [-.423,-.071,.26])g.rod([x,.424*s,.402],[x,.424*s,.49],.019*h,steel);
      g.rod([-.424,.424*s,.49],[.261,.424*s,.49],.018*h,steel);
    }
    if(g.spec.kit==="rescue"){
      g.rod([-.44,.386*s,.476],[.276,.386*s,.476],h*.154,highlight);
      g.box([.009,s*.123,.751],[.093,.195,.056],red);
    }
  }
}

export function rov(g:Geometry) {
  const [,w,h]=g.size;
  g.rod([-.414,0,.463],[.423,0,.463],.419*w,steel);
  g.rod([.371,0,.463],[.478,0,.463],.329*w,dark);
  g.oval([.458,0,.463],[.084,.243,.278],glass);
  g.box([-.012,0,.847],[.923,.873,.233],g.color);
  g.box([0,0,.688],[.514,.295,.194],dark);
  let n=0;
  for(const s of sides) {
    g.rod([-.477,s*.439,.04],[.47,s*.439,.04],h*.08,tire);
    for(const a of sides){
      g.rod([.397*a,s*.439,.04],[.397*a,s*.439,.864],h*.062,bright);
      const x=.309*a,y=s*.319;
      g.rod([x-.091,y,.449],[x+.091,y,.449],w*.299,dark);
      const rotor=g.at([x+a*.094,y,.449],[g.angle("rotor_"+(++n)+"_joint",a*s*.537),0,0]);
      rotor.box([0,0,0],[.014,.243,.046],steel);
      if(!g.lod)rotor.box([0,0,0],[.015,.042,.249],steel);
    }
    if(!g.lod) {
      g.rod([.361,.263*s,.734],[.463,.263*s,.734],h*.127,lamp);
      g.box([-.039,.449*s,.87],[.326,.04,.114],tire);
    }
  }
  if(g.spec.kit==="industrial"){
    g.box([0,0,.964],[.522,.227,.069],steel);
    g.box([.317,0,.186],[.244,.665,.079],highlight);
  }
}

export function sensor(g:Geometry) {
  const [l,w]=g.size, d=Math.min(l,w);
  g.box([0,0,.1],[1,1,.2],steel);
  g.rod([0,0,.2],[0,0,.33],d*.947,g.color);
  g.rod([0,0,.33],[0,0,.861],d*.893,glass);
  g.rod([0,0,.861],[0,0,1],d*.925,g.color,.81);
  const head=g.at([0,0,.59],[0,0,g.angle("scan_joint")]);
  head.box([.437*d/l,0,0],[.034*d/l,.186,.319],lamp);
  if(!g.lod) {
    for(const s of sides)for(const a of sides)g.rod([a*.402,s*.402,.179],[a*.402,s*.402,.239],d*.101,dark);
    for(const z of [.362,.813])g.rod([0,0,z],[0,0,z+.029],d*.903,tire);
  }
  if(g.spec.kit==="survey") {
    for(const s of sides)g.rod([.231,.264*s,.143],[.521,.264*s,.143],.134*d,dark);
  }
}

export function buoy(g:Geometry) {
  const [l,w]=g.size,d=Math.min(l,w);
  g.rod([0,0,0],[0,0,.224],d,g.color,1,.589);
  g.rod([0,0,.224],[0,0,.357],d,g.color,.746);
  g.rod([0,0,.174],[0,0,.231],d*1.002,bright);
  g.rod([0,0,.351],[0,0,.897],d*.149,steel);
  g.rod([0,0,.847],[0,0,.913],d*.313,g.color);
  g.rod([0,0,.913],[0,0,1],d*.186,highlight,.741);
  if(!g.lod)for(const s of sides)for(const a of sides)
    g.rod([.187*a,.187*s,.339],[.073*a,.073*s,.862],.036*d,g.color);
}

export function crate(g:Geometry) {
  const industrial=g.spec.kit==="industrial";
  g.box([0,0,.493],[.971,.966,.875],g.color);
  g.box([0,0,.953],[1,1,.094],industrial?steel:bright);
  for(const s of sides) {
    g.box([0,.447*s,.071],[1,.106,.142],dark);
    if(industrial)g.box([.263*s,0,.53],[.058,1.01,.955],tire);
    if(g.lod)continue;
    for(const a of sides)g.box([.454*a,.45*s,.508],[.092,.099,.894],steel);
    g.box([.486*s,0,.72],[.013,.397,.198],bright);
    g.box([.493*s,0,.742],[.014,.305,.073],dark);
    for(let i=0;i<5;i++)g.box([-.311+i*.155,s*.484,.537],[.026,.011,.74],steel);
  }
}
