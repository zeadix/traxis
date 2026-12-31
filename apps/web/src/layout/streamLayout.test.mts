import test from "node:test";
import assert from "node:assert/strict";
import {streamBytes,streamChoices,streamControls,streamLevels,streamLayout,streamUrl} from "../showcase/stream.ts";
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
    for (const index of [0,1,2]) {
      const layout=streamLayout(channels,index);
      assert.equal(layout.windows.demoCockpit.bindId,20);
      assert.equal(layout.windows.demoCockpit.settings?.steeringFocus,true);
      assert.equal(JSON.stringify(layout.tree).includes('"demoCockpit"'),true);
      assert.deepEqual(layout.windows.wall, index===2 ? {...windows.wall,settings:{...windows.wall.settings,showTimestamp:true}} : windows.wall);
      assert.equal("health" in layout.windows,index===2);
      assert.equal("scene3d" in layout.windows,index===0);
    }
  }
});

test("unbound layouts do not invent channels and only reviewed URLs resolve",()=>{
  const layout=streamLayout([]);
  assert.equal(layout.windows.scene3d.bindId,null);
  assert.equal(layout.windows.demoCockpit.bindId,null);
  assert.deepEqual(layout.windows.plot.settings?.series,[]);
  for (const level of streamLevels) {
    assert.ok(streamBytes[level]>0);
    assert.equal(streamUrl(level),"https://traxis.zeadix.com/samples/stream-"+level+".xvp");
  }
  assert.throws(()=>streamUrl("../untrusted" as never));
});

test("the displayed straight-line simulation is limited to the bundled highway model",()=>{
  const topic="/vehicle/state";
  const state={speed_mps:10,station_m:12,front_distance_m:13};
  for(const level of streamLevels){
    const url=streamUrl(level);
    assert.equal(streamControls(url,topic,state)?.speed_kph,36);
    assert.equal(streamControls(url,topic,state)?.steering_deg,0);
    assert.equal(streamControls(url,topic,{...state,steering_deg:24}),undefined);
    assert.equal(streamControls(url,"/other",state),undefined);
    assert.equal(streamControls(url,topic,{}),undefined);
  }
  assert.equal(streamControls("/user/stream-standard.xvp",topic,state),undefined);
  assert.ok(!("steering_deg" in state));
});

test("the local 1080p30 fixture is not offered by the remote gallery",()=>{
  assert.deepEqual(streamChoices(true),["light","standard","smooth","stress"]);
  assert.deepEqual(streamChoices(false),["light","standard","stress"]);
});
