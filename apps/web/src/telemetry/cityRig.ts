// Right-handed base_link XYZ = forward, left, up. Optical axes = right, down, forward.
export type CityCamera = {
  name: "front" | "rear" | "left" | "right";
  x:number; y:number; z:number; yaw:number; pitch:number;
  width:number; height:number; focal:number;
};

const sensor = {width:800,height:450,focal:366,pitch:.115};
export const cameras:CityCamera[] = [
  {...sensor,name:"front",x:1.15,y:0,z:1.55,yaw:0},
  {...sensor,name:"rear",x:-2.16,y:0,z:1.18,yaw:Math.PI},
  {...sensor,name:"left",x:.72,y:.94,z:1.24,yaw:Math.PI/2},
  {...sensor,name:"right",x:.72,y:-.94,z:1.24,yaw:-Math.PI/2},
];

export function cameraPoint(c:CityCamera,x:number,y:number,z:number):[number,number,number] {
  const dx=x-c.x, dy=y-c.y, dz=z-c.z;
  const ahead=dx*Math.cos(c.yaw)+dy*Math.sin(c.yaw);
  return [dx*Math.sin(c.yaw)-dy*Math.cos(c.yaw),
    -ahead*Math.sin(c.pitch)-dz*Math.cos(c.pitch), ahead*Math.cos(c.pitch)-dz*Math.sin(c.pitch)];
}
