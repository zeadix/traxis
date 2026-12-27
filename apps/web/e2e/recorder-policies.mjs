// UI and wire-level checks against an isolated, synthetic agent.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser=await chromium.launch();
try {
  const page=await browser.newPage({locale:"zh-CN",viewport:{width:1440,height:900}});
  page.setDefaultTimeout(15000);
  const base=process.env.XV_BASE??process.env.APP_URL??"http://localhost:5183";
  const dialog=page.locator("dialog.xv-device");
  const btn=name=>dialog.getByRole("button",{name,exact:true});
  const errors=[],commands=[];
  page.on("pageerror",e=>errors.push(e.message));
  const status={
    topics:["/rgb","/depth"].map((name,i)=>({name,type:"Image",rate:100000,hz:30,
      image:{format:i?"16UC1":"rgb8",width:1920,height:1080,transcodable:i===0}})),
    supportsCameraRetune:true,control:true,active:false,paused:false,event:false,device:"synthetic",messages:200,source:"synthetic",
    rate:200000,dropped:0,free:1e10,capacity:2e10,encoders:["libx264","mjpeg"],cameraCodecs:["h264","jpeg"],
  };
  await page.route("http://127.0.0.1:9121/v1/**",async route=>{
    const req=route.request();
    const headers={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"Authorization, Content-Type",
      "Access-Control-Allow-Methods":"GET,POST,OPTIONS","Access-Control-Allow-Private-Network":"true",
      "Cross-Origin-Resource-Policy":"cross-origin"};
    if(req.method()==="OPTIONS")return route.fulfill({headers,status:204});
    if(req.headers().authorization!=="Bearer synthetic")return route.fulfill({headers,status:403});
    if(req.method()==="GET")return route.fulfill({headers,json:req.url().endsWith("/history")?[]:status});
    const cmd=req.postDataJSON();
    commands.push(cmd);
    if(cmd.action==="estimate")return route.fulfill({headers,json:{estimate:{rate:250000,remainingSeconds:120,cameras:{}}}});
    if(cmd.action==="start")Object.assign(status,{active:true,selectedTopics:cmd.topics,cameraPolicies:cmd.cameras,writeRate:220000});
    if(cmd.action==="retune")Object.assign(status,{cameraPolicies:cmd.cameras});
    if(cmd.action==="trigger")Object.assign(status,{event:true,eventTopics:cmd.topics});
    if(cmd.action==="pause")Object.assign(status,{paused:true,recordingSeconds:63});
    if(cmd.action==="resume")Object.assign(status,{paused:false,recordingSeconds:63});
    if(cmd.action==="stop")Object.assign(status,{active:false,event:false,paused:false});
    return route.fulfill({headers,json:{ok:true}});
  });
  await page.goto(base+"/?pkg=/samples/drive&lang=zh",{waitUntil:"domcontentloaded"});
  await page.locator("#xv-device-open").click();
  await dialog.locator("input[type=password]").fill("synthetic");
  await btn("连接").click();
  await dialog.getByText("/rgb",{exact:true}).waitFor();
  await btn("相机策略").click();
  const panel=dialog.locator(".xv-camera-policy");
  await panel.locator("select").first().selectOption("balanced");
  await btn("应用到已选相机").click();
  assert.match(await panel.innerText(),/仅可原样保存/);
  await panel.locator("summary").first().click();
  await panel.getByLabel("最大宽度").fill("1");
  assert.ok(await btn("开始录制").isDisabled());
  await panel.getByLabel("最大宽度").fill("960");
  await panel.getByLabel("保留原始消息").check();
  await btn("检查配置并估算").click();
  await panel.locator("output").waitFor();
  assert.deepEqual(Object.keys(commands[0].cameras),["/rgb"]);
  assert.equal(commands[0].cameras["/rgb"].width,960);
  assert.equal(commands[0].cameras["/rgb"].keepOriginal,true);
  await btn("录制配置").click();
  const inputs=dialog.locator(".xv-device-list input");
  await inputs.first().check();
  await btn("保存事件").click();
  await btn("停止录制").waitFor();
  assert.ok(await inputs.last().isDisabled());
  assert.deepEqual(commands.at(-1),{action:"trigger",topics:["/rgb"]});
  assert.ok(await btn("暂停录制").isDisabled());
  await dialog.getByText(/事件窗口保存原始消息/).waitFor();
  await btn("停止录制").click();
  await btn("开始录制").click();
  await btn("停止录制").waitFor();
  assert.equal(commands.at(-1).cameras["/rgb"].codec,"h264");
  await btn("相机策略").click();
  await btn("调整相机策略").click();
  await panel.locator("summary").first().click();
  await panel.getByLabel("最大宽度").fill("1");
  assert.ok(await btn("换段并应用").isDisabled());
  await panel.getByLabel("最大宽度").fill("640");
  await panel.getByLabel("目标码率").fill("1234");
  await btn("检查配置并估算").click();
  await panel.locator("output").waitFor();
  await btn("换段并应用").click();
  await btn("调整相机策略").waitFor();
  await btn("录制监控").click();
  const retune=commands.at(-1);
  assert.equal(retune.action,"retune");
  assert.deepEqual(retune.topics,["/rgb"]);
  assert.equal(retune.cameras["/rgb"].width,640);
  assert.equal(retune.cameras["/rgb"].bitrate,1234);
  await btn("暂停录制").click();
  await btn("继续录制").waitFor();
  assert.deepEqual(commands.at(-1),{action:"pause"});
  assert.equal(await dialog.locator("time").textContent(),"01:03");
  assert.ok(await btn("保存事件").isDisabled());
  assert.ok(await inputs.first().isDisabled());
  await btn("继续录制").click();
  await btn("暂停录制").waitFor();
  assert.deepEqual(commands.at(-1),{action:"resume"});
  await btn("停止录制").click();
  await btn("开始录制").waitFor();
  assert.deepEqual(commands.at(-1),{action:"stop"});
  await btn("相机策略").click();
  await btn("全部恢复原样").click();
  await btn("开始录制").click();
  await btn("停止录制").waitFor();
  assert.deepEqual(commands.at(-1).cameras,{});
  await btn("停止录制").click();
  await btn("开始录制").waitFor();
  assert.deepEqual(errors,[]);
  console.log("OK camera policy, estimates, event capture, topic scope, stop and raw reset");
}finally{await browser.close();}
