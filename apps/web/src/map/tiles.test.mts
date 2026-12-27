import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { localTiles, tileCredit, TileLayer, validTileTemplate } from "./tiles.ts";

const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));
const view={lat:40.979898,lon:-45,zoom:2,bearing:0};
const template="https://tiles.example.test/{z}/{x}/{y}.png";
const noop=()=>{};
function fakeCanvas() {
  return {
    save:noop, restore:noop, translate:noop, rotate:noop, drawImage:noop, globalAlpha:1, filter:"none"
  } as unknown as CanvasRenderingContext2D;
}
function mockBitmaps(t:TestContext) {
  let closed=0;
  const render=(source:Blob)=>({width:256,height:256,source,close:()=>closed++});
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,"createImageBitmap");
  Object.defineProperty(globalThis,"createImageBitmap",{configurable:true,writable:true,value:async (source:Blob)=>render(source)});
  t.after(()=>{
    if (descriptor) Object.defineProperty(globalThis,"createImageBitmap",descriptor);
    else Reflect.deleteProperty(globalThis,"createImageBitmap");
  });
  return {render,closed:()=>closed};
}

test("empty, invalid and offline sources never issue external requests", async t=>{
  const io=mockBitmaps(t);
  const requests=t.mock.method(globalThis,"fetch",async()=>assert.fail("unexpected network"));
  const ctx=fakeCanvas(), layer=new TileLayer();
  const draw=t.mock.method(ctx,"drawImage");
  const file=new File(["local"],"tile.png");
  Object.defineProperty(file,"webkitRelativePath",{value:"region/2/1/1.png"});
  const files=localTiles([file,new File([],"invalid.xyz"),new File([],"2/4/1.jpeg")]);
  assert.deepEqual([...files.keys()],["2/1/1"]);
  assert.equal(layer.draw(ctx,view,128,128,{kind:"none"},noop).pending,0);
  assert.equal(layer.draw(ctx,view,128,128,{kind:"custom",template:"https://tiles.test/"},noop).invalid,true);
  assert.equal(layer.draw(ctx,view,128,128,{kind:"local"},noop).invalid,true);
  const opts={kind:"local",files} as const;
  assert.equal(layer.draw(ctx,view,128,128,opts,noop).pending,1);
  await tick();
  assert.equal(layer.draw(ctx,{...view,zoom:6},128,128,opts,noop).drawn,1);
  assert.equal(draw.mock.callCount(),1);
  assert.equal(layer.draw(ctx,{...view,lon:45},128,128,opts,noop).failed,1);
  assert.equal(io.closed(),1);
  layer.dispose();
  assert.equal(requests.mock.callCount(),0);
});

test("street styles share an in-flight request, redraw each owner and release decoded resources",async t=>{
  const io=mockBitmaps(t);
  const requests=t.mock.method(globalThis,"fetch",async()=>new Response(new Blob(["tile"])));
  const ctx=fakeCanvas(), a=new TileLayer(), b=new TileLayer();
  const one=t.mock.fn(), two=t.mock.fn();
  const bright={kind:"standard"} as const, dark={kind:"dark"} as const;
  a.draw(ctx,view,128,128,bright,one);
  b.draw(ctx,view,128,128,dark,two);
  assert.equal(requests.mock.callCount(),1);
  assert.equal(requests.mock.calls[0].arguments[0],"https://tile.openstreetmap.org/2/1/1.png");
  await tick();
  assert.equal(one.mock.callCount(),1);
  assert.equal(two.mock.callCount(),1);
  assert.equal(a.draw(ctx,view,128,128,bright,one).drawn,1);
  a.dispose();
  assert.equal(io.closed(),0);
  assert.equal(b.draw(ctx,view,128,128,dark,two).drawn,1);
  assert.match(ctx.filter,/invert/);
  b.dispose();
  assert.equal(io.closed(),1);
  assert.equal(requests.mock.callCount(),1);
});

test("cancel only after the last owner lets go, disposing late decodes",async t=>{
  const io=mockBitmaps(t);
  let finish:()=>void=noop;
  t.mock.method(globalThis,"createImageBitmap",async (blob:Blob)=>{
    await new Promise<void>(resolve=>{finish=resolve;});
    return io.render(blob);
  });
  const requests=t.mock.method(globalThis,"fetch",async()=>new Response(new Blob(["tile"])));
  const ctx=fakeCanvas(), a=new TileLayer(), b=new TileLayer(), redraw=t.mock.fn();
  const opts={kind:"custom",template} as const;
  a.draw(ctx,view,128,128,opts,redraw);
  b.draw(ctx,view,128,128,opts,redraw);
  await tick();
  const signal=requests.mock.calls[0].arguments[1]?.signal;
  a.dispose();
  assert.equal(signal?.aborted,false);
  b.draw(ctx,view,128,128,{kind:"none"},redraw);
  assert.equal(signal?.aborted,true);
  finish();
  await tick();
  assert.equal(redraw.mock.callCount(),0);
  assert.equal(io.closed(),1);
});

test("reject unsupported URLs, back off after failure and avoid requesting unrelated tiles",async t=>{
  assert.equal(validTileTemplate(template),true);
  for (const url of ["file:///{z}/{x}/{y}","data:text/plain,{z}/{x}/{y}","https://user:pw@example.org/{z}/{x}/{y}","https://host/{x}"]) {
    assert.equal(validTileTemplate(url),false);
  }
  assert.ok(tileCredit("satellite").includes("NASA"));
  const ctx=fakeCanvas(), layer=new TileLayer();
  const requests=t.mock.method(globalThis,"fetch",async()=>new Response(null,{status:404}));
  const opts={kind:"custom",template} as const;
  assert.equal(layer.draw(ctx,{...view,bearing:45},128,128,opts,noop).pending,1);
  await tick();
  assert.equal(layer.draw(ctx,view,128,128,opts,noop).failed,1);
  assert.equal(requests.mock.callCount(),1);
  layer.dispose();
});

test("bounded concurrency and immediate cancellation on source changes",async t=>{
  const requests=t.mock.method(globalThis,"fetch",async (_:string,options:RequestInit)=>new Promise<Response>((_,reject)=>{
    options.signal?.addEventListener("abort",()=>reject(new Error("aborted")),{once:true});
  }));
  const ctx=fakeCanvas(), layer=new TileLayer();
  layer.draw(ctx,{...view,zoom:16,bearing:90},1200,800,{kind:"satellite"},noop);
  assert.equal(requests.mock.callCount(),4);
  assert.match(String(requests.mock.calls[0].arguments[0]),/GoogleMapsCompatible_Level8\/8\//);
  layer.draw(ctx,{...view,zoom:16},1200,800,{kind:"custom",template},noop);
  await tick();
  assert.equal(requests.mock.callCount(),10);
  layer.dispose();
  await tick();
  assert.equal(requests.mock.callCount(),10);
  assert.ok(requests.mock.calls.every(r=>r.arguments[1]?.signal?.aborted));
});

import {movedView,snapshot,snapshotLimits,wmts} from "./providers.ts";

test("provider-specific coordinate systems and WMTS layers",()=>{
  const point={lat:39.9,lon:116.4};
  assert.deepEqual(snapshot("google",point,20),{id:"google",...point,zoom:18});
  const gcj=snapshot("amap",point,8);
  const bd=snapshot("baidu",point,8);
  assert.ok(Math.abs(gcj.lon-116.40624)<.0001);
  assert.ok(Math.abs(bd.lon-116.41263)<.0001);
  assert.throws(()=>snapshot("google",{lat:NaN,lon:1},8));
  for(const [index,key] of wmts("a&x=bad",false).entries()){
    assert.equal(new URL(key).searchParams.get("tk"),"a&x=bad");
    assert.equal(new URL(key).searchParams.get("LAYER"),index?"cva":"vec");
    assert.ok(validTileTemplate(key));
  }
  assert.deepEqual(wmts("key",true).map(u=>new URL(u).searchParams.get("LAYER")),["img","cia"]);
});

test("metered snapshot follow ignores jitter, honors zoom and wraps across the dateline",()=>{
  const p={lon:179.9999,lat:40,zoom:10};
  assert.equal(movedView(undefined,p),true);
  assert.equal(movedView(p,{...p,lon:-179.9999}),false);
  assert.equal(movedView(p,{...p,lat:40.0001}),false);
  assert.equal(movedView(p,{...p,lat:41}),true);
  assert.equal(movedView(p,{...p,zoom:11}),true);
  assert.equal(movedView(undefined,{...p,lat:NaN}),false);
});

test("snapshot preferences have hard request bounds, with independent movement thresholds",()=>{
  assert.deepEqual(snapshotLimits({mapSnapshotDelay:0,mapSnapshotDistance:-1,mapSnapshotLimit:Infinity}),
    {interval:10,distance:32,limit:20});
  assert.deepEqual(snapshotLimits({mapSnapshotDelay:60,mapSnapshotDistance:128,mapSnapshotLimit:5}),
    {interval:60,distance:128,limit:5});
  const p={lat:0,lon:0,zoom:10}, q={...p,lon:.1};
  assert.equal(movedView(p,q,32),true);
  assert.equal(movedView(p,q,128),false);
});

test("revisiting local tiles reuses bitmaps, opt-out and directory changes release them",async t=>{
  const io=mockBitmaps(t);
  t.mock.method(globalThis,"fetch",async()=>assert.fail("unexpected network"));
  const ctx=fakeCanvas(),layer=new TileLayer();
  const source=()=>localTiles([1,2].map(i=>new File(["local"],"2/"+i+"/1.png")));
  const files=source(), opts={kind:"local",files} as const;
  const other={...view,lon:45};
  layer.draw(ctx,view,128,128,opts,noop);
  await tick();
  layer.draw(ctx,other,128,128,opts,noop);
  await tick();
  assert.equal(layer.draw(ctx,view,128,128,opts,noop).drawn,1);
  assert.equal(io.closed(),0);
  layer.draw(ctx,view,128,128,{...opts,reuse:false},noop);
  assert.equal(io.closed(),1);
  layer.draw(ctx,other,128,128,{...opts,reuse:false},noop);
  await tick();
  assert.equal(io.closed(),2);
  layer.draw(ctx,other,128,128,{...opts,files:source()},noop);
  await tick();
  assert.equal(io.closed(),3);
  layer.dispose();
  assert.equal(io.closed(),4);
});

test("no-store or keyed tiles are released on pan",async t=>{
  const io=mockBitmaps(t);
  t.mock.method(globalThis,"fetch",async (url:string)=>new Response(new Blob(["tile"]),
    url.includes("?")?{}:{headers:{"Cache-Control":"no-store"}}));
  const ctx=fakeCanvas(),layer=new TileLayer();
  const opts={kind:"custom",template} as const;
  layer.draw(ctx,view,128,128,opts,noop);
  await tick();
  layer.draw(ctx,{...view,lon:45},128,128,opts,noop);
  await tick();
  assert.equal(io.closed(),1);
  const keyed={...opts,template:template+"?token=synthetic"};
  layer.draw(ctx,view,128,128,keyed,noop);
  await tick();
  layer.draw(ctx,{...view,lon:45},128,128,keyed,noop);
  await tick();
  assert.equal(io.closed(),3);
  layer.dispose();
});
