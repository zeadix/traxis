/** Rapid rebinding and closing a still-loading image must leave no broken Blob requests. */
import { chromium } from "playwright";
import assert from "node:assert/strict";

const browser=await chromium.launch();
const page=await browser.newPage();
const errors=[];
page.on("pageerror", e=>errors.push(e.message));
page.on("console", m=>{
  if(m.type()==="error" && m.location().url.startsWith("blob:")) errors.push(m.text());
});
try {
  await page.goto("http://localhost:5183/robots.txt");
  const result=await page.evaluate(async()=>{
    const {ImageSwap}=await import("/src/imageFetch.ts");
    const swap=new ImageSwap();
    const canvas=document.createElement("canvas");
    canvas.width=16;
    canvas.height=8;
    const png=await new Promise(resolve=>canvas.toBlob(resolve));
    const bytes=new Uint8Array(await png.arrayBuffer());
    const created=[], released=[], frames=[], failed=[];
    const make=URL.createObjectURL.bind(URL);
    const free=URL.revokeObjectURL.bind(URL);
    URL.createObjectURL=blob=>{const url=make(blob);created.push(url);return url;};
    URL.revokeObjectURL=url=>{released.push(url);free(url);};
    const show=(t, payload=bytes)=>swap.show({info:{format:"png",t},bytes:payload},
      (_,info)=>frames.push(info.t),()=>failed.push(t));
    const until=async condition=>{
      for(let i=0;i<60 && !condition();i++) await new Promise(r=>setTimeout(r,16));
    };
    try {
      for(let i=0;i<10;i++) show(i);
      await until(()=>frames.includes(9));
      show(10,new Uint8Array([1,2]));
      await until(()=>failed.includes(10));
      show(11);
      swap.clear();
      swap.clear();
      await new Promise(r=>setTimeout(r,80));
      return {frames,failed,count:created.length,freed:released.length,
        complete:created.every(url=>released.filter(r=>r===url).length===1)};
    } finally {
      URL.createObjectURL=make;
      URL.revokeObjectURL=free;
    }
  });
  assert.deepEqual(result,{frames:[9],failed:[10],count:12,freed:12,complete:true});
  assert.deepEqual(errors,[]);
  console.log("OK image replacement, decode failure and unmount release all object URLs once");
} finally { await browser.close(); }
