import test from "node:test";
import assert from "node:assert/strict";
import {recordingBudget} from "../recorderBudget.ts";

test("raw camera pre-roll reflects bytes and selection, not only configured seconds",()=>{
  const rate=1920*1080*1.5*30;
  const topics=Array.from({length:4},(_,i)=>({name:"cam"+i,type:"raw",hz:30,rate}));
  const stats={bufferLimit:128*1024*1024,preSeconds:30};
  const budget=recordingBudget(topics,[],10*rate,stats,false);
  assert.equal(budget.seconds?.toFixed(2),"0.36");
  assert.equal(budget.short,true);
  assert.equal(budget.remaining,2.5);
  assert.equal(recordingBudget(topics,["cam0"],10*rate,stats,false).remaining,10);
  assert.equal(recordingBudget([],[],1,stats,false).remaining,null);
  assert.equal(recordingBudget(topics,[],1,{...stats,remainingSeconds:0},true).remaining,0);
});

test("archive estimates account for shared disks, backlog, reserve and missing disks",()=>{
  const topics=[{name:"/a",type:"raw",hz:3,rate:10}];
  const stats={archiveShared:true,archiveOutstanding:100,archiveFree:1200};
  assert.equal(recordingBudget(topics,[],1000,stats,false,200).remaining,45);
  assert.equal(recordingBudget(topics,[],1000,{...stats,archiveShared:false},false,200).remaining,90);
  assert.equal(recordingBudget(topics,[],1000,{...stats,archiveFree:null},false).remaining,null);
  assert.equal(recordingBudget(topics,[],1000,{...stats,remainingSeconds:9},true).remaining,9);
});
