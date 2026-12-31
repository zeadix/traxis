import assert from "node:assert/strict";
import test from "node:test";
import {createTelemetrySource} from "./source.ts";
import {analysisView} from "../showcase/analysis.ts";
import {demoInner} from "./projects.ts";

test("analysis layouts bind live sampled channels and preserve the saved layout",async()=>{
  for (const id of ["aeb","regen","can","quadruped","biped","quad-flight","harbor-ais","fusion","lidar"]) {
    const ctl=new AbortController();
    const ds=await createTelemetrySource("/samples/"+id,ctl.signal);
    const channels=JSON.parse(ds.channels_json());
    const first=demoInner(id,0,channels);
    const before=structuredClone(first);
    const view=analysisView(id,channels,first);
    assert.deepEqual(first,before);
    const instrument={quadruped:"proR1",biped:"proR1","quad-flight":"proC3","harbor-ais":"proM2"}[id]??"demoCockpit";
    const control=Object.values(view.windows).find(w=>w.type===instrument);
    assert.ok(control && control.bindId!=null,id+" missing "+instrument);
    assert.ok(JSON.stringify(view.tree).includes('"'+control.id+'"'));
    for (const panel of Object.values(view.windows)) {
      for (const line of panel.settings?.series??[]) {
        const values=JSON.parse(ds.numeric_series(line.channelId,0,30e9,line.path,""));
        assert.ok(values.count>0,id+" "+line.path);
      }
    }
    const read=t=>ds.decodedAt(ds.channelIdOf("/"+id+"/state"),t*1e9);
    if(id==="harbor-ais")assert.deepEqual([21,25,28].map(t=>read(t).valid_targets),[2,1,2]);
    if(id==="quadruped")assert.equal(read(12.01).missed_contacts,1);
    if(id==="regen") {
      const energy=t=>ds.decodedAt(ds.channelIdOf("/battery_state"),t*1e9);
      assert.ok(energy(19.8).thermal_spread_c>energy(16).thermal_spread_c);
      assert.ok(energy(23).recovered_wh>energy(18).recovered_wh);
    }
    if(id==="lidar") {
      const [a,b]=view.windows.fused.settings.sceneChannels;
      const small=ds.preparedCloud(b,14e9);
      assert.ok(small.decoded.vertexCount>1000 && small.decoded.vertexCount<ds.preparedCloud(a,14e9).decoded.vertexCount);
      ctl.abort();
      assert.equal(ds.preparedCloud(b,14e9),undefined);
    }
    ctl.abort();
  }
});
