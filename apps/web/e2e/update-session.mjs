/** Desktop updater UI under simulated IPC. Does not install software or contact the release service. */
import assert from "node:assert/strict";
import {chromium} from "playwright";

const browser=await chromium.launch();
try{
  const page=await browser.newPage({viewport:{width:1440,height:860}});
  page.setDefaultTimeout(15000);
  const errors=[];
  page.on("pageerror",e=>errors.push(String(e)));
  await page.addInitScript(()=>{
    localStorage.setItem("traxis.check","off");
    localStorage.setItem("traxis.download","on");
    window.calls=[];
    window.__TAURI_INTERNALS__={
      transformCallback:()=>1,unregisterCallback:()=>{},
      async invoke(name,args){
        if(name==="update_info")return {enabled:true,version:localStorage.getItem("runtime")||"0.2.7",received:524288,total:1048576};
        if(name==="check_update")return {version:"0.3.0",bytes:1048576,generation:12,published:"2026-01-08T13:00:00Z"};
        if(name==="install_update"||name==="download_update"){
          window.calls.push([name,args.generation]);
          if(name==="download_update")await new Promise((ok,fail)=>{window.finish=()=>ok();window.fail=()=>fail("signature");});
        }
        if(name==="probe_path"){window.probed=args.path;return {kind:"unknown"};}
        return null;
      },
    };
  });
  await page.goto((process.env.XV_BASE??"http://localhost:5183")+"/?lang=zh");
  await page.locator("[data-launch-manual]").click();
  await page.locator(".xv-blank-workspace").waitFor();
  const header=page.locator(".xv-version-button");
  const dialog=page.locator("dialog.xv-version");
  const click=name=>dialog.getByRole("button",{name,exact:true}).click();
  await header.click();
  await click("检查更新");
  await dialog.getByText(/更新包大小 · 1.0 MiB/).waitFor();
  await dialog.getByText(/发布日期 · .*2026/).waitFor();
  await click("稍后");
  await header.filter({hasText:"50%"}).waitFor();
  await page.evaluate(()=>window.fail());
  await header.click();
  await dialog.getByText("更新包签名验证失败，已阻止安装。").waitFor();
  assert.deepEqual(await page.evaluate(()=>window.calls),[["download_update",12]]);
  await click("检查更新");
  await page.waitForFunction(()=>window.calls.length===2);
  await page.evaluate(()=>window.finish());
  await dialog.getByText("更新包签名已验证").waitFor();
  await click("安装并重启");
  await page.waitForFunction(()=>window.calls.at(-1)?.[0]==="install_update");
  await page.evaluate(()=>{
    const state=JSON.parse(localStorage.getItem("traxis.installPending"));
    if(state.target!=="0.3.0")throw Error("missing upgrade handoff");
    localStorage.setItem("runtime",state.target);
    localStorage.setItem("xv-recent",JSON.stringify([{url:"/demo/example.xvp",ts:123,name:"example.xvp"}]));
    localStorage.setItem("traxis.installPending",JSON.stringify({...state,recentTs:123,seconds:2.5}));
  });
  await page.reload();
  await dialog.getByText(/已启动更新后的版本/).waitFor();
  assert.equal(await page.evaluate(()=>localStorage.getItem("traxis.installPending")),null);
  assert.equal(await page.evaluate(()=>window.probed),undefined);
  await click("恢复上次工作区和播放位置");
  await page.waitForFunction(()=>window.probed==="/demo/example.xvp");
  assert.deepEqual(errors,[]);
  console.log("OK desktop IPC mock · progress, verification failure, explicit install and optional workspace reopening");
}finally{await browser.close();}
