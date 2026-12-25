import {segment, xyz, accent, type Color} from "../scene/robotWorldPrimitives.ts";
import {rgb} from "../scene/appearance.ts";
import {rpyToQuat} from "../ros/urdf.ts";
import type {SceneEntity} from "../scene/parse";
import type {ModelSpec, Triple} from "./types";

export {bright, steel, dark, highlight} from "../scene/robotWorldPrimitives.ts";
export const tire = {r:.075,g:.104,b:.146,a:1};
export const glass = {r:.105,g:.225,b:.31,a:1};
export const red = {r:.93,g:.13,b:.08,a:1};
export const lamp = {r:.65,g:.98,b:1,a:1};
export const sides = [-1,1] as const;
type Quat = ReturnType<typeof rpyToQuat>;
type Body = Required<Pick<SceneEntity,"cubes"|"cylinders"|"spheres"|"triangles">> & SceneEntity;

function multiply(a:Quat,b:Quat):Quat {
  return {
    x:a.w*b.x+a.x*b.w+a.y*b.z-a.z*b.y,
    y:a.w*b.y-a.x*b.z+a.y*b.w+a.z*b.x,
    z:a.w*b.z+a.x*b.y-a.y*b.x+a.z*b.w,
    w:a.w*b.w-a.x*b.x-a.y*b.y-a.z*b.z,
  };
}

/** Coordinates and dimensions are fractions of the canonical standing pose's
 * L/W/H. Convert to metres BEFORE applying any joint rotation, so the length
 * of a link stays constant throughout playback, including on resized models. */
class Part {
  readonly entity:Body;
  readonly size:Triple;
  private readonly origin:Triple;
  private readonly q?:Quat;
  constructor(entity:Body,size:Triple,origin:Triple,q?:Quat) {
    this.entity=entity;
    this.size=size;
    this.origin=origin;
    this.q=q;
  }
  private rotation(rpy?:Triple) {
    if(!rpy) return this.q;
    const q=rpyToQuat(rpy);
    return this.q?multiply(this.q,q):q;
  }
  private point([u,v,h]:Triple):Triple {
    const [l,b,d]=this.size, [ox,oy,oz]=this.origin;
    const a=u*l, c=v*b, e=h*d;
    if(!this.q) return [ox+a,oy+c,oz+e];
    const {x,y,z,w}=this.q;
    const i=2*(y*e-z*c), j=2*(z*a-x*e), k=2*(x*c-y*a);
    return [ox+a+w*i+y*k-z*j,oy+c+w*j+z*i-x*k,oz+e+w*k+x*j-y*i];
  }
  at(pivot:Triple,rpy:Triple) {
    return new Part(this.entity,this.size,this.point(pivot),this.rotation(rpy));
  }
  box(p:Triple,d:Triple,color:Color,rpy?:Triple) {
    const [l,b,h]=this.size;
    this.entity.cubes.push({pose:{position:xyz(this.point(p)),orientation:this.rotation(rpy)},
      size:xyz([d[0]*l,d[1]*b,d[2]*h]),color});
  }
  oval(p:Triple,d:Triple,color:Color) {
    const [l,b,h]=this.size;
    this.entity.spheres.push({pose:{position:xyz(this.point(p)),orientation:this.q},
      size:xyz([d[0]*l,d[1]*b,d[2]*h]),color});
  }
  /** Round sections take a physical diameter in metres. */
  rod(a:Triple,b:Triple,diameter:number,color:Color,top=1,bottom=1) {
    const cyl=segment(this.point(a),this.point(b),diameter,color);
    this.entity.cylinders.push({...cyl,top_scale:top,bottom_scale:bottom});
  }
  /** Loft two parallel decks in Z. Each ring gives x, z, length and beam. */
  shell(base:[number,number,number,number],top:[number,number,number,number],color:Color) {
    const ring=([x,z,l,w]:number[])=>[[1,1],[-1,1],[-1,-1],[1,-1]].map(([a,b])=>
      xyz(this.point([x+a*l/2,b*w/2,z])));
    const indices=[0,2,1,0,3,2,4,5,6,4,6,7];
    for(let i=0;i<4;i++) {
      const j=(i+1)%4;
      indices.push(i,j,j+4,i,j+4,i+4);
    }
    this.entity.triangles.push({points:[...ring(base),...ring(top)],indices,color});
  }
}

export class Geometry extends Part {
  readonly spec:ModelSpec;
  readonly color:Color;
  readonly lod:boolean;
  private readonly angles:Record<string,number>;
  constructor(spec:ModelSpec,angles:Record<string,number>,lod:boolean) {
    super({id:spec.id,deviceType:spec.shape,cubes:[],spheres:[],cylinders:[],triangles:[]},spec.size,[0,0,0]);
    this.spec=spec;
    this.angles=angles;
    this.lod=lod;
    this.color=spec.color && /^#[a-f0-9]{6}$/i.test(spec.color)?{...rgb(spec.color),a:1}:accent;
  }
  angle(name:string,rest=0) {
    const v=this.angles[name];
    return Number.isFinite(v)?v:rest;
  }
}
