import assert from "node:assert/strict";
import test from "node:test";
import {
  angleError, atOrBefore, canMeasurePath, commandAgeNs, distance, grid, jointSide, jointValues, nearestPathPoint, pathPoints,
  pose, previousNs, quaternion, rotationQuat, rpy, sampleCursor, violations,
} from "./robotData.ts";

const origin = {position:{x:1,y:2,z:0},orientation:{x:0,y:0,z:0,w:1}};
const header = {frame_id:"base_link"};

test("joint names, missing values, duplicates and independent limit violations",()=>{
  const a=jointValues({name:["finger","wrist","bad","bad"],position:[.1,null,3,4],velocity:[-.5,NaN]});
  assert.deepEqual([...a.keys()],["finger","wrist"]);
  assert.deepEqual(a.get("finger"),{name:"finger",position:.1,velocity:-.5,effort:undefined});
  assert.deepEqual(violations(a.get("finger"),{lower:0,upper:.1,velocity:.2,effort:2}),["velocity"]);
  assert.deepEqual(violations({name:"x",effort:-1,position:-2},{lower:-1,effort:.8}),["position","effort"]);
  assert.equal(a.get("wrist").position,undefined);
  const b=jointValues({joint_names:["wrist","finger"],desired:{positions:[1,2]}});
  assert.equal(b.get("finger").position,2);
  assert.equal(jointValues({}).size,0);
  assert.equal(jointSide("/right/tool_pose"),"right");
  assert.equal(jointSide("left_elbow"),"left");
  assert.equal(jointSide("upright"),"other");
});

test("comparison uses prior commands within tolerance only, including exact ties",()=>{
  const points=[{ns:100,value:"a"},{ns:200,value:"b"},{ns:200,value:"c"}];
  assert.equal(atOrBefore(points,50),undefined);
  assert.equal(atOrBefore(points,199),"a");
  assert.equal(atOrBefore(points,200),"c");
  assert.equal(atOrBefore(points,200+commandAgeNs),"c");
  assert.equal(atOrBefore(points,201+commandAgeNs),undefined);
  assert.equal(atOrBefore([],0),undefined);
});

test("FK rotation, position comparison and unknown reference frames",()=>{
  const q=rotationQuat([0,-1,0,1,0,0,0,0,1]);
  assert.ok(Math.abs(rpy(q)[2]-Math.PI/2)<1e-8);
  assert.deepEqual(rotationQuat([-1,0,0,0,-1,0,0,0,1]),[0,0,1,0]);
  assert.equal(quaternion([0,0,0,0]),undefined);
  assert.equal(quaternion(undefined),undefined);
  const a=pose({header, pose:{pose:origin}});
  assert.deepEqual(a.p,[1,2,0]);
  assert.equal(distance(a,pose({header,pose:{position:[4,6,0]}})),5);
  assert.equal(distance(a,pose({pose:origin})),undefined);
  assert.equal(distance(a,pose({frame_id:"world",pose:origin})),undefined);
  assert.equal(distance(a,pose({header})),undefined);
  assert.equal(angleError(a,{frame:a.frame,q:[0,0,0,-1]}),0);
  assert.equal(angleError(a,{frame:a.frame,q:[0,0,1,0]}),180);
  assert.equal(angleError(a,{frame:"map",q:[0,0,1,0]}),undefined);
});

test("grid bounds and same-frame paths",()=>{
  const data={header,info:{width:2,height:1,resolution:.1,origin},data:[0,100]};
  assert.equal(grid(data).yaw,0);
  assert.equal(grid({...data,data:[0]}),undefined);
  assert.equal(grid({...data,info:{...data.info,resolution:0}}),undefined);
  assert.equal(grid({...data,info:{...data.info,origin:{}}}),undefined);
  assert.equal(grid({...data,info:{...data.info,width:1e8}}),undefined);
  assert.deepEqual(pathPoints({header,poses:[{pose:origin}]},"base_link"),[[1,2]]);
  assert.equal(pathPoints({header,poses:[{frame_id:"map",pose:origin}]},"base_link"),undefined);
  assert.equal(pathPoints({poses:[{pose:origin}]},""),undefined);
});

test("navigation deviation projects to the closest segment and clamps to its endpoints",()=>{
  const plan=[[0,0],[4,0],[4,0],[4,5]];
  assert.deepEqual(nearestPathPoint([1,2],plan),{point:[1,0],distance:2});
  assert.deepEqual(nearestPathPoint([5,3],plan),{point:[4,3],distance:1});
  assert.deepEqual(nearestPathPoint([4,8],plan),{point:[4,5],distance:3});
  assert.deepEqual(nearestPathPoint([0,0],plan),{point:[0,0],distance:0});
  assert.deepEqual(nearestPathPoint([7,4],[[4,0],[4,0]]),{point:[4,0],distance:5});
  assert.equal(nearestPathPoint([1,0],[[0,0]]),undefined);
});

test("the deviation budget accepts full paths and rejects empty or oversized comparisons",()=>{
  const plan=Array.from({length:1001},(_,index)=>[index,0]);
  assert.ok(canMeasurePath(1000,plan));
  assert.equal(canMeasurePath(1001,plan),false);
  assert.equal(canMeasurePath(0,plan),false);
  assert.equal(canMeasurePath(1,undefined),false);
  assert.equal(canMeasurePath(1,[[0,0]]),false);
});

test("backscan crosses a mixed-track block boundary without looking into the future",()=>{
  const t0=1_700_000_000_000_000_000;
  const boundary=t0+1_675_000_000;
  const prior=t0+1_650_000_000;
  const next=t0+1_700_000_000;
  const ds={latest_log_time:(_id,at)=>at>=boundary ? next : prior};
  assert.ok(previousNs(t0)<t0);
  assert.equal(previousNs(11),10);
  const hit=sampleCursor(ds,1,t0+1_699_938_560);
  assert.equal(hit.ns,prior);
  assert.ok(hit.cursor<boundary);
  assert.equal(ds.latest_log_time(1,hit.cursor),prior);
  assert.equal(sampleCursor(ds,1,next).ns,next);
  assert.equal(sampleCursor(ds,1,t0),undefined);
  assert.equal(sampleCursor({latest_log_time:()=>-1},1,t0),undefined);
  assert.equal(sampleCursor({},1,NaN),undefined);
});
