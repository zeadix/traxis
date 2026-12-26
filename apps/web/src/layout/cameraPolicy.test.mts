import test from "node:test";
import assert from "node:assert/strict";
import {applyCameraPreset,compatibleEncoders,presets,selectedPolicies,policyError} from "../cameraPolicy.ts";

const channels=["/rgb","/depth"].map((name,i)=>({name,type:"Image",hz:15,image:{
  width:1280,height:720,format:i?"16UC1":"rgb8",transcodable:i===0}}));
const encoders=["mjpeg","h264_nvenc","libx264","libx265"];
test("camera presets respect protected topics, raw reset and selection",()=>{
  const p=applyCameraPreset(channels,{},presets.balanced);
  assert.deepEqual(Object.keys(p),["/rgb"]);
  assert.deepEqual(selectedPolicies(p,["/depth"]),{});
  assert.deepEqual(selectedPolicies(p,[]),p);
  assert.deepEqual(applyCameraPreset(channels,p,presets.raw),{});
  assert.deepEqual(applyCameraPreset(channels,{"/depth":presets.hd},presets.raw),{});
  assert.equal(policyError(p,channels,["h264"],encoders),null);
  assert.equal(policyError(p,channels,["h264"],[]),"/rgb");
  assert.equal(policyError(p,[],["h264"],encoders),"/rgb");
  assert.equal(policyError({"/depth":presets.frame},channels,["jpeg"],encoders),"/depth");
});
test("invalid policies cannot silently fall back to another codec",()=>{
  assert.deepEqual(compatibleEncoders("h264",encoders),["h264_nvenc","libx264"]);
  for(const invalid of [{encoder:"libx265"},{fps:-1},{fps:0.05},{width:2},{height:1},{width:2.2},{gop:0},{crf:25},{bitrate:0}]){
    assert.equal(policyError({"/rgb":{...presets.hd,...invalid}},channels,["h264"],encoders),"/rgb");
  }
});
