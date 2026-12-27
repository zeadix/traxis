import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {chromium} from "playwright";

const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1440,height:940},acceptDownloads:true});
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const layout=JSON.parse(readFileSync("public/samples/drive/layout.json","utf8"));
  layout.inner={version:1,tree:"lib",windows:{lib:{id:"lib",type:"library",bindId:null}}};
  const url=new URL(process.env.XV_BASE??"http://localhost:5183");
  url.search=new URLSearchParams({pkg:"/samples/drive",lang:"zh",layout:Buffer.from(JSON.stringify(layout)).toString("base64url")}).toString();
  await page.goto(url.href);
  const panel=page.locator('[data-panel-type="library"]');
  const button=name=>panel.getByRole("button",{name,exact:true});
  await button("收录本记录").click();
  const incoming={format:"xvdata-recordings/1",recordings:[
    {url:"/second",tag:"shared",start:100,end:200,topics:["/speed"]},
    {url:"/third",tag:"other",start:300,end:400,topics:["/speed"]},
  ]};
  await panel.locator('input[type=file]').setInputFiles({
    name:"records.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(incoming))
  });
  await panel.getByRole("button",{name:/确认合并/}).click();
  const batch=panel.locator("[data-library-batch]");
  await batch.locator("summary").click();
  await batch.getByRole("checkbox").check();
  await batch.locator("input[list]").fill("private-123");
  await button("移入项目").click();
  const filters=panel.locator("[data-library-filter]");
  await filters.locator("select").selectOption("project:private-123");
  await panel.locator("tr").filter({hasText:"second"}).getByRole("checkbox").check();
  await button("收藏").click();
  await button("只看收藏").click();
  await panel.locator("tbody tr").filter({hasText:"third"}).waitFor({state:"hidden"});
  assert.equal(await panel.locator("tbody tr").count(),1);
  const [download]=await Promise.all([
    page.waitForEvent("download"),panel.getByRole("button",{name:/导出清单/}).click()
  ]);
  const exported=readFileSync(await download.path(),"utf8");
  assert.equal(JSON.parse(exported).recordings.length,3);
  assert.doesNotMatch(exported,/private-123|favorite/);
  await page.reload();
  await button("只看收藏").click();
  await panel.locator("tbody tr").filter({hasText:"second"}).waitFor();
  assert.equal(await panel.locator("tbody tr").count(),1);
  await button("只看收藏").click();
  await batch.locator("summary").click();
  await batch.getByRole("checkbox").check();
  const remove=batch.getByRole("button",{name:"从索引移除"});
  page.once("dialog",d=>d.dismiss());
  await remove.click();
  assert.equal(await panel.locator("tbody tr").count(),3);
  page.once("dialog",d=>d.accept());
  await remove.click();
  await panel.locator("tbody tr").filter({hasText:"second"}).waitFor({state:"hidden"});
  assert.deepEqual(await page.evaluate(()=>["xv-review-library-v1","traxis-library-local-v1"]
    .map(key=>JSON.parse(localStorage.getItem(key)))),[[],[]]);
  assert.deepEqual(errors,[]);
  console.log("OK · local categories, batch actions, persistence and portable catalog isolation");
} finally {
  await browser.close();
}
