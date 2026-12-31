import {test} from "node:test";
import assert from "node:assert/strict";
import {defaultPair, envKeys, parseSceneStyle, readSceneStyle, resolveSceneStyle, rgb, sceneRoles, type SceneStyle} from "./appearance.ts";
import {decodePointCloud, type PointCloudMessage} from "./pointcloud.ts";
import {DisplayPaintBuffers, legendGradient, paintCloud, type CloudFrame} from "./cloudPaint.ts";

const source = Object.freeze({r:.201,g:.422,b:.831,a:.5});
const red = {light:"#ab1234",dark:"#ff7733"};
const blue = {light:"#2040cd",dark:"#69a7ff"};
const rgba = ({r,g,b,a}:typeof source | {r:number;g:number;b:number;a:number}) => ({r,g,b,a});

test("all scene profiles have pairs, including their environment, and isolate fixed panels", () => {
  for (const preset of ["standard","wireframe","mechanical","contrast"] as const) {
    for (const k of [...sceneRoles, ...envKeys]) {
      const pair = defaultPair(k,preset);
      assert.match(pair.light,/^#[a-f0-9]{6}$/);
      assert.match(pair.dark,/^#[a-f0-9]{6}$/);
    }
    const a = resolveSceneStyle({mode:"light",preset},"dark",{ground:"#010101"});
    const b = resolveSceneStyle({mode:"dark",preset},"light");
    assert.equal(a.environment.ground,defaultPair("ground",preset).light);
    assert.equal(b.environment.ground,defaultPair("ground",preset).dark);
    const p = a.forTopic().paint("box",source);
    assert.equal(p.surface, preset === "wireframe" ? "wire" : preset === "mechanical" ? "outline" : "solid");
    assert.equal(p.a,.5);
  }
  const style: SceneStyle = {mode:"custom",environment:{ground:red},shadow:0,light:1};
  const custom = resolveSceneStyle(style,"dark",{ground:"#000000",text:"#ddeeff"});
  assert.equal(custom.environment.ground,red.dark);
  assert.equal(custom.environment.text,"#ddeeff");
  assert.equal(custom.environment.shadow,0);
  assert.equal(resolveSceneStyle({...style,mode:"follow"},"light",{ground:"#efefef"}).environment.ground,"#efefef");
});

test("twilight defaults follow the scene theme without replacing legacy custom environments", () => {
  const resolve = (style: SceneStyle) => resolveSceneStyle(style, "dark").environment;
  for (const mode of [undefined, "follow", "light", "dark", "custom", "original"] as const) {
    const env = resolve({mode});
    assert.equal(env.backdrop, "twilight");
    assert.equal(env.gradientStrength, .82);
    assert.equal(env.customBackdrop, false);
    assert.equal(env.skyTop, mode === "light" ? "#9bafcf" : "#354665");
  }
  for (const preset of ["contrast", "mechanical", "wireframe"] as const) {
    const env = resolve({preset});
    assert.equal(env.backdrop, "horizon");
    assert.equal(env.gradientStrength, 1);
    assert.equal(env.customBackdrop, true);
    assert.equal(env.skyTop, defaultPair("skyTop", preset).dark);
  }
  const legacy = {mode:"custom", environment:{background:blue}} as const;
  assert.equal(resolve(legacy).backdrop, "flat");
  assert.equal(resolve({...legacy, mode:"follow"}).backdrop, "twilight");
  for (const key of ["skyTop", "skyHorizon", "ground", "groundFar"] as const) {
    const env = resolve({...legacy, environment:{background:blue, [key]:red}});
    assert.equal(env.backdrop, "horizon");
    assert.equal(env.gradientStrength, 1);
    assert.equal(env.customBackdrop, true);
    assert.equal(env[key], red.dark);
  }
  assert.equal(resolve({mode:"custom",environment:{grid:blue}}).backdrop, "twilight");
});

test("explicit backdrop and strength round trip even in source mode, and flat contrast uses the visible color", () => {
  for (const backdrop of ["twilight", "horizon", "soft", "flat"] as const) {
    const style = {mode:"original", preset:"contrast", backdrop, gradientStrength:.34, environment:{ground:red}};
    const parsed = parseSceneStyle(JSON.parse(JSON.stringify(style)));
    assert.deepEqual(parsed, style);
    const scene = resolveSceneStyle(parsed,"light");
    assert.equal(scene.environment.backdrop, backdrop);
    assert.equal(scene.environment.gradientStrength, .34);
    assert.equal(scene.environment.customBackdrop, false);
    assert.deepEqual(rgba(scene.forTopic().paint("box", source)), source);
  }
  const white = {light:"#ffffff", dark:"#ffffff"};
  for (const backdrop of ["flat", "soft"] as const) {
    const style = parseSceneStyle({mode:"custom", backdrop, gradientStrength:0, environment:{background:white,ground:blue}});
    const scene = resolveSceneStyle(style, "light");
    assert.equal(scene.environment.backdrop, backdrop);
    assert.equal(scene.environment.gradientStrength, 0);
    assert.ok(scene.forTopic().paint("line", {r:1,g:1,b:1,a:1}).r < .8);
  }
});

test("source mode temporarily bypasses object overrides, preserving source alpha and saved profile",()=>{
  const style: SceneStyle = {mode:"original",preset:"contrast",roles:{line:{color:red,opacity:0}},topics:{"/a":{surface:"wire",lineWidth:4}},cloud:{mode:"flat",size:7}};
  const serialized = JSON.stringify(style);
  const original = resolveSceneStyle(style,"light");
  assert.deepEqual(original.forTopic("/a").paint("line",source),{...source,lineWidth:1,textScale:1,surface:"solid"});
  assert.equal(original.cloudFor("/a").mode,undefined);
  assert.equal(JSON.stringify(style),serialized);
  assert.equal(resolveSceneStyle({...style,mode:"follow"},"light").forTopic("/a").paint("line",source).a,0);
  assert.equal(resolveSceneStyle({},"light").forTopic().paint("line",{...source,a:0}).a,0);
});

test("explicit semantics, exact topics, ordered field matches and highlighted overlays",()=>{
  const style = parseSceneStyle({
    contrast:false,roles:{pedestrian:{color:blue}, selected:{color:red}, box:{lineWidth:3}},
    topics:{"/tracks":{opacity:.8, color:red, rules:[
      {field:"attrs.level",value:"0",color:blue,opacity:.6},
      {field:"valid",value:"false",opacity:0},
      {field:"status",value:"stopped",surface:"wire"},
    ]}},
  });
  const panel = resolveSceneStyle(style,"dark");
  const generic = panel.forTopic("/pedestrian");
  assert.deepEqual(rgba(generic.paint("box",source,{})),source);
  assert.deepEqual(rgba(generic.paint("box",source,{metadata:[{key:"class",value:"person"}]})),{...rgb(blue.dark),a:.5});
  const topic = panel.forTopic("/tracks");
  const first = topic.paint("box",source,{attrs:{level:0}, valid:false});
  assert.deepEqual(rgba(first),{...rgb(blue.dark),a:.3});
  assert.equal(first.lineWidth,3);
  assert.equal(topic.paint("box",source,{data:{valid:false}}).a,0);
  assert.equal(topic.paint("sphere",source,{metadata:[{key:"status",value:"stopped"}]}).surface,"wire");
  assert.deepEqual(rgba(topic.paint("box",source,{type:"person"})),{...rgb(red.dark),a:.4});
  assert.deepEqual(rgba(topic.paint("selected",source,{valid:false})),{...rgb(red.dark),a:.5});
  assert.deepEqual(rgba(panel.forTopic("/tracks2").paint("box",source,{})),source);
  assert.equal(topic.paint("line",source,Object.create({valid:false})).a,.4);
});

test("contrast is resolved against the panel, including fixed mode, with an exact-color opt out",()=>{
  const nearWhite = {r:1,g:1,b:1,a:1};
  assert.ok(resolveSceneStyle({mode:"light"},"dark").forTopic().paint("line",nearWhite).r < .8);
  assert.equal(resolveSceneStyle({mode:"dark"},"light").forTopic().paint("line",nearWhite).r,1);
  assert.equal(resolveSceneStyle({contrast:false},"light").forTopic().paint("line",nearWhite).r,1);
});

test("JSON validation rejects invalid panels without partial mutations, including dangerous paths",()=>{
  const valid = {preset:"mechanical",roles:{robot:{color:red}},cloud:{mode:"field",min:0,max:1},topics:{"/a":{cloud:{size:5}}}};
  assert.deepEqual(parseSceneStyle(JSON.parse(JSON.stringify(valid))),valid);
  for(const value of [
    null, false, [], "bad", {unknown:1},{mode:"test"},{roles:{robot:{color:{light:"#123",dark:"#000000"}}}},
    {backdrop:"unknown"}, {backdrop:null}, {gradientStrength:-.01}, {gradientStrength:1.01},
    {gradientStrength:"0.5"}, {gradientStrength:NaN}, {customBackdrop:true},
    {roles:{line:{opacity:NaN}}},{roles:{label:{textScale:4}}},{roles:{line:{lineWidth:7}}},
    {light:-1},{shadow:2},{cloud:{max:Infinity}},{cloud:{min:3,max:1}},{cloud:{size:13}},
    {environment:{text:{light:"#010203"}}}, JSON.parse('{"topics":{"__proto__":{}}}'),
    {topics:{"/a":{rules:[{field:"nested.constructor",value:"a"}]}}},
    {topics:{"/a":{rules:Array(65).fill({field:"status",value:"error"})}}},
  ]){
    assert.throws(()=>parseSceneStyle(value));
    assert.deepEqual(readSceneStyle(value),{});
  }
});

function scan() {
  const raw = new Float32Array([3,4,0,1, NaN,1,1,2, 6,8,0,9]);
  const m:PointCloudMessage = {
    t:0,frameId:"map",pointStride:16,count:3,
    fields:["x","y","z","intensity"].map((name,i)=>({name,type:7,offset:4*i})),
    data:Buffer.from(raw.buffer).toString("base64"),
    pose:{position:{x:100,y:0,z:0},orientation:{x:0,y:0,z:0,w:1}},
  };
  const decoded = decodePointCloud(m,{mode:"field",colorField:"<distance>",retainFields:true});
  return {...decoded,topic:"/pc",mode:"field",colorField:"<distance>"} satisfies CloudFrame;
}

test("cloud recoloring keeps original coordinates and RGB, rejects missing fields, and handles nonfinite samples",()=>{
  const frame = scan(), before = frame.vertexData.slice();
  const fixed = resolveSceneStyle({cloud:{mode:"field",field:"z",min:0,max:255}},"light").cloudFor("/pc");
  const data = new Float32Array(14);
  data[2]=NaN;
  data[9]=Infinity;
  assert.equal(paintCloud({vertexData:data},fixed).legend?.range,undefined);
  data[9]=15;
  assert.deepEqual(paintCloud({vertexData:data},fixed).legend?.range,[0,255]);
  assert.deepEqual(frame.range,[5,10]);
  assert.equal(frame.vertexCount,2);
  assert.equal(before[0],103);
  for (const palette of ["turbo","mono","viridis","icefire"] as const) {
    const config = resolveSceneStyle({cloud:{mode:"field",field:"intensity",palette}},"light").cloudFor("/pc");
    const out = paintCloud(frame,config);
    assert.deepEqual(out.legend?.range,[1,9]);
    assert.equal(out.vertexData[7],106);
    assert.notDeepEqual(out.vertexData.slice(3,6),out.vertexData.slice(10,13));
    assert.match(legendGradient(palette),/^linear-gradient/);
    assert.deepEqual(paintCloud(frame,{...config,field:"<distance>",min:0,max:20}).legend?.range,[0,20]);
  }
  const missing = paintCloud(frame,resolveSceneStyle({cloud:{mode:"field",field:"temperature"}},"dark").cloudFor());
  assert.equal(missing.vertexData,frame.vertexData);
  assert.equal(missing.legend?.range,undefined);
  assert.equal(missing.legend?.field,"temperature");
  assert.deepEqual(before,frame.vertexData);
  const original = resolveSceneStyle({mode:"original",cloud:{mode:"flat"}},"light").cloudFor();
  assert.equal(paintCloud(frame,original).vertexData,frame.vertexData);
  assert.equal(paintCloud({vertexData:new Float32Array()},original).vertexData.length,0);
});

test("mixed ROS and imported clouds keep per-topic size, alpha and palette without touching the source",()=>{
  const source = new Float32Array([0,3,4,1,.5,.25,.5, 0,6,8,.25,.5,1,1]);
  const config = resolveSceneStyle({cloud:{mode:"field",field:"<distance>",size:2},topics:{"/lidar":{cloud:{mode:"flat",size:8},color:red,opacity:.5}}},"light");
  const a = paintCloud({vertexData:source},config.cloudFor("/lidar"));
  const b = paintCloud({vertexData:source},config.cloudFor("/other"));
  assert.deepEqual(b.legend?.range,[5,10]);
  assert.equal(b.size,2);
  assert.equal(a.size,8);
  assert.equal(a.vertexData[6],.25);
  assert.equal(source[6],.5);
  assert.equal(Math.round(a.vertexData[3]*255),171);
});

test("single-scan paint recycles only retired display storage, never the source or active view",()=>{
  const buffers = new DisplayPaintBuffers();
  const frame = scan(), before = frame.vertexData.slice();
  const config = resolveSceneStyle({cloud:{mode:"field",field:"intensity",palette:"icefire"}},"light").cloudFor();
  const a = paintCloud(frame,config,buffers).vertexData;
  assert.deepEqual(a,paintCloud(frame,config).vertexData);
  const other = {...config,palette:"mono" as const};
  const b = paintCloud(frame,other,buffers,a).vertexData;
  assert.notEqual(a.buffer,b.buffer);
  const c = paintCloud(frame,other,buffers,b).vertexData;
  assert.equal(a.buffer,c.buffer);
  assert.notEqual(a,c);
  assert.deepEqual(b,c);
  // If a replacement draw failed, b can still be the active scene.
  const again = paintCloud(frame,config,buffers,b).vertexData;
  assert.deepEqual(again,paintCloud(frame,config).vertexData);
  assert.deepEqual(b,paintCloud(frame,other).vertexData);
  assert.deepEqual(frame.vertexData,before);
  const smaller = buffers.copy(before.subarray(0,7),b);
  assert.equal(smaller.length,7);
  assert.deepEqual(smaller,before.subarray(0,7));
  buffers.clear();
  assert.notEqual(buffers.copy(before).buffer,a.buffer);
  assert.notEqual(new DisplayPaintBuffers().copy(before).buffer,a.buffer);
});
