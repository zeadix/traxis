import test from "node:test";
import assert from "node:assert/strict";
import {streamBytes,streamChoices,streamLevels,streamLayout,streamUrl} from "../showcase/stream.ts";
import {cameraCatalog,readWall} from "../panels/wallPlan.ts";

const headings=["front","rear","left","right","front_left","front_right","rear_left","rear_right","roof"];
const cameras=headings.map((name,i)=>({id:1+i,trackId:8-i,kind:"video",encoding:"avc",topic:"/sensors/cameras/"+name+"/raw_image"}));
const fields=["/vehicle/state","/sensors/lidar/points","/map/lane_lines","/planning/scene/objects"].map((topic,i)=>({id:20+i,topic,encoding:"json"}));

test("stream presets bind by optical axes, not converter track order",()=>{
  for (const count of [4,9]) {
    const selected=cameras.slice(0,count).reverse();
    const channels=[...fields,...selected];
    const {windows}=streamLayout(channels);
    const plan=readWall(windows.wall,cameraCatalog(selected.map(c=>c.trackId),channels,()=>false));
    assert.equal(plan.rows.length,count);
    assert.equal(plan.grid,count===4?"2x2":"3x3");
    assert.equal(plan.rows[count===9?1:0].topic,cameras[0].topic);
    if(count===9)assert.equal(plan.rows[4].topic,cameras[8].topic);
    assert.deepEqual(windows.scene3d.settings?.sceneChannels,[23,22,21]);
    assert.equal(windows.plot.bindId,20);
    assert.deepEqual(Object.keys(streamLayout(channels,1).windows),["wall"]);
    assert.deepEqual(Object.keys(streamLayout(channels,2).windows),["wall","health"]);
  }
});

test("unbound layouts do not invent channels and only reviewed URLs resolve",()=>{
  const layout=streamLayout([]);
  assert.equal(layout.windows.scene3d.bindId,null);
  assert.deepEqual(layout.windows.plot.settings?.series,[]);
  for (const level of streamLevels) {
    assert.ok(streamBytes[level]>0);
    assert.equal(streamUrl(level),"https://traxis.zeadix.com/samples/stream-"+level+".xvp");
  }
  assert.throws(()=>streamUrl("../untrusted" as never));
});

test("the local 1080p30 fixture is not offered by the remote gallery",()=>{
  assert.deepEqual(streamChoices(true),["light","standard","smooth","stress"]);
  assert.deepEqual(streamChoices(false),["light","standard","stress"]);
});
