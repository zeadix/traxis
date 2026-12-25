import assert from "node:assert/strict";
import test from "node:test";
import {parseUrdf, UrdfParseError} from "../ros/urdf.ts";
import words from "./robotWords.json" with {type:"json"};

test("Invalid URDF retains a diagnostic code for translation after loading", () => {
  assert.throws(()=>parseUrdf("<!DOCTYPE robot><robot/>"),err=>{
    assert.ok(err instanceof UrdfParseError);
    assert.equal(err.code,"urdfDocument");
    assert.match(words[err.code][0],/\p{Script=Han}/u);
    assert.match(words[err.code][1],/DOCTYPE/);
    return true;
  });
  const joint = new UrdfParseError("urdfJoint","right_knee");
  assert.equal(joint.detail,"right_knee");
  assert.doesNotMatch(words[joint.code][1],/\p{Script=Han}/u);
  assert.equal(new UrdfParseError("urdfAxis","a".repeat(300)).detail.length,120);
});
