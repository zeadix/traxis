/**
 * 布局历史单元测试：node --experimental-strip-types --test src/dock/history.test.mts
 * 守住：结构变化和显式面板编辑进历史、一次拖分栏合并成一条、撤销只还原结构（保留面板当前设置）、新的一步清掉重做。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { applySnapshot, classifyChange, emptyHistory, HISTORY_MAX, pushHistory, redo, RESIZE_COALESCE_MS, undo, type LayoutCore } from "./history.ts";

interface Win {
  type: string;
  settings?: Record<string, unknown>;
}
type L = LayoutCore<Win>;
const win = (type: string, settings?: Record<string, unknown>): Win => ({ type, settings });
const layout = (tree: L["inner"]["tree"], windows: Record<string, Win>, outerTree: L["outerTree"] = { type: "split", direction: "row", children: ["a", "b"] }): L => ({
  outerTree,
  inner: { tree, windows },
});
const base = () => layout({ type: "split", direction: "row", children: ["plot-1", "raw-1"], splitPercentages: [60, 40] }, { "plot-1": win("plot"), "raw-1": win("raw") });

test("分类：增删面板、移动、tab 重排是结构变化", () => {
  const b = base();
  const added = layout({ type: "split", direction: "row", children: [{ type: "split", direction: "row", children: ["plot-1", "plot-2"] }, "raw-1"] }, { ...b.inner.windows, "plot-2": win("plot") });
  assert.equal(classifyChange(b, added), "structure");
  assert.equal(classifyChange(added, b), "structure");
  const tabs = layout({ type: "tabs", tabs: ["plot-1", "raw-1"], activeTabIndex: 0 }, b.inner.windows);
  assert.equal(classifyChange(b, tabs), "structure", "合并成 tab 组");
  const reordered = layout({ type: "tabs", tabs: ["raw-1", "plot-1"], activeTabIndex: 0 }, b.inner.windows);
  assert.equal(classifyChange(tabs, reordered), "structure", "tab 重排");
  const outerMoved = layout(b.inner.tree, b.inner.windows, { type: "split", direction: "column", children: ["a", "b"] });
  assert.equal(classifyChange(b, outerMoved), "structure", "外层窗口换了方向");
});

test("分类：拖分栏是 resize，切 tab 是 tab，改设置是 settings", () => {
  const b = base();
  const resized = layout({ type: "split", direction: "row", children: ["plot-1", "raw-1"], splitPercentages: [55, 45] }, b.inner.windows);
  assert.equal(classifyChange(b, resized), "resize");
  const tabs = layout({ type: "tabs", tabs: ["plot-1", "raw-1"], activeTabIndex: 0 }, b.inner.windows);
  const switched = layout({ type: "tabs", tabs: ["plot-1", "raw-1"], activeTabIndex: 1 }, tabs.inner.windows);
  assert.equal(classifyChange(tabs, switched), "tab");
  const retuned = layout(b.inner.tree, { ...b.inner.windows, "plot-1": win("plot", { yMin: 1 }) });
  assert.equal(classifyChange(b, retuned), "settings");
  assert.equal(classifyChange(null, b), "structure");
});

test("切 tab 与改设置不进历史；第一次拿到布局也没有可撤销的东西", () => {
  const b = base();
  let h = emptyHistory<Win>();
  h = pushHistory(h, null, classifyChange(null, b), 0);
  assert.equal(h.past.length, 0);
  const retuned = layout(b.inner.tree, { ...b.inner.windows, "plot-1": win("plot", { yMin: 1 }) });
  h = pushHistory(h, b, classifyChange(b, retuned), 10);
  assert.equal(h.past.length, 0, "改设置不进历史");
  const tabs = layout({ type: "tabs", tabs: ["plot-1", "raw-1"], activeTabIndex: 0 }, retuned.inner.windows);
  h = pushHistory(h, retuned, classifyChange(retuned, tabs), 20);
  const switched = layout({ type: "tabs", tabs: ["plot-1", "raw-1"], activeTabIndex: 1 }, tabs.inner.windows);
  h = pushHistory(h, tabs, classifyChange(tabs, switched), 30);
  assert.equal(h.past.length, 1, "合并成 tab 组进历史，切 tab 不进");
});

test("一次拖分栏合并成一条；停顿超过上限算另一次", () => {
  const b = base();
  let h = pushHistory(emptyHistory<Win>(), b, "resize", 0);
  assert.equal(h.past.length, 1);
  for (let i = 1; i <= 30; i++) h = pushHistory(h, b, "resize", i * 16);
  assert.equal(h.past.length, 1, "30 次连续提交只有一条");
  h = pushHistory(h, b, "resize", 30 * 16 + RESIZE_COALESCE_MS + 1);
  assert.equal(h.past.length, 2);
  // 拖分栏中间切了一下 tab：之后的拖动另起一条
  h = pushHistory(h, b, "tab", 30 * 16 + RESIZE_COALESCE_MS + 2);
  h = pushHistory(h, b, "resize", 30 * 16 + RESIZE_COALESCE_MS + 3);
  assert.equal(h.past.length, 3);
});

test("撤销 / 重做：还原结构，保留面板当前的设置与绑定", () => {
  const b = base();
  const added = layout({ type: "split", direction: "row", children: [{ type: "split", direction: "row", children: ["plot-1", "plot-2"] }, "raw-1"] }, { ...b.inner.windows, "plot-2": win("plot") });
  let h = pushHistory(emptyHistory<Win>(), b, "structure", 0);
  h = pushHistory(h, added, "settings", 1); // 不进历史，但布局本身变了（这里直接拿改过设置的布局继续）
  const retuned = layout(added.inner.tree, { ...added.inner.windows, "plot-1": win("plot", { yMin: 1 }) });
  // 把「加了面板」这一步的提交补上：added 才是 push 之后的当前布局
  const back = undo(h, retuned);
  assert.ok(back);
  assert.deepEqual(back!.layout.inner.tree, b.inner.tree, "结构回到加面板之前");
  assert.deepEqual(back!.layout.inner.windows, { "plot-1": win("plot", { yMin: 1 }), "raw-1": win("raw") }, "plot-2 没了，plot-1 用当前的设置");
  const forward = redo(back!.history, back!.layout);
  assert.ok(forward);
  assert.deepEqual(forward!.layout.inner.tree, added.inner.tree);
  assert.deepEqual(forward!.layout.inner.windows["plot-2"], win("plot"), "重新出现的面板用历史里的定义");
  assert.equal(undo(forward!.history, forward!.layout) !== null, true);
});

test("回到过去再往前走，原来的重做不作数", () => {
  const b = base();
  let h = pushHistory(emptyHistory<Win>(), b, "structure", 0);
  const back = undo(h, b)!;
  assert.equal(back.history.future.length, 1);
  const other = layout({ type: "split", direction: "row", children: ["plot-1"] }, { "plot-1": win("plot") });
  h = pushHistory(back.history, other, "structure", 100);
  assert.equal(h.future.length, 0, "新的一步清掉重做");
  assert.equal(redo(h, other), null);
});

test("条目数有上限", () => {
  let cur: L = base();
  let h = emptyHistory<Win>();
  for (let i = 0; i < HISTORY_MAX + 20; i++) {
    const next = layout(cur.inner.tree, { ...cur.inner.windows, [`x-${i}`]: win("plot") }, cur.outerTree);
    h = pushHistory(h, cur, "structure", i * 10_000);
    cur = next;
  }
  assert.equal(h.past.length, HISTORY_MAX);
});

test("applySnapshot 只换结构，其余字段原样带过", () => {
  const cur = { ...base(), version: 2 as const, extra: "keep" };
  const snap = { outerTree: "a", innerTree: "plot-1", windows: { "plot-1": win("plot", { old: true }) } };
  const out = applySnapshot(cur, snap);
  assert.deepEqual(out, { ...cur, outerTree: "a", inner: { ...cur.inner, tree: "plot-1", windows: { "plot-1": cur.inner.windows["plot-1"] } } });
});

test("scoped wall edits coalesce by alias field and do not reset another panel", () => {
  const b = base();
  const make = (alias:string, value:number) => layout(b.inner.tree, {
    "plot-1":win("plot",{value}), "raw-1":win("wall",{alias})
  });
  const edit = {panel:"raw-1",group:"left"};
  const a = make("",1), current = make("AB",2);
  let h = pushHistory(emptyHistory<Win>(),a,edit,0);
  h = pushHistory(h,make("A",1),edit,40);
  assert.equal(h.past.length,1);
  const back = undo(h,current)!;
  assert.deepEqual(back.layout,make("",2));
  assert.deepEqual(redo(back.history,back.layout)!.layout,current);
  assert.equal(pushHistory(h,current,{panel:"raw-1",group:"right"},100).past.length,2);
});

test("replacing a layout restores its name and bindings even if the window IDs are identical",()=>{
  const a={layoutEntry:"local:a",outerTree:"workspace",inner:{tree:"one",windows:{one:{bindId:1}}}};
  const b={...a,layoutEntry:"local:b",inner:{tree:"one",windows:{one:{bindId:2}}}};
  const h=pushHistory(emptyHistory(),a,"replace",100);
  const previous=undo(h,b);
  assert.deepEqual(previous.layout,a);
  assert.deepEqual(redo(previous.history,previous.layout).layout,b);
});

test("workspace focus is transient, closing a workspace is undoable",()=>{
  const a:L={...base(),outerTree:{type:"tabs",tabs:["workspace","workspace-2"],activeTabIndex:0},
    extraWorkspaces:{"workspace-2":null}};
  const b:L={...a,activeWorkspace:"workspace-2",inner:{...a.inner,tree:null},
    extraWorkspaces:{workspace:a.inner.tree},outerTree:{type:"tabs",tabs:["workspace","workspace-2"],activeTabIndex:1}};
  assert.equal(classifyChange(a,b),"tab");
  const closed={...base(),outerTree:"workspace"};
  const h=pushHistory(emptyHistory<Win>(),b,classifyChange(b,closed),1);
  const back=undo(h,closed)!;
  assert.deepEqual(back.layout,b);
  assert.deepEqual(redo(back.history,back.layout)!.layout,closed);
});

test("batch configuration undo and redo restore only the edited panels", () => {
  const before = layout("plot-1", {
    "plot-1": win("plot", { color: "blue" }),
    "plot-2": win("plot", { color: "red" }),
    "raw-1": win("raw", { depth: 0 }),
  });
  const current = layout("plot-1", {
    "plot-1": win("plot", { color: "green" }),
    "plot-2": win("plot", { color: "green" }),
    "raw-1": win("raw", { depth: 4 }),
  });
  const history = pushHistory(emptyHistory<Win>(), before, { panel: "plot-1", also: ["plot-2"] }, 1);
  const previous = undo(history, current)!;
  assert.deepEqual(previous.layout.inner.windows, { ...before.inner.windows, "raw-1": current.inner.windows["raw-1"] });
  assert.deepEqual(redo(previous.history, previous.layout)!.layout, current);
});
