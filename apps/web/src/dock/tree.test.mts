/**
 * 停靠树引擎单元测试：node --experimental-strip-types --test src/dock/tree.test.mts
 * 重点守住「叶子 id 集合守恒」与「无 0% 隐身节点」两条不变量。
 */
import { fitSidebarWidth, separateWorkspaceTabs, newWorkspace, closeWorkspace, singleWorkspace, startDock, upgradeStartDock } from "./workspaces.ts";
import {resolveDropTarget} from "./geometry.ts";

import test from "node:test";
import assert from "node:assert/strict";
import {
  applyDrop,
  convertLegacyToNary,
  findLeafPath,
  firstLeafId,
  getNodeAtPath,
  insertBesideShare,
  idsOf,
  insertBesideId,
  mergeIntoTabsAt,
  mergeWithLeaf,
  normalizeTree,
  placeNewPanel,
  removeAtPath,
  resizeSplit,
  rootEdgeWrap,
  setTabActive,
} from "./tree.ts";
import type { DragSource, DropIntent, MosaicNode, MosaicPath } from "./types.ts";

const ids = (t: MosaicNode<string> | null) => [...idsOf(t)].sort().join(",");
const split = (direction: "row" | "column", children: MosaicNode<string>[], splitPercentages?: number[]): MosaicNode<string> =>
  ({ type: "split", direction, children, splitPercentages });
const tabs = (list: string[], active = 0): MosaicNode<string> => ({ type: "tabs", tabs: list, activeTabIndex: active });

const win = (id: string, originPath: MosaicPath = [], kind: DragSource["kind"] = "window"): DragSource => ({ ids: [id], originPath, kind, label: id });
const intentSplit = (targetId: string, position: "top" | "bottom" | "left" | "right"): DropIntent =>
  ({ kind: "split", targetId, position, rect: { x: 0, y: 0, width: 10, height: 10 } });
const intentMergeLeaf = (targetId: string): DropIntent => ({ kind: "tab-merge", targetId, rect: { x: 0, y: 0, width: 10, height: 10 } });
const intentMergeGroup = (anchorTabId: string, index?: number): DropIntent => ({ kind: "tab-merge", anchorTabId, index, rect: { x: 0, y: 0, width: 10, height: 10 } });
const intentReorder = (anchorTabId: string, index: number): DropIntent => ({ kind: "tab-merge", anchorTabId, index, reorder: true, rect: { x: 0, y: 0, width: 10, height: 10 } });
const intentRoot = (position: "top" | "bottom" | "left" | "right"): DropIntent => ({ kind: "root-edge", position, rect: { x: 0, y: 0, width: 10, height: 10 } });

/** 断言无 0 权重（防 0% 隐身）。 */
function assertNoZeroWeights(t: MosaicNode<string> | null): void {
  const walk = (n: MosaicNode<string> | null): void => {
    if (!n || typeof n !== "object") return;
    if (n.type === "split") {
      if (n.splitPercentages) for (const w of n.splitPercentages) assert.ok(w > 0, `splitPercentages 必须全为正：${n.splitPercentages}`);
      n.children.forEach(walk);
    } else {
      n.tabs.forEach(walk);
    }
  };
  walk(t);
}

test("removeAtPath 折叠单孩子 split 与单 tab tabs", () => {
  const tree = split("row", ["a", split("column", ["b", "c"], [50, 50])], [40, 60]);
  const after = removeAtPath(tree, [1, 0]); // 删 b → 列折叠成叶子 c
  assert.deepEqual(after, split("row", ["a", "c"], [40, 60]));
  const after2 = removeAtPath(tree, [0]); // 删 a → 根折叠
  assert.equal(ids(after2), "b,c");
  assert.deepEqual(removeAtPath(tabs(["x", "y"]), [0]), "y"); // 单 tab 组解体
});

test("insertSplitBesideId：同向直接插入并减半权重；异向 50/50 包裹；tabs 组爬升", () => {
  const tree = split("row", ["a", "b"], [60, 40]);
  const t1 = insertBesideId(tree, "a", "x", "right");
  assert.deepEqual((t1 as { children: MosaicNode<string>[] }).children, ["a", "x", "b"]);
  assert.deepEqual((t1 as { splitPercentages: number[] }).splitPercentages, [30, 30, 40]);

  const t2 = insertBesideId(t1, "a", "y", "right");
  assert.deepEqual((t2 as { children: MosaicNode<string>[] }).children, ["a", "y", "x", "b"]);
  const w = (t2 as { splitPercentages: number[] }).splitPercentages;
  assert.ok(Math.abs(w.reduce((p, c) => p + c, 0) - 100) < 0.01);

  // 异向：列拆包 50/50
  const t3 = insertBesideId(tree, "a", "x", "bottom");
  const cell = getNodeAtPath(t3, [0]) as { type: string; children: MosaicNode<string>[] };
  assert.equal(cell.type, "split");
  assert.deepEqual(cell.children, ["a", "x"]);

  // 目标在 tabs 组内：插入到组旁边（x 在组之后）
  const tree4 = split("row", [tabs(["m", "n"]), "z"], [50, 50]);
  const t4 = insertBesideId(tree4, "n", "x", "right");
  const children4 = (t4 as { children: MosaicNode<string>[] }).children;
  assert.equal(children4.length, 3);
  assert.equal(ids(children4[0]), "m,n");
  assert.equal(children4[1], "x");
});

test("mergeWithLeaf / mergeIntoTabsAt：标题栏合并与 Tab 栏插入", () => {
  const tree = split("row", ["a", "b"], [50, 50]);
  const t = mergeWithLeaf(tree, "a", ["x"]);
  assert.deepEqual(getNodeAtPath(t, [0]), tabs(["a", "x"], 1));
  const t2 = mergeIntoTabsAt(t, "a", ["y"], 1); // 插到中间
  assert.deepEqual(getNodeAtPath(t2, [0]), tabs(["a", "y", "x"], 1));
});

test("applyDrop：拖到标题栏合并 Tab（新组成为根）", () => {
  const tree = split("row", ["a", "b"], [50, 50]);
  const next = applyDrop(tree, win("b", [1]), intentMergeLeaf("a"));
  assert.deepEqual(next, tabs(["a", "b"], 1));
  assert.equal(ids(next), "a,b");
  assertNoZeroWeights(next);
});

test("applyDrop：拖到既有 Tab 栏按 index 插入并激活（组随源删除上浮为根）", () => {
  const tree = split("row", [tabs(["a", "b"]), "c"], [50, 50]);
  const next = applyDrop(tree, win("c", [1]), intentMergeGroup("a", 1));
  assert.deepEqual(next, tabs(["a", "c", "b"], 1));
});

test("applyDrop：组内 Tab 原位重排返回原树；跨位移动生效且激活跟随被移动 Tab", () => {
  const tree = split("row", [tabs(["a", "b", "c"], 0), "z"], [50, 50]);
  // 插入间隙与原位相邻（index 1 = b 的右侧）→ 原位，返回原树
  const same = applyDrop(tree, { ids: ["b"], originPath: [0, 1], kind: "tab", label: "b" }, intentReorder("a", 1));
  assert.equal(JSON.stringify(same), JSON.stringify(tree));
  // 移到最左（index 0）：[b, a, c]；原激活 a 跟随移动到 index 1
  const moved = applyDrop(tree, { ids: ["b"], originPath: [0, 1], kind: "tab", label: "b" }, intentReorder("a", 0));
  assert.deepEqual(getNodeAtPath(moved, [0]), tabs(["b", "a", "c"], 1));
});

test("applyDrop：单 Tab 拖出组并入另一窗口标题栏（原组解体）", () => {
  const tree = split("row", [tabs(["a", "b"]), "c"], [50, 50]);
  const next = applyDrop(tree, { ids: ["b"], originPath: [0, 1], kind: "tab", label: "b" }, intentMergeLeaf("c"));
  assert.equal(getNodeAtPath(next, [0]), "a");
  assert.deepEqual(getNodeAtPath(next, [1]), tabs(["c", "b"], 1));
  assert.equal(ids(next), "a,b,c");
});

test("applyDrop：四向分割预览即落点（同向减半：x 占 b 原区一半）", () => {
  const tree = split("row", ["a", "b"], [60, 40]);
  const next = applyDrop(tree, win("x"), intentSplit("b", "left"));
  assert.deepEqual((next as { children: MosaicNode<string>[] }).children, ["a", "x", "b"]);
  assert.deepEqual((next as { splitPercentages: number[] }).splitPercentages, [60, 20, 20]);
  assert.equal(ids(next), "a,b,x");
});

test("applyDrop：顶层边缘停靠（同向追加均分 / 异向包裹）", () => {
  const col = split("column", ["a", "b"], [50, 50]);
  const next = applyDrop(col, win("x"), intentRoot("top"));
  const w = next as { children: MosaicNode<string>[]; splitPercentages: number[]; direction: string };
  assert.equal(w.direction, "column");
  assert.equal(w.children[0], "x");
  assert.ok(Math.abs(w.splitPercentages.reduce((p, c) => p + c, 0) - 100) < 0.01);
  assert.equal(w.children.length, 3);

  const row = split("row", ["a"], []);
  const next2 = applyDrop(row, win("x"), intentRoot("left"));
  assert.deepEqual((next2 as { children: MosaicNode<string>[] }).children, ["x", "a"]);
});

test("applyDrop：外部新面板（不在树中）也可经意图插入", () => {
  const tree = split("row", ["a", "b"], [50, 50]);
  const next = applyDrop(tree, win("new-panel"), intentSplit("b", "left"));
  assert.deepEqual((next as { children: MosaicNode<string>[] }).children, ["a", "new-panel", "b"]);
  const next2 = applyDrop(tree, win("new-panel"), intentMergeLeaf("a"));
  assert.deepEqual(getNodeAtPath(next2, [0]), tabs(["a", "new-panel"], 1));
  const next3 = applyDrop(tree, win("new-panel"), intentRoot("right"));
  assert.deepEqual((next3 as { children: MosaicNode<string>[] }).children, ["a", "b", "new-panel"]);
});

test("applyDrop：自放守卫——目标就是被拖窗口本身时原样返回", () => {
  const tree = split("row", ["a", "b"], [50, 50]);
  const next = applyDrop(tree, win("a", [0]), intentSplit("a", "right"));
  assert.equal(JSON.stringify(next), JSON.stringify(tree));
  const next2 = applyDrop(tree, win("a", [0]), intentMergeLeaf("a"));
  assert.equal(JSON.stringify(next2), JSON.stringify(tree));
});

test("applyDrop：整组拖动（tabs-group kind）并入另一组（合并后上浮为根）", () => {
  const tree = split("row", [tabs(["a", "b"]), tabs(["c", "d"])], [50, 50]);
  const next = applyDrop(tree, { ids: ["c", "d"], originPath: [1], kind: "tabs-group", label: "2 tabs" }, intentMergeGroup("a", 0));
  assert.deepEqual(next, tabs(["c", "d", "a", "b"], 0));
  assert.equal(ids(next), "a,b,c,d");
});

test("applyDrop：拖动后叶子守恒且无 0 权重", () => {
  const tree = split("row", ["a", "b"], [50, 50]);
  const next = applyDrop(tree, win("b", [1]), intentSplit("a", "right"));
  assert.equal(ids(next), "a,b");
  assertNoZeroWeights(next);
});

test("normalizeTree：压平同向嵌套 + 回收单节点", () => {
  const tree = split("row", [split("row", ["a", "b"], [50, 50]), split("row", ["c"], [])], []);
  const n = normalizeTree(tree) as { children: MosaicNode<string>[] };
  assert.deepEqual(n.children, ["a", "b", "c"]);
  assert.deepEqual(normalizeTree(tabs(["x"], 0)), "x");
  assert.deepEqual(normalizeTree(split("row", ["only"], [])), "only");
});

test("resizeSplit：边界位置语义——第 index 条边界按累计位置移动，边界之外的兄弟不动", () => {
  const tree = split("row", ["a", "b"], [60, 40]);
  const r1 = resizeSplit(tree, [], 0, 30) as { splitPercentages: number[] };
  assert.deepEqual(r1.splitPercentages.map((p) => Math.round(p)), [30, 70]);
  const three = split("row", ["a", "b", "c"], [40, 30, 30]);
  // 第 1 条边界（a|b）10% → a 10、b 60，c 不动
  const r2 = resizeSplit(three, [], 0, 10) as { splitPercentages: number[] };
  assert.deepEqual(r2.splitPercentages, [10, 60, 30]);
  // 第 2 条边界（b|c）原在 70%：右移到 80% → b 40、c 20，a 不动
  const r3 = resizeSplit(three, [], 1, 80) as { splitPercentages: number[] };
  assert.deepEqual(r3.splitPercentages, [40, 40, 20]);
  // 边界没动（位移 0 的 move）→ 原样返回同一棵树（不触发保存 / 重渲染）。
  // 回归：旧实现此时会跳成 [33.33, 62.67, 4]
  const same = resizeSplit(three, [], 1, 70) as { splitPercentages: number[] };
  assert.equal(same, three);
  assert.deepEqual(same.splitPercentages, [40, 30, 30]);
  // 越界夹紧：只压到下限，不把邻居挤没
  const far = resizeSplit(three, [], 1, 99) as { splitPercentages: number[] };
  assert.deepEqual(far.splitPercentages, [40, 56, 4]);
  const back = resizeSplit(three, [], 1, 0) as { splitPercentages: number[] };
  assert.deepEqual(back.splitPercentages, [40, 4, 56]);
  assert.equal(ids(far), "a,b,c");
  // 四个子节点：中间的边界只影响相邻两个
  const four = split("row", ["a", "b", "c", "d"], [25, 25, 25, 25]);
  const r4 = resizeSplit(four, [], 1, 60) as { splitPercentages: number[] };
  assert.deepEqual(r4.splitPercentages, [25, 35, 15, 25]);
  // 夹紧区间内任意位置：相邻两个孩子都不低于下限、总和仍为 100
  for (const b of [-100, 0, 20, 50, 73, 90, 500]) {
    const r = resizeSplit(three, [], 1, b) as { splitPercentages: number[] };
    assert.ok(r.splitPercentages.every((w) => w >= 4 - 1e-9), `b=${b} → ${r.splitPercentages}`);
    assert.ok(Math.abs(r.splitPercentages.reduce((x, y) => x + y, 0) - 100) < 1e-6);
  }
  // 边界两侧连两个下限都放不下（本就很小的邻居）→ 这条边界不动，绝不把邻居压成 0%
  const tiny = split("row", ["a", "b", "c"], [3, 1, 96]);
  assert.equal(resizeSplit(tiny, [], 0, 60), tiny);
  assert.equal(resizeSplit(tiny, [], 0, -500), tiny);
  // 没写权重的 split 按均分起步，拖动后写入显式权重
  const implicit = split("row", ["a", "b", "c"], []);
  const r5 = resizeSplit(implicit, [], 1, 60) as { splitPercentages: number[] };
  assert.deepEqual(r5.splitPercentages, [33.333, 26.667, 40]);
  // 非法路径 / 非法下标：原样返回
  assert.equal(resizeSplit(three, [0], 0, 50), three);
  assert.equal(resizeSplit(three, [], 2, 50), three);
});

test("setTabActive：切换、越界夹紧与原样返回", () => {
  const tree = split("row", [tabs(["a", "b"], 0)], []);
  const t = setTabActive(tree, [0], 1) as { children: { activeTabIndex: number }[] };
  assert.equal(t.children[0].activeTabIndex, 1);
  const clamped = setTabActive(tree, [0], 9) as { children: { activeTabIndex: number }[] };
  assert.equal(clamped.children[0].activeTabIndex, 1);
  assert.equal(JSON.stringify(setTabActive(tree, [0], 0)), JSON.stringify(tree));
});

test("convertLegacyToNary：v6 二叉树迁移", () => {
  const legacy = { direction: "row", first: "a", second: { direction: "column", first: "b", second: "c" } };
  const n = convertLegacyToNary(legacy);
  assert.deepEqual(n, split("row", ["a", split("column", ["b", "c"], [50, 50])], [50, 50]));
});

test("findLeafPath 与守恒：目标不可寻回时放弃（防消失）", () => {
  const tree = split("row", ["a", "b"], [50, 50]);
  assert.deepEqual(findLeafPath(tree, "b"), [1]);
  assert.equal(findLeafPath(tree, "zz"), null);
  const weird = applyDrop(tree, win("a", [0]), intentMergeGroup("b", 0));
  assert.equal(ids(weird), "a,b");
});

test("applyDrop 同父平行落位：被拖孩子占目标原矩形的一半，兄弟尺寸不变，源的空间由朝目标一侧的紧邻继承", () => {
  // [A 25, S 10, B 30, T 25, C 10]：T 的原矩形 = [65, 90]，预览 = 左半 [65, 77.5]
  const tree = split("row", ["A", "S", "B", "T", "C"], [25, 10, 30, 25, 10]);
  const src = win("S", [1]);
  const left = applyDrop(tree, src, intentSplit("T", "left")) as { children: string[]; splitPercentages: number[] };
  assert.deepEqual(left.children, ["A", "B", "S", "T", "C"]);
  // S 与 T 平分 T 的 25（S 正好落在预览矩形里）；B（源右侧紧邻）继承源的 10；A、C 尺寸不变
  assert.deepEqual(left.splitPercentages, [25, 40, 12.5, 12.5, 10]);
  const right = applyDrop(tree, src, intentSplit("T", "right")) as { children: string[]; splitPercentages: number[] };
  assert.deepEqual(right.children, ["A", "B", "T", "S", "C"]);
  assert.deepEqual(right.splitPercentages, [25, 40, 12.5, 12.5, 10]);

  // 向左落位：[T 25, A 20, S 30, B 15, C 10]，S 落到 T 右侧 = 预览 [12.5, 25]；A 继承源的 30
  const tree2 = split("row", ["T", "A", "S", "B", "C"], [25, 20, 30, 15, 10]);
  const moved = applyDrop(tree2, win("S", [2]), intentSplit("T", "right")) as { children: string[]; splitPercentages: number[] };
  assert.deepEqual(moved.children, ["T", "S", "A", "B", "C"]);
  assert.deepEqual(moved.splitPercentages, [12.5, 12.5, 50, 15, 10]);

  // 紧邻恰好是目标：目标继承源的空间，被拖孩子仍落在目标原矩形的外半侧
  // [S 30, T 70]：T 原矩形 [30, 100]，右半 = [65, 100]
  const two = split("row", ["S", "T"], [30, 70]);
  const absorbed = applyDrop(two, win("S", [0]), intentSplit("T", "right")) as { children: string[]; splitPercentages: number[] };
  assert.deepEqual(absorbed.children, ["T", "S"]);
  assert.deepEqual(absorbed.splitPercentages, [65, 35]);
});

test("applyDrop 同父相邻边落位 = 无操作（源已是目标在该侧的紧邻）", () => {
  const tree = split("row", ["S", "T"], [30, 70]);
  assert.equal(applyDrop(tree, win("S", [0]), intentSplit("T", "left")), tree);
  assert.equal(applyDrop(tree, win("T", [1]), intentSplit("S", "right")), tree);
  const col = split("column", ["S", "T"], [30, 70]);
  assert.equal(applyDrop(col, win("S", [0]), intentSplit("T", "top")), col);
  assert.equal(applyDrop(col, win("T", [1]), intentSplit("S", "bottom")), col);
});

test("applyDrop 同父垂直落位：目标与源包成子 split 且保持目标原权重，源的空间给源一侧的兄弟", () => {
  // [X 10, S 30, T 40, Y 20]：T 原矩形 [40, 80]；S 落到 T 下方 → 子 split 仍占 [40, 80]，X 继承源的 30
  const tree = split("row", ["X", "S", "T", "Y"], [10, 30, 40, 20]);
  const next = applyDrop(tree, win("S", [1]), intentSplit("T", "bottom")) as { children: MosaicNode<string>[]; splitPercentages: number[] };
  assert.deepEqual(next.splitPercentages, [40, 40, 20]);
  assert.deepEqual(next.children[1], split("column", ["T", "S"], [50, 50]));
  // 源与目标是仅有的两个兄弟：子 split 吞并源的空间（上浮为根）
  const two = split("row", ["S", "T"], [30, 70]);
  assert.deepEqual(applyDrop(two, win("S", [0]), intentSplit("T", "top")), split("column", ["S", "T"], [50, 50]));
  // 目标是 Tab 组同样适用：[S 30, tabs 50, Y 20]，S 一侧没有别的兄弟 → 子 split 吞并
  const withTabs = split("row", ["S", tabs(["P", "Q"]), "Y"], [30, 50, 20]);
  const merged = applyDrop(withTabs, win("S", [0]), intentSplit("Q", "bottom")) as { children: MosaicNode<string>[]; splitPercentages: number[] };
  assert.deepEqual(merged.children[0], split("column", [tabs(["P", "Q"]), "S"], [50, 50]));
  assert.deepEqual(merged.splitPercentages, [80, 20]);
  assert.equal(ids(merged), "P,Q,S,Y");
});

test("applyDrop 组内 Tab 拖回自己组的内容区 = 无操作", () => {
  const tree = split("row", [tabs(["a", "b", "c"], 1), "z"], [50, 50]);
  const tab = { ids: ["b"], originPath: [0, 1], kind: "tab" as const, label: "b" };
  assert.equal(applyDrop(tree, tab, intentMergeGroup("a")), tree);
  assert.equal(applyDrop(tree, tab, intentMergeGroup("c")), tree);
});

test("normalizeTree 压平同向嵌套时几何保持（权重按份额折算，不退化成均分）", () => {
  // row[X 50, row[A, B](50/50)] → row[X 50, A 25, B 25]
  const n = normalizeTree(split("row", ["X", split("row", ["A", "B"], [50, 50])], [50, 50])) as { children: string[]; splitPercentages: number[] };
  assert.deepEqual(n.children, ["X", "A", "B"]);
  assert.deepEqual(n.splitPercentages, [50, 25, 25]);
  // 无权重的嵌套同样按份额折算
  const n2 = normalizeTree(split("row", [split("row", ["a", "b"]), split("row", ["c"], [])], [])) as { splitPercentages: number[] };
  assert.deepEqual(n2.splitPercentages, [25, 25, 50]);
});

test("removeAtPath 删 Tab 后激活页签跟随（删活动页签之前的 → 左移；删活动的 → 同位下一个）", () => {
  const tree = tabs(["a", "b", "c"], 1); // 活动的是 b
  assert.deepEqual(removeAtPath(tree, [0]), tabs(["b", "c"], 0)); // 删 a → 仍是 b
  assert.deepEqual(removeAtPath(tree, [1]), tabs(["a", "c"], 1)); // 删 b → c 顶上
  assert.deepEqual(removeAtPath(tabs(["a", "b", "c"], 2), [0]), tabs(["b", "c"], 1)); // 活动的是 c → 仍是 c
});

test("firstLeafId：深度优先取第一个叶子；tab 组取第一个 tab；空树 null", () => {
  assert.equal(firstLeafId("a"), "a");
  assert.equal(firstLeafId(split("row", [split("column", ["x", "y"]), "z"])), "x");
  assert.equal(firstLeafId(split("row", [tabs(["t1", "t2"]), "z"])), "t1");
  assert.equal(firstLeafId(null), null);
});

/** 权重归一时保留三位小数 */
const near = (a: number, b: number) => Math.abs(a - b) < 0.01;

test("insertBesideShare：按给定比例分目标原来的份额，同父的其它列不动，叶子集合守恒", () => {
  const tree = split("row", ["a", "b", "c"], [40, 35, 25]);
  const out = insertBesideShare(tree, "a", "n", "right", 0.35) as { children: string[]; splitPercentages: number[] };
  assert.deepEqual(out.children, ["a", "n", "b", "c"]);
  assert.ok(near(out.splitPercentages[0] + out.splitPercentages[1], 40), `a+n = ${out.splitPercentages[0] + out.splitPercentages[1]}`);
  assert.ok(near(out.splitPercentages[1] / 40, 0.35), `n 占 a 原来的 ${out.splitPercentages[1] / 40}`);
  assert.ok(near(out.splitPercentages[2], 35) && near(out.splitPercentages[3], 25));
  assert.equal(ids(out), "a,b,c,n");
  assert.equal(insertBesideShare(tree, "nope", "n", "right", 0.35), tree);
  // 异向：包成子 split，比例落在子 split 上
  const col = split("column", ["a", "b"], [60, 40]);
  const out2 = insertBesideShare(col, "a", "n", "right", 0.35) as { children: MosaicNode<string>[] };
  assert.deepEqual(out2.children[0], split("row", ["a", "n"], [65, 35]));
  assertNoZeroWeights(out2 as MosaicNode<string>);
});

test("insertBesideShare：目标是 tab 组里的页签时贴到组旁边（旧逻辑在这里会把新面板弄丢）", () => {
  const tree = split("row", [tabs(["P", "Q"]), "Y"], [50, 50]);
  const out = insertBesideShare(tree, "Q", "N", "right", 0.35) as { children: MosaicNode<string>[]; splitPercentages: number[] };
  assert.deepEqual(out.children, [tabs(["P", "Q"]), "N", "Y"]);
  assert.deepEqual(out.splitPercentages, [32.5, 17.5, 50]);
  assert.equal(ids(out), "N,P,Q,Y");
});

test("placeNewPanel：量不到尺寸 / 第一个叶子够宽 → 贴第一个叶子右边 65/35（原行为）", () => {
  const tree = split("row", ["cam0", "cam1", "cam2"]);
  const out = placeNewPanel(tree, "plot", null) as { children: string[]; splitPercentages: number[] };
  assert.deepEqual(out.children, ["cam0", "plot", "cam1", "cam2"]);
  assert.ok(near(out.splitPercentages[1] / (out.splitPercentages[0] + out.splitPercentages[1]), 0.35), `cam0/plot = ${out.splitPercentages[0]}/${out.splitPercentages[1]}`);
  assert.ok(near(out.splitPercentages.reduce((a, b) => a + b, 0), 100), "归一到 100");
  const wide = new Map([["cam0", { w: 900, h: 300 }], ["cam1", { w: 600, h: 300 }]]);
  assert.deepEqual(placeNewPanel(tree, "plot", wide), out);
  // 根是单个叶子：直接包一层；空树就是它自己
  assert.deepEqual(placeNewPanel("solo", "plot", null), split("row", ["solo", "plot"], [65, 35]));
  assert.equal(placeNewPanel(null, "plot", null), "plot");
  // 第一个叶子是 tab 组里的页签：贴组旁边（不再丢面板）
  const grouped = split("row", [tabs(["P", "Q"]), "Y"], [50, 50]);
  const beside = placeNewPanel(grouped, "N", null) as { children: MosaicNode<string>[] };
  assert.deepEqual(beside.children, [tabs(["P", "Q"]), "N", "Y"]);
  assert.equal(ids(beside), "N,P,Q,Y");
});

test("placeNewPanel：第一个叶子已经很窄 → 贴当前最宽的窗格，新面板争取 300px（最多对半）", () => {
  const tree = split("column", [
    split("row", ["cam0", "cam1", "cam2", "cam3"]),
    split("row", ["scene3d", split("column", ["plot", "log"]), "raw"], [45, 35, 20]),
  ]);
  const size = (w: number, h: number) => ({ w, h });
  const sizes = new Map<string, { w: number; h: number }>([
    ["cam0", size(219, 152)], ["cam1", size(219, 152)], ["cam2", size(219, 152)], ["cam3", size(219, 152)],
    ["scene3d", size(401, 560)], ["plot", size(492, 276)], ["log", size(219, 276)], ["raw", size(180, 501)],
  ]);
  const out = placeNewPanel(tree, "plot2", sizes) as { children: [MosaicNode<string>, MosaicNode<string>] };
  assert.equal(ids(out), "cam0,cam1,cam2,cam3,log,plot,plot2,raw,scene3d");
  assert.deepEqual(out.children[0], tree.children[0]); // 相机那一行没动
  assert.deepEqual(out.children[1], split("row", ["scene3d", split("column", [split("row", ["plot", "plot2"], [50, 50]), "log"]), "raw"], [45, 35, 20]));
  // 连开：原 Plot 被分掉一半后最宽的成了 3D，下一个贴 3D；相机行始终没动
  const twice = placeNewPanel(out as MosaicNode<string>, "plot3", new Map([...sizes, ["plot", size(246, 276)], ["plot2", size(246, 276)]])) as MosaicNode<string>;
  assert.equal(ids(twice), "cam0,cam1,cam2,cam3,log,plot,plot2,plot3,raw,scene3d");
  const row2 = getNodeAtPath(twice, [1]) as { children: MosaicNode<string>[]; splitPercentages: number[] };
  assert.equal(row2.children[0], "scene3d");
  assert.equal(row2.children[1], "plot3");
  assert.ok(near(row2.splitPercentages[0], row2.splitPercentages[1]) && near(row2.splitPercentages[0], 22.5), `scene3d/plot3 = ${row2.splitPercentages.slice(0, 2)}`);
  assert.ok(near(row2.splitPercentages[2], 35) && near(row2.splitPercentages[3], 20));
  assert.deepEqual(getNodeAtPath(twice, [0]), tree.children[0]);
  // 整个工作区都窄（没有比相机更宽的窗格）：对半分第一个叶子，而不是 65/35
  const crowded = new Map([...sizes, ["scene3d", size(219, 560)], ["plot", size(219, 276)], ["raw", size(180, 501)]]);
  const half = placeNewPanel(tree, "plot2", crowded) as { children: [MosaicNode<string>, MosaicNode<string>] };
  assert.deepEqual(half.children[1], tree.children[1]);
  assert.deepEqual(getNodeAtPath(half, [0]), split("row", ["cam0", "plot2", "cam1", "cam2", "cam3"], [12.5, 12.5, 25, 25, 25]));
  // 很宽的窗格：只拿 35%
  const wide = placeNewPanel(tree, "plot2", new Map([...sizes, ["plot", size(1200, 276)]])) as MosaicNode<string>;
  assert.deepEqual(getNodeAtPath(wide, [1, 1, 0]), split("row", ["plot", "plot2"], [65, 35]));
});

test("reserved workspace IDs cannot join utility tab groups, legacy groups are split",()=>{
  const old=tabs(["layouts","workspace","topics"],2);
  const tree=separateWorkspaceTabs(old);
  assert.deepEqual(tree,split("row",[tabs(["layouts","topics"],1),"workspace"],[24,76]));
  assert.equal(applyDrop(tree,win("workspace",[1]),intentMergeGroup("layouts")),tree);
  assert.equal(applyDrop(tree,win("topics",[0,1],"tab"),intentMergeLeaf("workspace")),tree);
});
test("dragging a tab inside its own group cannot trigger a split or merge over content",()=>{
  const rect={x:0,y:0,width:400,height:240};
  const snap={hostRect:rect,tileMargin:{top:0,bottom:0,left:0,right:0},leaves:[],tabGroups:[
    {path:[],rect,barRect:{...rect,height:34},tabs:["layouts","topics"].map((id,i)=>({id,rect:{...rect,x:i*90,width:90,height:34}}))}
  ]};
  const opts={draggedIds:new Set(["layouts"]),originTabsPath:[],draggedTabIndex:0};
  for(const x of [10,200,390])assert.equal(resolveDropTarget(snap,{x,y:100},opts),null);
  assert.equal(resolveDropTarget(snap,{x:170,y:15},opts)?.kind,"tab-merge");
});
test("duplicated workspaces have independent settings, last workspace survives close",()=>{
  const one={version:2,outerTree:"workspace",outerWindows:{},inner:{version:1,tree:"p",windows:{p:{id:"p",type:"plot",bindId:null,settings:{a:1}}}}};
  const pair=newWorkspace(one,"workspace",true);
  assert.equal(pair.activeWorkspace,"workspace-2");
  assert.notEqual(pair.inner.windows["workspace-2-p"].settings,one.inner.windows.p.settings);
  const last=closeWorkspace(pair,"workspace");
  assert.equal(last.outerTree,"workspace");
  assert.deepEqual(Object.keys(last.inner.windows),["workspace-2-p"]);
  assert.equal(closeWorkspace(last,"workspace"),last);
  assert.equal(singleWorkspace(pair).inner.tree,"workspace-2-p");
});

test("a narrow viewport keeps dock controls usable without changing saved proportions",()=>{
  const row=split("row",[tabs(["layouts","panels","topics"]),"workspace"],[18,82]);
  const fitted=fitSidebarWidth(row,356);
  assert.ok(fitted.splitPercentages[0]*356/100>=189);
  assert.equal(fitSidebarWidth(row,1250),row);
  assert.deepEqual(row.splitPercentages,[18,82]);
  const demo=startDock("source",600);
  const [panels,work]=fitSidebarWidth(demo,566).children[0].splitPercentages;
  assert.ok(panels*566/100>=88 && work*566/100>=420);
  assert.deepEqual(demo.children[0].splitPercentages,[20,80]);
});

test("the panel library leads the shared group, except that blank projects also show layouts",()=>{
  for(const width of [390,920,1440]){
    const tree=startDock("source",width);
    assert.deepEqual(tree.children[0].children,[tabs(["panels","topics","layouts"]),"workspace"]);
    assert.equal(tree.children[1],"timeline");
    const blank=startDock("blank",width);
    assert.equal(blank.children[0].direction,width>=1080?"row":"column");
    assert.deepEqual(blank.children[0].children,[tabs(["panels","topics"]),"layouts"]);
    assert.equal(blank.children[1],"workspace");
    const compare=split("row",["workspace","compare"],[34,66]);
    assert.equal(startDock("source",width,compare).children[0].children[1],compare);
  }
});

test("only the legacy unmodified left tab group is reordered during autosave restore",()=>{
  const layout=(sidebar:MosaicNode<string>)=>split("column",[split("row",[sidebar,"workspace"],[21,79]),"timeline"],[82,18]);
  const old=["layouts","panels","topics"];
  assert.deepEqual(upgradeStartDock(layout(tabs(old))),layout(tabs(["panels","topics","layouts"])));
  const order=["panels","topics","layouts"];
  assert.deepEqual(upgradeStartDock(layout(tabs(order,2)),true),layout(tabs(order)));
  for(const custom of [tabs(old,2),tabs(["topics","layouts","panels"]),tabs(["layouts","topics"]),"settings"]){
    const saved=layout(custom);
    assert.equal(upgradeStartDock(saved),saved);
  }
});
