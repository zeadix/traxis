/**
 * i18n 门禁（U9 审计 + W4 硬编码清零）。用法：node scripts/check-i18n.mjs
 *
 *  1. 源码里 t("key") 引用的每个键，中文与英文两份词表里都得有；
 *  2. 主词表与模块词表中英键、占位参数成对，调用处参数对得上；
 *  3. 检查源码中的中文字面量及 JSX 中直接展示的硬编码英文。
 *     `node scripts/check-i18n.mjs <路径片段>`：第 3 条只看路径里含这个片段的文件。
 *
 * 第 3 条不管：注释；import / export 的模块路径；console.* 的参数与 throw new Error(...) 的消息
 * （给开发者看的）；标了 `// i18n-ignore` 的那一行（上一行标了也算，留给跨行的字符串）。
 * 例外要有理由：i18n-ignore 后面接着写。
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const src = fileURLToPath(new URL("../src", import.meta.url));
const files = [];
const catalogs = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(tsx?|mts)$/.test(name) && !name.endsWith(".d.ts")) files.push(p);
    else if (/(words|labels)\.json$/i.test(name)) catalogs.push(p);
  }
})(src);

// ---- 1. 引用的键两表齐全 ----
const used = new Map(); // key → [files]
for (const f of files) {
  const text = readFileSync(f, "utf8");
  for (const m of text.matchAll(/\bt\("([\w.]+)"/g)) {
    const rel = relative(src, f);
    if (!used.has(m[1])) used.set(m[1], new Set());
    used.get(m[1]).add(rel);
  }
}

const i18nSrc = readFileSync(join(src, "i18n.ts"), "utf8");
// 中文表只切到英文表开头——切到文件末尾会把英文表的键也算成「中文里有」
const parseTable = (marker, endMarker) => {
  const i = i18nSrc.indexOf(marker);
  const j = endMarker ? i18nSrc.indexOf(endMarker, i) : i18nSrc.length;
  const table = new Map();
  for (const m of i18nSrc.slice(i, j).matchAll(/^\s*"([\w.]+)":\s*"((?:[^"\\]|\\.)*)",?$/gm)) {
    if (!table.has(m[1])) table.set(m[1], m[2]);
  }
  return table;
};
const zh = parseTable("zh: {", "en: {");
const en = parseTable("en: {");

let bad = 0;
for (const [key, filesUsed] of used) {
  const where = [...filesUsed].slice(0, 2).join(",");
  if (!zh.has(key)) { console.log(`  缺中文  ${key}  （${where}）`); bad++; }
  else if (!en.has(key)) { console.log(`  缺英文  ${key}  （${where}）`); bad++; }
}

// ---- 带参数的文案：两张表里的 {名字} 要一致，调用处给的参数要盖得住 ----
const placeholders = (text) => new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]));
const sourceLabels = new Set();
function checkPair(key, chinese, english) {
  if ([chinese,english].some(value => typeof value !== "string" || !value.trim())) {
    console.log(`  缺少中英文文案  ${key}`); bad++; return;
  }
  if (/\p{Script=Han}/u.test(english)) { console.log(`  英文残留汉字  ${key}  ${english}`); bad++; }
  sourceLabels.add(english);
  const a = [...placeholders(chinese)].sort().join(",");
  const b = [...placeholders(english)].sort().join(",");
  if (a !== b) { console.log(`  占位不一致  ${key}  中文 {${a}} / 英文 {${b}}`); bad++; }
}
for (const key of new Set([...zh.keys(), ...en.keys()])) checkPair(key,zh.get(key),en.has(key) ? JSON.parse(`"${en.get(key)}"`) : undefined);

// Module catalogs use either {zh:{…},en:{…}} or {key:[zh,en]}.
let pairs = 0;
for (const f of catalogs) {
  const data = JSON.parse(readFileSync(f, "utf8"));
  const split = Object.hasOwn(data,"zh") || Object.hasOwn(data,"en");
  const keys = split ? new Set([...Object.keys(data.zh ?? {}), ...Object.keys(data.en ?? {})]) : Object.keys(data);
  for (const key of keys) {
    const pair = split ? [data.zh?.[key],data.en?.[key]] : data[key];
    const where = relative(src,f)+":"+key;
    if (!Array.isArray(pair) || pair.length!==2) { console.log(`  双语词条格式错误  ${where}`); bad++; continue; }
    checkPair(where,pair[0],pair[1]);
    pairs++;
  }
}
for (const locale of ["de","fr","ja"]) {
  const pack = JSON.parse(readFileSync(join(src,"locales",locale+".json"),"utf8"));
  const params = s => (s.match(/\{\w+\}/g) ?? []).sort().join(",");
  for (const label of sourceLabels) {
    const translated = pack[label];
    if (typeof translated !== "string" || !translated.trim() ||
        params(label) !== params(translated) || /[▁�]/.test(translated)) {
      console.log("Invalid translation",locale,label); bad++;
    }
  }
  for (const label of Object.keys(pack)) {
    if (!sourceLabels.has(label)) { console.log("Obsolete translation",locale,label); bad++; }
  }
}
for (const f of files) {
  if (/[\\/]i18n\.ts$/.test(f)) continue;
  const text = readFileSync(f, "utf8");
  const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, f.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "t" && node.arguments.length > 0 && ts.isStringLiteral(node.arguments[0])) {
      const key = node.arguments[0].text;
      const want = placeholders(zh.get(key) ?? "");
      const given = new Set();
      const second = node.arguments[1];
      if (second && ts.isObjectLiteralExpression(second)) {
        for (const prop of second.properties) {
          if (ts.isShorthandPropertyAssignment(prop)) given.add(prop.name.text);
          else if (ts.isPropertyAssignment(prop) && prop.name) given.add(prop.name.getText(sf).replace(/^["']|["']$/g, ""));
        }
      }
      const missing = [...want].filter((name) => !given.has(name));
      const extra = [...given].filter((name) => !want.has(name));
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      if (missing.length) { console.log(`  缺参数    ${relative(src, f)}:${line}  t("${key}") 少了 {${missing.join(", ")}}`); bad++; }
      else if (extra.length) { console.log(`  多余参数  ${relative(src, f)}:${line}  t("${key}") 用不上 {${extra.join(", ")}}`); bad++; }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

// ---- 2. 中文字面量 ----
// 汉字与全角标点（括号、逗号、冒号、分号、顿号、问叹号、引号书名号、方头括号）；省略号「…」与破折号「—」各语言通用，不算
const CJK = /[\u3400-\u9fff\uf900-\ufaff\uff08\uff09\uff0c\uff1a\uff1b\u3001\uff1f\uff01\u300c\u300d\u300a\u300b\u3010\u3011]/;
const skipFiles = /[\\/]i18n\.ts$|\.test\.mts$/;
const literals = [];
// Identifiers, formats, units, shortcut names and protocol examples are stable
// in both languages. Look for human-readable English in literal UI strings.
const neutral = new Set(["English","traxis","assets","rosbridge","Foxglove Bridge","Ctrl K","Ctrl O","Alt O","Esc",
  "rear_right=RR"]);
function hardcodedLabel(node) {
  if (!ts.isJsxText(node) && !ts.isStringLiteralLike(node)) return false;
  const p = node.parent;
  if (!ts.isJsxText(node) && !(ts.isJsxAttribute(p) && /^(title|aria-label|aria-description|alt|placeholder)$/.test(p.name.text))
    && !(ts.isJsxExpression(p) && !ts.isJsxAttribute(p.parent))) return false;
  const s = node.text.trim();
  if (neutral.has(s) || /^(rpm|rad)[\s·]*$/.test(s) || /^(https?:\/\/|wss?:\/\/|\/topic$|sensor_msgs\/)/.test(s)) return false;
  return /\b[A-Za-z][a-z]{2,}\b/.test(s);
}
for (const f of files) {
  const rel = relative(src, f);
  if (skipFiles.test(f)) continue;
  const text = readFileSync(f, "utf8");
  const lines = text.split("\n");
  // `// i18n-ignore` 或 JSX 里的 `{/* i18n-ignore */}`，标在 同一行 / 上一行
  const mark = /\/[*/] i18n-ignore/;
  const ignored = (line) => mark.test(lines[line - 1] ?? "") || mark.test(lines[line - 2] ?? "");
  const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, f.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  /** 给开发者看的：console 的参数、throw 的错误消息 */
  const devOnly = (node) => {
    for (let p = node.parent; p; p = p.parent) {
      const call = ts.isCallExpression(p) || ts.isNewExpression(p);
      if (call && ts.isPropertyAccessExpression(p.expression) && p.expression.expression.getText(sf) === "console") return true;
      if (ts.isNewExpression(p) && ts.isThrowStatement(p.parent)) return true;
      if (ts.isStatement(p)) return false;
    }
    return false;
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    let hit = false;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) hit = CJK.test(node.text);
    else if (ts.isTemplateExpression(node)) hit = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].some((t) => CJK.test(t));
    else if (ts.isJsxText(node)) hit = CJK.test(node.text);
    if ((hit || hardcodedLabel(node)) && !devOnly(node)) {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      if (!ignored(line)) literals.push(`${rel}:${line}  ${text.slice(node.getStart(sf), node.getEnd()).replace(/\s+/g, " ").slice(0, 70)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}
// 带参数时只看路径里含这个词的文件（改到一半先确认自己那几个文件清干净了）
const only = process.argv[2];
const shown = only ? literals.filter((l) => l.includes(only)) : literals;
for (const l of shown) console.log(`  界面字面量  ${l}`);
if (shown.length) bad += shown.length;

if (bad) {
  console.log(`FAIL i18n：检查词表、占位参数和界面字面量（合计 ${bad}${only ? `，只看路径含「${only}」的文件` : ""}）`);
  process.exit(1);
}
console.log(`OK i18n：主词表 ${zh.size} 条，${catalogs.length} 份模块词表共 ${pairs} 条。五种语言的词条、占位参数和界面字面量检查通过。`);
