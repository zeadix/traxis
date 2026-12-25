import test from "node:test";
import assert from "node:assert/strict";
import { activateWorkspace, newWorkspace, revealUtility } from "../dock/workspaces.ts";
import { fingerprint, restoreWorkspaces, workspaceGeometry } from "./workspaceContent.ts";

const source = {
  version:2, outerTree:"workspace", outerWindows:{},
  inner:{version:1,tree:"v",windows:{ v:{id:"v",type:"raw",bindId:3} }},
};
test("Opening utility windows or activating a workspace does not mark a layout modified",()=>{
  const tools = {...source, outerTree:revealUtility(source.outerTree,"settings",1200)};
  assert.equal(fingerprint(tools),fingerprint(source));
  const two = newWorkspace(tools,"workspace",true);
  assert.notEqual(fingerprint(two),fingerprint(source));
  const first = activateWorkspace(two,"workspace");
  assert.equal(fingerprint(first),fingerprint(two));
  const dock = revealUtility(two.outerTree,"timeline",1200);
  assert.equal(fingerprint({...two,outerTree:dock}),fingerprint(two));
  assert.notEqual(fingerprint({...two, inner:{...two.inner,tree:null}}),fingerprint(two));
});
test("Restoring a named layout keeps current tools and all split and tab geometry",()=>{
  const saved = newWorkspace(newWorkspace(source,"workspace",true),"workspace-2",false);
  const split = {type:"split",direction:"row",children:["workspace",
    {type:"tabs",tabs:["workspace-2","workspace-3"],activeTabIndex:1}],splitPercentages:[60,40]};
  const current = {...source,outerTree:revealUtility(source.outerTree,"timeline",1200)};
  const restored = restoreWorkspaces(current,{...saved,outerTree:split});
  assert.deepEqual(workspaceGeometry(restored.outerTree),split);
  assert.equal(restored.outerTree.children[1],"timeline");
  assert.equal(restored.activeWorkspace,"workspace-3");
  assert.deepEqual(restored.extraWorkspaces,saved.extraWorkspaces);
  assert.equal(fingerprint(restored),fingerprint({...saved,outerTree:split}));
  assert.equal(restoreWorkspaces(restored,source).extraWorkspaces,undefined);
  assert.deepEqual(restoreWorkspaces(restored,source).outerTree,current.outerTree);
});
