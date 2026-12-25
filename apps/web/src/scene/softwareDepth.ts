/** Canvas fallback. All solid geometry shares one depth buffer, including
 * intersections between different primitive types and imported meshes. */
import {INSTANCE_STRIDE, type InstanceSet} from "./parse.ts";
import type {SceneBuffers} from "./renderer";
import {createTriangleBatches} from "./renderBatches.ts";
import {buildUnitCone, buildUnitCube, buildUnitCylinder, buildUnitSphere} from "./unitMeshes.ts";

type Kind = keyof SceneBuffers["meshes"];
const kinds = ["cube","cylinder","sphere","cone"] as const;
const builders = {cube:buildUnitCube, cylinder:buildUnitCylinder, sphere:buildUnitSphere, cone:buildUnitCone};

// Index the shared GPU models once. Each distinct position/normal pair is
// transformed once per instance, even at cylinder seams or sphere poles.
function indexMesh(data:Float32Array) {
  const unique = new Map<string,number>(), vertices:number[] = [], faces:number[] = [];
  for(let i=0;i<data.length;i+=6){
    const row=data.subarray(i,i+6), key=row.join(",");
    let index=unique.get(key);
    if(index===undefined) {
      index=unique.size;
      unique.set(key,index);
      vertices.push(...row);
    }
    faces.push(index);
  }
  return {vertices:new Float32Array(vertices),faces:new Uint16Array(faces)};
}
const meshes:Partial<Record<Kind,ReturnType<typeof indexMesh>>>={};

function vertex(){return {x:0,y:0,z:0,w:0,light:1};}
type Vertex = ReturnType<typeof vertex>;
function project(p:Vertex,m:Float32Array,x:number,y:number,z:number){
  p.x=m[0]*x+m[4]*y+m[8]*z+m[12];
  p.y=m[1]*x+m[5]*y+m[9]*z+m[13];
  p.z=m[2]*x+m[6]*y+m[10]*z+m[14];
  p.w=m[3]*x+m[7]*y+m[11]*z+m[15];
}

// Intersect the homogeneous near plane before the perspective divide.
// Dropping a whole triangle when just one corner is behind the eye cuts
// visible wedges out of the road and other large surfaces.
function crossing(out:Vertex,a:Vertex,b:Vertex){
  const t=(a.w+a.z)/((a.w+a.z)-(b.w+b.z));
  out.x=a.x+(b.x-a.x)*t;
  out.y=a.y+(b.y-a.y)*t;
  out.w=a.w+(b.w-a.w)*t;
  out.z=-out.w;
}

export class SoftwareDepth {
  private readonly depths:Float32Array;
  private readonly projected:Vertex[]=[];
  private readonly corners=[vertex(),vertex(),vertex()];
  private readonly cutA=vertex();
  private readonly cutB=vertex();
  private readonly batches=createTriangleBatches();
  private red=0;
  private green=0;
  private blue=0;
  private alpha=1;
  private write=true;

  private readonly width:number;
  private readonly height:number;
  readonly pixels:Uint8ClampedArray;

  constructor(width:number, height:number, pixels:Uint8ClampedArray) {
    this.width=width;
    this.height=height;
    this.pixels=pixels;
    this.depths=new Float32Array(width*height);
  }

  visible(x:number,y:number,z:number){
    if(x<0 || y<0 || x>=this.width || y>=this.height)return false;
    return z<=this.depths[Math.floor(y)*this.width+Math.floor(x)]+.000002;
  }

  private face(a:Vertex,b:Vertex,c:Vertex){
    const backA=a.z < -a.w, backB=b.z < -b.w, backC=c.z < -c.w;
    if(!backA && !backB && !backC) return this.screen(a,b,c);
    if(backA && backB && backC) return;
    // Rotate the corners so the unique in/out vertex is first.
    if(backA===backB) [a,b,c]=[c,a,b];
    else if(backA===backC) [a,b,c]=[b,c,a];
    crossing(this.cutA,a,b);
    crossing(this.cutB,a,c);
    if(a.z>=-a.w) this.screen(a,this.cutA,this.cutB);
    else {
      this.screen(this.cutA,b,c);
      this.screen(this.cutA,c,this.cutB);
    }
  }

  private screen(a:Vertex,b:Vertex,c:Vertex){
    if(a.w<=0 || b.w<=0 || c.w<=0)return;
    const w=this.width,h=this.height;
    const ax=(1+a.x/a.w)*.5*w, bx=(1+b.x/b.w)*.5*w, cx=(1+c.x/c.w)*.5*w;
    const ay=(1-a.y/a.w)*.5*h, by=(1-b.y/b.w)*.5*h, cy=(1-c.y/c.w)*.5*h;
    const x0=Math.max(0,Math.ceil(Math.min(ax,bx,cx)-.5));
    const x1=Math.min(w,Math.ceil(Math.max(ax,bx,cx)-.5));
    const y0=Math.max(0,Math.ceil(Math.min(ay,by,cy)-.5));
    const y1=Math.min(h,Math.ceil(Math.max(ay,by,cy)-.5));
    if(x1<=x0 || y1<=y0)return;
    const area=(bx-ax)*(cy-ay)-(cx-ax)*(by-ay);
    if(!(Math.abs(area)>1e-10))return;
    const az=a.z/a.w, dzB=b.z/b.w-az, dzC=c.z/c.w-az;
    const dx=(dzB*(cy-ay)-dzC*(by-ay))/area;
    const dy=(dzC*(bx-ax)-dzB*(cx-ax))/area;
    const data=this.pixels, depths=this.depths;
    const r=this.red,g=this.green,blue=this.blue,alpha=this.alpha;
    // Half-open spans at pixel centres avoid painting a translucent seam twice.
    for(let y=y0;y<y1;y++){
      const sy=y+.5;
      const ab=(ay>sy)!==(by>sy), ac=(ay>sy)!==(cy>sy);
      const bc=ab && ac ? 0 : bx+(cx-bx)*(sy-by)/(cy-by);
      const left=ab ? ax+(bx-ax)*(sy-ay)/(by-ay) : bc;
      const right=ac ? ax+(cx-ax)*(sy-ay)/(cy-ay) : bc;
      const start=Math.max(x0,Math.ceil(Math.min(left,right)-.5));
      const end=Math.min(x1,Math.ceil(Math.max(left,right)-.5));
      let z=az+dx*(start+.5-ax)+dy*(sy-ay);
      for(let i=y*w+start, last=y*w+end;i<last;i++,z+=dx){
        if(z>depths[i])continue;
        const j=i*4;
        if(this.write)depths[i]=z;
        if(alpha>=.999 || data[j+3]===0){
          data[j]=r; data[j+1]=g; data[j+2]=blue; data[j+3]=alpha*255;
        }else{
          const behind=(1-alpha)*data[j+3]/255;
          const combined=alpha+behind;
          data[j]=(r*alpha+data[j]*behind)/combined;
          data[j+1]=(g*alpha+data[j+1]*behind)/combined;
          data[j+2]=(blue*alpha+data[j+2]*behind)/combined;
          data[j+3]=combined*255;
        }
      }
    }
  }

  private triangles(d:Float32Array,first:number,end:number,m:Float32Array) {
    const [a,b,c]=this.corners;
    for(let i=first*7;i+20<end*7;i+=21){
      this.alpha=d[i+6];
      if(!(this.alpha>0))continue;
      project(a,m,d[i],d[i+1],d[i+2]);
      project(b,m,d[i+7],d[i+8],d[i+9]);
      project(c,m,d[i+14],d[i+15],d[i+16]);
      this.red=d[i+3]*255; this.green=d[i+4]*255; this.blue=d[i+5]*255;
      this.face(a,b,c);
    }
  }

  private instances(set:InstanceSet,kind:Kind,m:Float32Array,light:number) {
    if(!set.count)return;
    const {vertices:v,faces}=meshes[kind]??=indexMesh(builders[kind]());
    const d=set.vertexData, points=this.projected;
    while(points.length<v.length/6)points.push(vertex());
    for(let i=0;i<set.count*INSTANCE_STRIDE;i+=INSTANCE_STRIDE){
      this.alpha=d[i+18];
      if(!(this.alpha>0))continue;
      const sx=d[i+12], sy=d[i+13], sz=d[i+14];
      const nx=.4*d[i]+.6*d[i+3]+.8*d[i+6];
      const ny=.4*d[i+1]+.6*d[i+4]+.8*d[i+7];
      const nz=.4*d[i+2]+.6*d[i+5]+.8*d[i+8];
      for(let j=0;j<v.length;j+=6){
        const taper=d[i+19]===d[i+20]?1:d[i+19]+v[j+2]*(d[i+20]-d[i+19]);
        const x=v[j]*sx*taper,y=v[j+1]*sy*taper,z=v[j+2]*sz;
        const p=points[j/6];
        project(p,m,d[i]*x+d[i+1]*y+d[i+2]*z+d[i+9],
          d[i+3]*x+d[i+4]*y+d[i+5]*z+d[i+10],d[i+6]*x+d[i+7]*y+d[i+8]*z+d[i+11]);
        p.light=.45+light*Math.max(0,nx*v[j+3]+ny*v[j+4]+nz*v[j+5]);
      }
      for(let j=0;j<faces.length;j+=3){
        const a=points[faces[j]],b=points[faces[j+1]],c=points[faces[j+2]];
        const k=(a.light+b.light+c.light)*85;
        this.red=d[i+15]*k; this.green=d[i+16]*k; this.blue=d[i+17]*k;
        this.face(a,b,c);
      }
    }
  }

  render(scene:Pick<SceneBuffers,"meshes"|"triangles"|"shadowTriangleVertices">,
    mvp:Float32Array,direct:number) {
    this.depths.fill(1);
    this.pixels.fill(0);
    const light=direct/Math.hypot(.4,.6,.8);
    const {data,opaqueEnd}=this.batches(scene.triangles);
    const env=scene.shadowTriangleVertices??0;
    this.write=false;
    this.triangles(data,0,env,mvp);
    this.write=true;
    this.triangles(data,env,opaqueEnd,mvp);
    for(const kind of kinds)this.instances(scene.meshes[kind].opaque,kind,mvp,light);
    this.write=false;
    this.triangles(data,opaqueEnd,scene.triangles.vertexCount,mvp);
    for(const kind of kinds)this.instances(scene.meshes[kind].transparent,kind,mvp,light);
  }
}
