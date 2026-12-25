import assert from "node:assert/strict";
import {chromium} from "playwright";

// Uses source modules to inject a synthetic FileSystemDirectoryHandle, never touches the disk.
const browser=await chromium.launch();
try {
  const page=await browser.newPage();
  await page.goto((process.env.APP_URL??"http://localhost:5183")+"/?pkg=/samples/drive&token=demo-secret#demo-secret");
  const result=await page.evaluate(async()=>{
    const {persistAnnotations,loadAnnotations,annotationDeepLink}=await import("/src/annotations.ts");
    const {shareUrlFor}=await import("/src/panels/registry.ts");
    const {buildReportHtml}=await import("/src/report.ts");
    const sample={timeNs:2e9,t1Ns:3e9,id:"id",note:"synthetic",createdAt:Date.now()};
    const calls=[];
    const source="local:demo";
    window.__xvDirHandle={name:"demo",getFileHandle:async()=>{throw new DOMException("denied","NotAllowedError");}};
    const denied=await persistAnnotations(source,[sample]);
    const draft=loadAnnotations(source);
    const key="xv-annots:"+source+":pending";
    const pending=localStorage.getItem(key);
    const other=await persistAnnotations("local:other",[]);
    window.__xvDirHandle={name:"demo",getFileHandle:async()=>({createWritable:async()=>({
      write:async value=>calls.push(JSON.parse(value)[0].note),close:async()=>calls.push("close")
    })})};
    const first=persistAnnotations(source,[sample]);
    const last=persistAnnotations(source,[{...sample,note:"last"}]);
    delete window.__xvDirHandle;
    const saved=await Promise.all([first,last]);
    const signed="https://example.invalid/a?token=demo-secret";
    const layout={settings:{token:"demo-secret",url:signed},timeline:{loop:[1,2]}};
    const url=new URL(shareUrlFor(layout,"/samples/drive"));
    const decoded=atob(url.searchParams.get("layout").replaceAll("-","+").replaceAll("_","/"));
    const report=buildReportHtml({pkgUrl:signed,startNs:0,endNs:4e9,channelCount:1,messageCount:2,trackCount:1,annotations:[sample],layout});
    return {denied,pending,draft:draft[0].note,other,saved,calls,cleared:!localStorage.getItem(key),
      otherCount:loadAnnotations("local:other").length,link:annotationDeepLink("/samples/drive",0,sample),
      blocked:!annotationDeepLink(signed,0,sample)&&!shareUrlFor(layout,signed),
      clean:[url.href,decoded,report].map(v=>!v.includes("demo-secret")),loop:JSON.parse(decoded).timeline.loop};
  });
  assert.equal(result.denied,"failed");
  assert.equal(result.draft,"synthetic");
  assert.equal(result.other,"local");
  assert.equal(result.otherCount,0);
  assert.equal(result.pending,"pending");
  assert.equal(result.cleared,true);
  assert.deepEqual(result.calls,["synthetic","close","last","close"]);
  assert.deepEqual(result.saved,["saved","saved"]);
  assert.equal(result.blocked,true,"signed URL");
  assert.deepEqual(result.clean,[true,true,true],"layout and report");
  assert.ok(!result.link.includes("demo-secret"));
  assert.deepEqual(result.loop,[1,2]);
  assert.equal(new URL(result.link).searchParams.get("t"),"2.000");
  await page.reload();
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem("xv-annots:local:demo"))[0].note),"last");
  console.log("OK denied writes, browser drafts, serial writes, source isolation, safe links and HTML");
}finally{await browser.close();}
