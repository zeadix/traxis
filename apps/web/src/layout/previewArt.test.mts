import assert from "node:assert/strict";
import test from "node:test";
import {previewPanels} from "./previewArt.ts";

test("preview follows custom split percentages and the selected tab, without changing saved data",()=>{
  const tabs=["plot","map","audio"];
  const preview=previewPanels({
    type:"split",direction:"row",splitPercentages:[60,40],children:[
      "camera",
      {type:"split",direction:"column",children:[{type:"tabs",tabs,activeTabIndex:1},"states"]},
    ],
  });
  assert.deepEqual(preview,[
    {id:"camera",x:0,y:0,width:180,height:155,tabs:["camera"],active:0},
    {id:"map",x:180,y:0,width:120,height:77.5,tabs:["plot","map","audio"],active:1},
    {id:"states",x:180,y:77.5,width:120,height:77.5,tabs:["states"],active:0},
  ]);
});

test("empty, collapsed and unselected panes do not turn into fake panels",()=>{
  assert.deepEqual(previewPanels(null),[]);
  assert.deepEqual(previewPanels({type:"tabs",tabs:[],activeTabIndex:0}),[]);
  assert.deepEqual(previewPanels({
    type:"split",direction:"row",splitPercentages:[0,100],children:["hidden","visible"],
  }),previewPanels("visible"));
});
