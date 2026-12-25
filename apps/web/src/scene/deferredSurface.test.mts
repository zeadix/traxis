import assert from "node:assert/strict";
import { test } from "node:test";
import { deferredSurface } from "./deferredSurface.ts";

function mockSurface(options: { incomplete?: boolean; fence?: boolean; waitFailed?: boolean; busy?: boolean; lost?: boolean } = {}) {
  const pending = new Map<number,FrameRequestCallback>();
  const resources = new Set<object>();
  let id = 0;
  let blits = 0;
  let bound: unknown;
  const create = () => {
    const handle = {};
    resources.add(handle);
    return handle;
  };
  const release = (handle:object|null) => {
    if(handle) assert.ok(resources.delete(handle), "resource released twice");
  };
  const gl = {
    FRAMEBUFFER_COMPLETE:1, WAIT_FAILED:2, TIMEOUT_EXPIRED:3,
    createFramebuffer:create, createRenderbuffer:create,
    deleteFramebuffer:release, deleteRenderbuffer:release, deleteSync:release,
    fenceSync:()=>options.fence===false?null:create(),
    clientWaitSync:(_handle:unknown, _flags:number, timeout:number)=>{
      assert.equal(timeout,0);
      return options.waitFailed ? 2 : options.busy ? 3 : 4;
    },
    bindFramebuffer(_type:number, value:unknown){bound=value;},
    bindRenderbuffer(){}, renderbufferStorage(){}, framebufferRenderbuffer(){},
    checkFramebufferStatus:()=>options.incomplete?0:1,
    isContextLost:()=>!!options.lost, blitFramebuffer(){blits++;}, flush(){},
  } as unknown as WebGL2RenderingContext;
  Object.assign(globalThis,{
    requestAnimationFrame:(callback:FrameRequestCallback)=>{pending.set(++id,callback);return id;},
    cancelAnimationFrame:(index:number)=>pending.delete(index),
  });
  const surface=deferredSurface(gl);
  function flush(){
    const callbacks=[...pending.values()];
    pending.clear();
    callbacks.forEach(fn=>fn(performance.now()));
  }
  const state=()=>[resources.size,pending.size,blits,bound];
  return {surface,flush,state};
}

test("GL surface keeps a single full-size pending frame and releases all handles on pause", t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const {surface,flush,state}=mockSurface();
  assert.ok(surface.begin(1280,720));
  surface.end(true);
  assert.deepEqual(state(),[4,1,0,null]);
  flush();
  assert.deepEqual(state(),[3,0,1,null]);
  t.mock.timers.tick(1500);
  assert.ok(surface.begin(1280,720));
  surface.end(true);
  t.mock.timers.tick(500);
  assert.deepEqual(state(),[4,1,1,null]);
  flush();
  t.mock.timers.tick(2000);
  assert.deepEqual(state(),[0,0,2,null]);
  assert.ok(surface.begin(640,360));
  surface.end(true);
  surface.destroy();
  flush();
  assert.deepEqual(state(),[0,0,2,null]);
});

test("GL resize and an interrupted draw cannot present stale or partial content",()=>{
  const {surface,flush,state}=mockSurface();
  assert.ok(surface.begin(1024,768));
  surface.end(true);
  assert.ok(surface.begin(800,600));
  surface.end(false);
  flush();
  assert.deepEqual(state(),[0,0,0,null]);
  assert.equal(surface.begin(8192,8192),false);
  surface.destroy();
});

test("GL never blocks a busy GPU and never presents after context loss",()=>{
  const options = {busy:true, lost:false};
  const {surface,flush,state} = mockSurface(options);
  assert.ok(surface.begin(640,360));
  surface.end(true);
  flush();
  assert.deepEqual(state(),[4,1,0,null]);
  // A second draw must submit the previous frame before reusing its attachment.
  assert.ok(surface.begin(640,360));
  surface.end(true);
  assert.deepEqual(state(),[4,1,1,null]);
  options.lost = true;
  options.busy = false;
  flush();
  assert.equal(surface.begin(640,360),false);
  assert.deepEqual(state(),[0,0,1,null]);
});

test("GL allocation and sync failures return to direct rendering",()=>{
  for(const options of [{incomplete:true},{fence:false},{waitFailed:true}]){
    const {surface,flush,state}=mockSurface(options);
    if(surface.begin(800,600)){
      surface.end(true);
      flush();
    }
    assert.equal(surface.begin(800,600),false);
    surface.destroy();
    assert.deepEqual(state(),[0,0,options.incomplete?0:1,null]);
  }
});
