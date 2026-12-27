// Run from the repository root with a local viewer and a built xvp-agent.
import assert from "node:assert/strict";
import {once} from "node:events";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {randomUUID} from "node:crypto";
import {spawn} from "node:child_process";
import {createServer} from "node:net";
import {chromium} from "../../apps/web/node_modules/playwright/index.mjs";
import {dismissLaunch} from "../../apps/web/e2e/lib/launch.mjs";

const base=process.env.XV_BASE||"http://localhost:5183";
const servers=[0,1].map(()=>createServer().listen(0,"127.0.0.1"));
await Promise.all(servers.map(s=>once(s,"listening")));
const [control,preview]=servers.map(s=>"127.0.0.1:"+s.address().port);
await Promise.all(servers.map(s=>new Promise(resolve=>s.close(resolve))));
const root=mkdtempSync(join(tmpdir(),"traxis-task-"));
const token=randomUUID();
const agent=spawn("python3",["tools/agent/traxis_agent.py","manage","--source","synthetic",
  "--listen",control,"--serve",preview,"--origin",base,"-o",root,"--archive",join(root,"sealed")],
  {env:{...process.env,TRAXIS_AGENT_TOKEN:token},stdio:["ignore","ignore","inherit"]});
let browser;
try{
  browser=await chromium.launch();
  const page=await browser.newPage({viewport:{width:1440,height:960}});
  const errors=[];
  page.on("pageerror",e=>errors.push(String(e)));
  page.setDefaultTimeout(15000);
  await page.goto(base+"/?lang=zh");
  await dismissLaunch(page);
  const panel=page.locator("dialog.xv-device");
  const click=name=>panel.getByRole("button",{name,exact:true}).click();
  await page.locator("#xv-device-open").click();
  await panel.getByLabel("采集服务地址").fill("http://"+control);
  await panel.getByLabel("访问令牌").fill(token);
  await click("连接");
  await panel.getByText("/demo",{exact:true}).click();
  await panel.locator(".xv-device-policy summary").click();
  await panel.getByText("归档与源分段共用磁盘").waitFor();
  await panel.locator(".xv-record-tasks summary").click();
  await panel.getByLabel("分段秒数").fill("53");
  await panel.getByLabel("任务模板名称").fill("Demo A");
  await click("保存");
  await panel.getByLabel("分段秒数").fill("12");
  const preset=await page.evaluate(()=>JSON.parse(localStorage.getItem("traxis.recordingPresets"))[0]);
  assert.equal(preset.servicePolicy.archive,true);
  assert.equal(JSON.stringify(preset).includes(root),false);
  await click("载入");
  assert.equal(await panel.getByLabel("分段秒数").inputValue(),"53");
  assert.equal(await page.evaluate(key=>JSON.stringify(localStorage).includes(key),token),false);
  await click("开始录制");
  await click("调整录制话题");
  await panel.getByText("/demo",{exact:true}).click();
  await click("换段并应用");
  await panel.getByRole("button",{name:"调整录制话题"}).waitFor();
  await click("本机实时查看");
  await page.waitForFunction(()=>window.__xvPkg?.channels_json().includes("/demo")&&window.__xvPkg.end_time_ns()>0);
  const initial=await page.evaluate(()=>window.__xvPkg.start_time_ns());
  await page.locator("#xv-device-open").click();
  await click("立即分段");
  await page.waitForFunction(start=>window.__xvPkg?.start_time_ns()>start,initial);
  await click("停止录制");
  await panel.getByText(/· 已连接/).waitFor();
  assert.deepEqual(errors,[]);
  console.log("OK recorder presets, retuning, XVP preview reconnect and credential isolation");
}finally{
  await browser?.close();
  if(agent.exitCode===null){const stopped=once(agent,"exit");agent.kill();await stopped;}
  rmSync(root,{recursive:true,force:true});
}
