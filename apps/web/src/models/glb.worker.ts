import {parseGlb} from "../scene/glbParser";

// Imported files never need a server or network access.
self.onmessage = ({data}:{data:ArrayBuffer})=>{
  const mesh=parseGlb(new Uint8Array(data));
  const transfer=mesh?[mesh.positions.buffer,mesh.indices.buffer]:[];
  if(mesh?.colors)transfer.push(mesh.colors.buffer);
  if(mesh?.normals)transfer.push(mesh.normals.buffer);
  self.postMessage(mesh,{transfer});
};
