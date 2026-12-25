import {parseGlb} from "../scene/gltf";

// Imported files never need a server or network access.
self.onmessage = ({data}:{data:ArrayBuffer})=>{
  const mesh=parseGlb(new Uint8Array(data));
  self.postMessage(mesh,{transfer:mesh?[mesh.positions.buffer,mesh.indices.buffer]:[]});
};
