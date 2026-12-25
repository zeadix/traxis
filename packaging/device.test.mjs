// Run with a local viewer and TRAXIS_WRITER pointing to the built xvp-agent.
import {chromium} from '../apps/web/node_modules/playwright/index.mjs';
import {dismissLaunch} from '../apps/web/e2e/lib/launch.mjs';
import {spawn, execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {createServer} from 'node:net';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {once} from 'node:events';
const base=process.env.XV_BASE||'http://localhost:5183';
const token=randomUUID(), temp=mkdtempSync(join(tmpdir(),'traxis-device-'));
const sock=createServer().listen(0,'127.0.0.1');
await once(sock,'listening');
const port=sock.address().port;
await new Promise(r=>sock.close(r));
const address='127.0.0.1:'+port;
const agent=spawn('python3',['tools/agent/traxis_agent.py','manage','--source','synthetic','--listen',address,'--origin',base,'-o',temp],
 {env:{...process.env,TRAXIS_AGENT_TOKEN:token},stdio:['ignore','ignore','inherit']});
let browser;
try{
  browser=await chromium.launch();
  const page=await browser.newPage({viewport:{width:1480,height:960}});
  page.setDefaultTimeout(10000);
  const errors=[],requests=[];
  page.on('pageerror',e=>errors.push(String(e)));
  page.on('response',r=>{if (r.url().includes('/v1/files/'))requests.push([new URL(r.url()).pathname,r.status()]);});
  await page.addInitScript(()=>{window.showSaveFilePicker=undefined;});
  await page.goto(base+'/?lang=zh');
  await dismissLaunch(page);
  const action=n=>page.getByRole('button',{name:n,exact:true}).last().click();
  await action('设备与录制');
  const panel=page.locator('dialog.xv-device');
  await panel.getByLabel('采集服务地址').fill('http://'+address);
  await panel.getByLabel('访问令牌').fill(token);
  await action('连接');
  await panel.getByLabel('查找话题').fill(' DM  ');
  await panel.getByText('/demo',{exact:true}).click();
  await action('开始录制');
  await panel.getByText(/· 录制中/).waitFor();
  assert.equal(await panel.getByText('关于与更新').count(),0);
  await page.keyboard.press('Escape');
  await page.route('**/version.json',route=>route.fulfill({json:{version:'999.0.0'}}));
  await page.locator('.xv-version-button').click();
  await action('检查更新');
  const reload=page.getByRole('button',{name:'刷新并更新'});
  await reload.waitFor();
  assert.ok(await reload.isDisabled(),'an active recording must block a viewer refresh');
  await action('稍后');
  await action('设备与录制');
  await action('立即分段');
  await panel.getByRole('button',{name:'录制历史'}).click();
  await panel.getByRole('button',{name:'下载',exact:true}).first().waitFor();
  await action('保存事件');
  await page.waitForTimeout(310);
  await action('停止录制');
  await panel.getByRole('button',{name:'下载',exact:true}).nth(2).waitFor();
  await panel.getByText(/· 已连接/).waitFor();
  await page.keyboard.press('Escape');
  await action('版本更新');
  assert.ok(await reload.isEnabled());
  await action('稍后');
  await page.locator('#xv-device-history').click();
  const file=page.waitForEvent('download');
  await action('下载');
  const path=join(temp,'result.xvp');
  await (await file).saveAs(path);
  execFileSync(process.env.TRAXIS_CLI||'xvdata',['validate',path]);
  await panel.getByRole('button',{name:'打开',exact:true}).first().click();
  try{
    await page.waitForFunction(()=>window.__xvPkg?.channels_json().includes('/demo'));
    await page.waitForTimeout(600);
    assert(!requests.some(([,s])=>s>=400),JSON.stringify(requests));
    assert(requests.some(([url])=>url.includes('/tracks/')));
    assert.equal(await page.evaluate(t=>JSON.stringify(localStorage).includes(t)||location.href.includes(t),token),false);
    assert.deepEqual(errors,[]);
  }catch(e){console.log(requests,errors,(await page.locator('body').innerText()).slice(0,410));throw e;}
  console.log('OK device controls, split, event, download, XVP playback and session token');
  const updates=await browser.newPage();
  await updates.addInitScript(()=>{
    window.actions=[];
    window.aboutLinks=[];
    window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
      if(cmd==='open_about_link'){
        window.aboutLinks.push(args.key);
        if(args.key==='email')throw Error('no mail client');
        return null;
      }
      if(cmd==='update_info')return {version:'0.2.7',enabled:true};
      if(cmd.includes('update'))window.actions.push(cmd);
      if(cmd==='check_update'){
        if(window.actions.length===1)throw Error('offline');
        return {generation:8,version:'0.3.0',notes:'Signed test release'};
      }
      if(cmd==='install_update'&&args.generation!==8)throw Error('obsolete');
      return null;
    },transformCallback:()=>1,unregisterCallback:()=>{}};
  });
  await updates.goto(base+'/?lang=zh');
  await dismissLaunch(updates);
  const click=name=>updates.getByRole('button',{name,exact:true}).last().click({timeout:5000});
  await click('设备与录制');
  const device=updates.getByRole('dialog',{name:'设备与录制'});
  assert.equal(await device.getByRole('button',{name:'关于与更新'}).count(),0);
  await updates.keyboard.press('Escape');
  await click('v0.2.7');
  const about=updates.getByRole('dialog',{name:'关于与更新'});
  await about.waitFor();
  for(const key of ['website','source','issues','email']){
    await about.locator('[data-about-link="'+key+'"]').click();
  }
  assert.deepEqual(await updates.evaluate(()=>window.aboutLinks),['website','source','issues','email']);
  await about.getByText(/无法打开链接/).waitFor();
  assert.equal(await about.locator('code').innerText(),'msr.rsm@qq.com');
  assert.equal(await about.getByRole('button',{name:'设备与录制'}).count(),0);
  await updates.waitForFunction(()=>window.actions.length>0);
  assert.deepEqual(await updates.evaluate(()=>window.actions),['check_update']);
  await click('检查更新');
  await about.getByText('Signed test release').waitFor();
  await click('稍后');
  await click('版本更新');
  assert.deepEqual(await updates.evaluate(()=>window.actions),['check_update','check_update']);
  await click('立即升级并重启');
  await updates.waitForFunction(()=>window.actions.includes('install_update'));
  assert.deepEqual(await updates.evaluate(()=>window.actions),['check_update','check_update','download_update','install_update']);
  console.log('OK desktop bridge mock · offline throttle, manual check and upgrade');
}finally{
  await browser?.close();
  if(agent.exitCode===null){const stopped=once(agent,'exit');agent.kill();await stopped;}
  rmSync(temp,{recursive:true,force:true});
}
