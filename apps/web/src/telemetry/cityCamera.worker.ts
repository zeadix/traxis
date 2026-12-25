import {drawCityCamera} from "./cityCamera.ts";
import {cameras} from "./cityRig.ts";

const surfaces = cameras.map(c=>new OffscreenCanvas(c.width,c.height));

self.onmessage = async ({data:index}:MessageEvent<number>)=>{
  try {
    // The four JPEGs form one exposure. Do not publish partial camera sets.
    const images=await Promise.all(surfaces.map(async(surface,i)=>{
      const ctx=surface.getContext("2d",{alpha:false});
      if (!ctx) throw Error();
      drawCityCamera(ctx,index,cameras[i]);
      const jpeg=await surface.convertToBlob({type:"image/jpeg",quality:.91});
      if (jpeg.type!=="image/jpeg") throw Error();
      return new Uint8Array(await jpeg.arrayBuffer());
    }));
    self.postMessage({index,images},{transfer:images.map(image=>image.buffer)});
  } catch {
    // Missing OffscreenCanvas or an unsupported encoder uses the DOM fallback.
    self.postMessage({index,failed:true});
  }
};
