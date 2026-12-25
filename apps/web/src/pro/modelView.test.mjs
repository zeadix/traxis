import test from "node:test";
import assert from "node:assert/strict";
import {modelView, rotorLayers} from "./modelView.ts";
import {sample, moments} from "./nav/samples.ts";

test("motor labels stay separate and the deck bisects the depth order through a full orbit",()=>{
  for (const [id,times] of Object.entries(moments)) for(const time of times) {
    const data=sample(id,time);
    for(let i=0;i<72;i++){
      const view=modelView(data,i*Math.PI/36);
      const {hubs,far,near,plane,boat}=rotorLayers(data,view);
      assert.equal(hubs.length,data.motors.length);
      assert.deepEqual([...far,...near],hubs);
      assert.ok(far.every(m=>m.hub.depth<0));
      assert.ok(near.every(m=>m.hub.depth>=0));
      for(const [index,hub] of hubs.entries()){
        assert.equal(hub.vertical,boat||plane);
        assert.doesNotMatch(hub.transform,/NaN|Infinity/);
        const {x,y}=hub.label;
        assert.ok(x>=14 && x<=196 && y>=9 && y<=206);
        for(const {label} of hubs.slice(index+1)){
          assert.ok(Math.abs(x-label.x)>28 || Math.abs(y-label.y)>18);
        }
      }
    }
  }
});

test("airframe axes and mounts follow motor IDs through rotations and missing samples",()=>{
  const data={deviceType:"quad-flight",motors:[{id:"M2"},{id:"M1",rpm:1150},{id:"unknown"}]};
  const project=angle=>rotorLayers(data,modelView(data,angle));
  const {far,near}=project(0);
  assert.deepEqual(far.map(m=>m.id),["M1"]);
  assert.deepEqual(near.map(m=>m.id),["M2"]);
  assert.equal(near[0].rpm,undefined);
  assert.deepEqual(project(Math.PI).near.map(m=>m.id),["M1"]);
  assert.deepEqual(rotorLayers({},modelView({},0)).hubs,[]);
});
