// Synthetic scene messages exercise the production entity store and model bindings.
import {chromium} from "playwright";
import assert from "node:assert/strict";
const browser=await chromium.launch();
try{
  const p=await browser.newPage();
  await p.route("https://traxis.zeadix.com/**",r=>r.abort());
  await p.goto(process.env.APP_URL??"http://localhost:5183");
  const result=await p.evaluate(async()=>{
    const {createFrame}=await import("/src/models/instances.ts");
    const {readBindings}=await import("/src/models/bindings.ts");
    const {EntityStore}=await import("/src/scene/store.ts");
    const {resolveSceneStyle}=await import("/src/scene/appearance.ts");
    const tf=new Map([["chassis",{m:Float32Array.of(0,-1,0,1,0,0,0,0,1),t:[30,10,0]}]]);
    const pose={position:{x:3,y:0,z:0},orientation:{x:0,y:0,z:0,w:1}};
    const ds={latest_log_time:()=>50,decodedAt:()=>({header:{frame_id:"chassis"},pose})};
    const frame=(rows,time=55)=>createFrame({bindings:readBindings(rows),fixed:"world",tf,ds,time,
      robot:{positions:new Map()},distance:10,channels:[{id:1,topic:"/pose"}],paint:resolveSceneStyle({},"light").forTopic()});
    const raw=Object.freeze({id:"unit",frame_id:"chassis",models:Object.freeze([{url:"keep"},{pose,url:"change"}])});
    const store=new EntityStore();
    store.apply({entities:[raw]},50);
    const extra={id:"extra",source:"builtin",model:"crate",target:"extra",offset:[1,0,0]};
    const target={...extra,id:"target",target:"entity",topic:"/vehicles",entity:"unit",slot:1};
    function inPanel(rows,time){
      const ctx=frame(rows,time);
      const urls=[];
      const scene=store.buildScene(id=>tf.get(id),undefined,m=>{urls.push(m.url);},undefined,
        ctx.mapEntity?e=>ctx.mapEntity("/vehicles",e):undefined);
      const {warning,hideBody}=ctx.finish(false);
      return {urls,models:scene.stats.models,warning,hideBody,centers:ctx.extras.map(s=>s.center.map(v=>Math.round(v*100)/100))};
    }
    return {
      selected:inPanel([target,{...extra,frame:"chassis"},{...extra,id:"pose",poseTopic:"/pose"}]),
      other:inPanel([]),
      wrong:inPanel([{...target,topic:"/other"}]),
      absent:inPanel([{...target,source:"pack",pack:"absent",version:"9.0.0"}]),
      hidden:inPanel([{...target,source:"off"}]),
      missing:inPanel([{...extra,frame:"unknown"}]),
      wrongJoint:inPanel([{...extra,model:"quad",frame:"chassis",jointTopic:"/pose"}]),
      stale:inPanel([{...extra,poseTopic:"/pose"}],3e9),
      future:inPanel([{...extra,poseTopic:"/pose"}],49),
      restored:inPanel([{...target,source:"recording"}]),
    };
  });
  assert.equal(result.selected.warning,"");
  assert.deepEqual(result.selected.urls,["keep"]);
  assert.deepEqual(result.selected.centers.map(v=>v.slice(0,2)),[[30,14],[30,11],[30,14]]);
  assert.equal(result.selected.hideBody,false);
  assert.deepEqual(result.other.urls,["keep","change"]);
  assert.equal(result.other.models,2);
  assert.deepEqual(result.wrong.urls,result.other.urls);
  assert.equal(result.wrong.warning,"missingEntity");
  assert.equal(result.absent.warning,"missingPack");
  assert.deepEqual(result.absent.urls,result.other.urls);
  assert.deepEqual(result.hidden.urls,["keep"]);
  assert.equal(result.hidden.centers.length,0);
  for(const x of [result.missing,result.stale,result.future]){
    assert.equal(x.warning,"missingPose");
    assert.equal(x.centers.length,0);
  }
  assert.equal(result.wrongJoint.warning,"missingJoints");
  assert.deepEqual(result.restored,result.other);
  console.log("PASS exact slot, independent panels, missing resources, hide/restore, TF, pose binding and time gaps");
}finally{await browser.close();}
