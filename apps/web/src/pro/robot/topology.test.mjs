import assert from "node:assert/strict";
import test from "node:test";
import {identifyUrdf} from "./topology.ts";

function model(chains) {
  const parts=['<?xml version="1.0"?><robot name="four_leg_humanoid"><link name="base"/>'];
  for (const [prefix,segments] of chains) {
    let parent="base";
    for (const segment of segments) {
      const [token,type="revolute"]=segment.split(":");
      const name=prefix+"_"+token;
      parts.push('<link name="'+name+'"/>',
        '<joint name="'+name+'_joint" type="'+type+'"><parent link="'+parent+'"/><child link="'+name+'"/></joint>');
      parent=name;
    }
  }
  return parts.join("\n")+"</robot>";
}

const names=["FL","FR","RL","RR","ML","MR","HL","HR"];
const legs=names.map(id=>[id,["hip","knee","foot:fixed"]]);
const arms=["left","right"].map(id=>[id,["shoulder","elbow","wrist","tool0:fixed"]]);
const wheels=["left","right"].map(id=>[id,["wheel:continuous"]]);
test("URDF suggestions depend on independent actuated chains with structural endpoints",()=>{
  for (const [blocks,expected] of [
    [legs.slice(0,2),"legs"],[legs.slice(0,4),"quadruped"],[legs.slice(0,6),"hexapod"],[legs,"legs"],
    [arms,"bimanual"],[[...arms,...legs.slice(0,2)],"humanoid"],[wheels,"wheeled"],
    [[arms[0],...wheels],"mobile-pick"],[names.slice(0,4).map(id=>[id,["hip","knee","wheel:continuous"]]),"wheel-leg"]
  ]) {
    const xml=model(blocks);
    const result=identifyUrdf(xml);
    assert.equal(result.profile,expected);
    assert.equal(result.evidence.length,blocks.length);
    assert.deepEqual(result,identifyUrdf(model([...blocks].reverse())));
    assert.deepEqual(result,identifyUrdf(xml.replaceAll('"',"'").replaceAll(" name=", " \n name = ")));
  }
});

test("URDF topology ignores names alone, passive markers, duplicate limbs and transmission joints",()=>{
  for (const raw of [
    model([arms[0]]),model([legs[1]]),model(names.map(id=>[id,["motor","joint2","j3"]])),
    model(names.map(id=>[id,["hip:fixed","knee:fixed","foot:fixed"]])),
    model(names.map(id=>[id,["wheel:fixed"]])),
    model([["a",["hip","knee","foot","toe:fixed","toe2:fixed"]]]),
    model([["a",["shoulder","elbow","wrist","left_gripper","right_gripper"]]]),
    model([arms[0]]).replace("</robot>","<!--"+model([arms[1]])+"--></robot>"),
  ]) assert.deepEqual(identifyUrdf(raw),{profile:"",evidence:[]});
  const xml=model(arms).replace("</robot>",'<transmission><joint name="a"/><link name="staged"/></transmission></robot>');
  assert.equal(identifyUrdf(xml).profile,"bimanual");
});

test("URDF topology declines incomplete, cyclic, malformed or non-URDF data",()=>{
  const ok=model(wheels);
  const orphan=ok.replace("</robot>",'<link name="orphan"/></robot>');
  const cycle=ok.replace("</robot>",'<link name="loop"/><joint name="x" type="fixed"><parent link="loop"/><child link="loop"/></joint></robot>');
  for (const xml of [
    "",null,"<robot/>",ok.slice(0,-1),ok+"<extra/>","<!DOCTYPE robot>"+ok,orphan,cycle,
    ok.replace('link="base"','link="lost"'),ok.replaceAll("right_","left_"),
    ok.replaceAll("continuous","broken"),ok.replace("<joint","<joint type='fixed'"),
    ok.replace("</joint>","</joint2>"),ok.replace("</robot>","<!--</robot>"),
  ]) assert.equal(identifyUrdf(xml).profile,"");
});
