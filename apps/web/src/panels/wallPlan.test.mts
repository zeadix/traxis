import assert from "node:assert/strict";
import { test } from "node:test";
import { cameraLayers, suggestCalibration, toggleWallLayers, uniqueTopic, bindCamera, cameraCatalog, changeRow, pixelScale, readWall, sourceOf, swapRows,
  visibleWall, wallGrid, wallQuality } from "./wallPlan.ts";

const channels = [
  {id:1,trackId:0,topic:"/front",kind:"video",encoding:"h264"},
  {id:2,trackId:1,topic:"/right",kind:"video",encoding:"h264"},
  {id:3,topic:"/left",encoding:"image"},
  {id:4,topic:"/other",encoding:"custom"},
];
const catalog = cameraCatalog([0,1],channels,c=>c.encoding==="image");
const wall = (settings={})=>({type:"wall" as const,id:"wall",bindId:null,settings});
const initial = readWall(wall(),catalog);
const topics = (plan=initial)=>visibleWall(plan).list.map(r=>r.topic);

test("legacy order, hidden, solo, focus and quality survive migration",()=>{
  assert.deepEqual(topics(),["/front","/right","/left"]);
  assert.deepEqual(topics(readWall(wall({order:["i3","v1"], hidden:["v0"]}),catalog)),["/left","/right"]);
  assert.deepEqual(topics(readWall(wall({solo:"v1"}),catalog)),["/right"]);
  assert.deepEqual(topics(readWall(wall({focus:"i3"}),catalog)),["/left","/front","/right"]);
  assert.equal(wallQuality(wall({originalQuality:true})),"original");
  assert.equal(wallQuality(wall({originalQuality:true,quality:"auto"})),"auto");
});

test("swapping, replacing and adding use one visible view per camera",()=>{
  const [front,right,left] = initial.rows;
  const swapped = bindCamera(initial,catalog.sources[1],front);
  assert.deepEqual(topics(swapped),["/right","/front","/left"]);
  const moved = swapRows({...initial,primary:true,lead:front.id},front,left);
  assert.equal(visibleWall(moved).focus?.topic,"/left");
  const hidden = changeRow(initial,right,{hidden:true});
  assert.deepEqual(topics(bindCamera(hidden,catalog.sources[1],front)),["/right","/left"]);
  const manual = bindCamera({...initial,auto:false},catalog.sources[3],left);
  assert.deepEqual(topics(manual),["/front","/right","/other"]);
  assert.deepEqual(topics(bindCamera(manual,catalog.sources[2])),["/front","/right","/other","/left"]);
  const empty = readWall(wall({wallPlan:{rows:[],auto:false}}),catalog);
  assert.deepEqual(topics(empty),[]);
  assert.deepEqual(topics(bindCamera(empty,catalog.sources[1])),["/right"]);
});

test("restore by path when IDs change, preserve missing and ambiguous slots",()=>{
  const plan = changeRow({...initial,auto:false},initial.rows[0],{alias:"A"});
  const saved = wall({wallPlan:JSON.parse(JSON.stringify(plan))});
  const other = cameraCatalog([0,5],[{...channels[0],trackId:5},{...channels[1],trackId:0}],()=>false);
  const restored = readWall(saved,other);
  assert.equal(restored.rows[0].alias,"A");
  assert.deepEqual(restored.rows.map(r=>sourceOf(r,other)?.track),[5,0,undefined]);
  const ambiguous = cameraCatalog([2,3],[{...channels[0],trackId:2},{...channels[0],trackId:3}],()=>false);
  assert.equal(sourceOf(readWall(saved,ambiguous).rows[0],ambiguous),undefined);
  assert.deepEqual(topics(readWall(wall({wallPlan:{rows:[null,{}]}}),catalog)),topics());
});

test("grid capacity, focus and source-pixel mapping",()=>{
  assert.deepEqual(wallGrid({grid:"3x2"},6,false,false),{cols:3,rows:2,filmstrip:false,overflow:false});
  assert.equal(wallGrid({grid:"2x2"},6,false,false).overflow,true);
  assert.equal(wallGrid({grid:"3x3"},6,true,true).filmstrip,true);
  assert.equal(wallGrid({grid:"custom",columns:99},6,false,false).cols,12);
  assert.equal(wallGrid({grid:"custom",rows:0},6,false,false).rows,1);
  assert.equal(pixelScale("contain",100,100,400,200),0.25);
  assert.equal(pixelScale("cover",100,100,400,200),0.5);
  assert.equal(pixelScale("none",100,100,400,200),1);
});

test("projection follows its camera, not its tile, and preserves independent layer overrides",()=>{
  const base = toggleWallLayers({...initial,projection:{scene:"/objects",lanes:"/road"}},true);
  const override = {scene:"/boxes",lanes:"",calibration:"/front/info",frame:" optical ",enabled:false};
  const changed = changeRow(base,base.rows[0],{projection:override});
  const swapped = bindCamera(changed,catalog.sources[1],changed.rows[0]);
  const saved = readWall(wall({wallPlan:JSON.parse(JSON.stringify(swapped))}),catalog);
  assert.equal(cameraLayers(saved,saved.rows[0]).scene,"/objects");
  assert.equal(cameraLayers(saved,saved.rows[0]).calibration,undefined);
  assert.deepEqual(cameraLayers(saved,saved.rows[1]),{...override,frame:"optical"});
  const again = toggleWallLayers(saved,true);
  assert.equal(cameraLayers(again,again.rows[1]).enabled,true);
  assert.equal(cameraLayers(again,again.rows[1]).lanes,"");
  assert.equal(cameraLayers(again,again.rows[1]).calibration,"/front/info");
  assert.equal(cameraLayers(initial,initial.rows[0]).enabled,false);
});
test("ambiguous topics and unrelated camera namespaces are not automatically paired",()=>{
  const a={...channels[0],topic:"/car/front/camera_info"};
  const b={...channels[1],topic:"/car/rear/camera_info"};
  const scaled={...b,topic:"/car/front/image/traxis/traxis_camera_info"};
  assert.equal(suggestCalibration("/car/front/image/traxis",[a,scaled]),scaled);
  assert.equal(suggestCalibration("/car/front/image/traxis",[a,scaled,scaled]),undefined);
  assert.equal(suggestCalibration("/car/front/image",[a,scaled]),a);
  assert.equal(suggestCalibration("/car/front/image/compressed",[b,a]),a);
  assert.equal(suggestCalibration("/car/front/image",[b]),undefined);
  assert.equal(suggestCalibration("/car/front/image",[a,a]),undefined);
  assert.equal(uniqueTopic([a,a],a.topic),undefined);
  assert.equal(uniqueTopic([a,b],b.topic),b);
});
