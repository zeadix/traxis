import test from "node:test";
import assert from "node:assert/strict";
import { layoutOrder, layoutRevision, recordLayoutUse, toggleLayoutPin, updateLayoutRefs } from "./layoutRecent.ts";

test("Layout pins and history follow renames and stay local to the recording", t => {
  const values = new Map([
    ["traxis.layoutPins:one", '["local:A",false,"local:A",null,""]'],
    ["traxis.layoutRecent:one", "not json"],
  ]);
  const storage = {
    getItem: (key:string) => values.get(key) ?? null,
    setItem: (key:string,value:string) => values.set(key,value),
  };
  const events = new EventTarget();
  for(const [key,value] of Object.entries({localStorage:storage,window:events})) {
    const previous = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>{
      if(previous)Object.defineProperty(globalThis,key,previous);
      else Reflect.deleteProperty(globalThis,key);
    });
  }
  let changes=0;
  events.addEventListener(layoutRevision,()=>changes++);
  assert.deepEqual(layoutOrder("one"),{pins:["local:A"],recent:[]});
  assert.deepEqual(layoutOrder("two"),{pins:[],recent:[]});
  toggleLayoutPin("one","project:gps");
  assert.deepEqual(layoutOrder("one").pins,["project:gps","local:A"]);
  toggleLayoutPin("one","project:gps");
  for(const name of "ABCDEFGFA")recordLayoutUse("one","local:"+name);
  assert.equal(changes,9);
  updateLayoutRefs("one","local:A","local:H");
  const recent=["local:H","local:F","local:G","local:E","local:D","local:C"];
  assert.deepEqual(layoutOrder("one"),{pins:["local:H"],recent});
  updateLayoutRefs("one","local:H");
  assert.deepEqual(layoutOrder("one"),{pins:[],recent:recent.slice(1)});
  storage.setItem=()=>{throw Error("storage disabled");};
  assert.doesNotThrow(()=>recordLayoutUse("one","local:J"));
  assert.equal(changes,9);
});
