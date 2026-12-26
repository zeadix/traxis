#!/usr/bin/env node
/**
 * 文档站的生成物（提交进仓库；CI 用 --check 核对没过期）。
 *
 *   reference/cli/*.md（英 / 中）      命令行参考：出自 `xvdata __commands`（命令表），英文文案在 data/cli-en.json
 *   reference/extensions.md（英 / 中） 扩展 API 表：出自 apps/web/src/extensions/protocol.ts 的接口注释，英文文案在 data/extensions-en.json
 *   reference/format.md、versioning.md 把仓库里的文档搬进站，链接改成站内的
 *   changelog.md                       CHANGELOG.md
 *   .vitepress/generated/cli-nav.json  侧栏里每条命令的入口
 *
 * 手写的正文在 templates/ 里，这里只往模板的 {{占位}} 里填表。源码里的文案是中文：不含中文的直接照抄，
 * 含中文的必须在翻译表里，缺了就报错并列出缺哪几条——免得文档悄悄退回中文。
 *
 *   node scripts/gen.mjs         重新生成（要能跑 `cargo run -p xv-cli`；也可以用环境变量 XV_CLI 指定编好的 xvdata）
 *   node scripts/gen.mjs --check 只核对：有对不上的文件就列出来，退出码 1
 */
import { checkTutorials } from "./learn/pages.mjs";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.resolve(here, "..");
const repo = path.resolve(site, "..");
const check = process.argv.includes("--check");
const data = (name) => JSON.parse(fs.readFileSync(path.join(here, "data", `${name}.json`), "utf8"));
const siteInfo = data("site");
const read = (rel) => fs.readFileSync(path.join(site, rel), "utf8");

const outputs = new Map(); // 站内相对路径 → 内容
const put = (rel, body) => outputs.set(rel, body.replace(/\s+$/, "") + "\n");
const missing = []; // 翻译表里缺的条目
const problems = []; // 其它对不上的地方

/** 站内链接：中文页面在 /zh/ 下 */
const link = (target, zh) => (target.startsWith("/") && zh ? `/zh${target}` : target);
/** 表格单元格：竖线转义（表格语法）+ 裸尖括号转义（`<dir>` 这类占位会被 Vue 当元素解析） */
const cell = (s) =>
  String(s)
    .replaceAll("|", "\\|")
    .replace(/\n+/g, " ")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
const hasCJK = /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/;

/** 翻译表 → 翻译函数。不含中文的（用法行里的占位、纯符号）原样过。 */
function translator(table, where) {
  return (s) => {
    if (!hasCJK.test(s)) return s;
    const hit = table[s];
    if (hit === undefined) {
      missing.push(`${where}：${s}`);
      return s;
    }
    return hit;
  };
}

// ---------------------------------------------------------------- 命令表
function commandTable() {
  const run = process.env.XV_CLI
    ? spawnSync(process.env.XV_CLI, ["__commands"], { encoding: "utf8", maxBuffer: 16 << 20 })
    : spawnSync("cargo", ["run", "-q", "-p", "xv-cli", "--", "__commands"], {
        cwd: repo,
        encoding: "utf8",
        maxBuffer: 16 << 20,
      });
  if (run.status !== 0) throw new Error(`拿不到命令表（xvdata __commands）：\n${run.stderr}`);
  return JSON.parse(run.stdout);
}

function cliPages(table) {
  const en = translator(data("cli-en"), "cli-en.json");
  for (const zh of [false, true]) {
    const t = zh ? (s) => s : en;
    const dir = zh ? "zh/reference/cli" : "reference/cli";
    const nav = [];
    for (const c of table.commands) {
      const page = `/reference/cli/${c.name}`;
      nav.push({ text: `xvdata ${c.name}`, link: zh ? `/zh${page}` : page });
      let body = `# xvdata ${c.name}\n\n${cell(t(c.detail))}\n\n\`\`\`sh\nxvdata ${c.name} ${t(c.args)}\n\`\`\`\n`;
      if (c.subs.length) {
        body += `\n## ${zh ? "子命令" : "Subcommands"}\n\n| ${zh ? "用法" : "Usage"} | ${zh ? "说明" : "Description"} |\n| --- | --- |\n`;
        for (const s of c.subs) body += `| \`xvdata ${c.name} ${s.name}${s.args ? ` ${cell(s.args)}` : ""}\` | ${t(s.summary)} |\n`;
      }
      if (c.flags.length) {
        body += `\n## ${zh ? "选项" : "Options"}\n\n| ${zh ? "选项" : "Option"} | ${zh ? "说明" : "Description"} |\n| --- | --- |\n`;
        for (const f of c.flags) {
          const option = [
            f.short,
            f.value ? ` ${f.long} &lt;${t(f.value).replaceAll("|", " \\| ")}&gt;` : f.long,
          ]
            .filter(Boolean)
            .join(", ");
          body += `| \`${option}\` | ${cell(t(f.help))} |\n`;
        }
      }
      put(`${dir}/${c.name}.md`, body);
    }
    // 索引页：模板里 {{commands}} 换成命令一览
    const rows = table.commands
      .map((c) => `| [\`xvdata ${c.name}\`](${link(`/reference/cli/${c.name}`, zh)}) | \`${cell(t(c.args))}\` | ${t(c.summary)} |`)
      .join("\n");
    put(`${dir}/index.md`, read(`templates/cli-index.${zh ? "zh" : "en"}.md`).replace("{{commands}}", rows).replace("{{version}}", table.version));
  }
  const navEn = table.commands.map((c) => ({ text: `xvdata ${c.name}`, link: `/reference/cli/${c.name}` }));
  const navZh = table.commands.map((c) => ({ text: `xvdata ${c.name}`, link: `/zh/reference/cli/${c.name}` }));
  outputs.set(".vitepress/generated/cli-nav.json", JSON.stringify({ en: navEn, zh: navZh }, null, 2) + "\n");
}

// ---------------------------------------------------------------- 扩展 API
/** 取 `export interface 名 { … }` 的成员：名字、签名、紧挨着的 `/** … *\/` 注释。 */
function interfaceMembers(source, name) {
  const start = source.indexOf(`export interface ${name} {`);
  if (start < 0) throw new Error(`extensions/protocol.ts 里找不到接口 ${name}`);
  const end = source.indexOf("\n}", start);
  const members = [];
  let doc = "";
  for (const raw of source.slice(start, end).split("\n").slice(1)) {
    const m = /^\s*\/\*\*\s?(.*?)\s*\*\/\s*$/.exec(raw);
    if (m) {
      doc = m[1];
      continue;
    }
    const line = raw.trim();
    if (!line || line.startsWith("//") || line.startsWith("/*") || line.startsWith("*")) continue;
    members.push({ sig: line.replace(/;$/, ""), doc });
    doc = "";
  }
  return members;
}

/** 按深度切开（括号、尖括号里的分隔符不算） */
function splitTop(s, sep) {
  const out = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if ("({[<".includes(ch)) depth++;
    if (")}]>".includes(ch) && !(ch === ">" && cur.endsWith("="))) depth--;
    if (ch === sep && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

/** 成员声明 → 文档里的一行签名：`render(el, ctx): void | (() => void)`、`channels: {...}[]` */
function shortSignature(decl) {
  const m = /^(?:readonly )?(\w+)(?:<[^>]+>)?\??\s*/.exec(decl);
  const name = m[1];
  const rest = decl.slice(m[0].length);
  const paren = rest.indexOf("(");
  if (paren === 0) {
    let depth = 0;
    let close = -1;
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "(") depth++;
      if (rest[i] === ")" && --depth === 0) {
        close = i;
        break;
      }
    }
    const params = splitTop(rest.slice(1, close), ",").map((p) => p.replace(/\s*:.*/, "")).join(", ");
    const ret = rest.slice(close + 1).replace(/^\s*:\s*/, "");
    return ret ? `${name}(${params}): ${ret}` : `${name}(${params})`;
  }
  return `${name}: ${rest.replace(/^\s*:\s*/, "")}`;
}

/** 多行的 `/** … *\/` 注释压成一行（成员表只认单行注释） */
const oneLineDocs = (text) =>
  text.replace(/\/\*\*([\s\S]*?)\*\//g, (_all, body) =>
    `/** ${body
      .split("\n")
      .map((l) => l.replace(/^\s*\*\s?/, ""))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim()} */`,
  );

function extensionPages() {
  const source = oneLineDocs(fs.readFileSync(path.join(repo, "apps/web/src/extensions/protocol.ts"), "utf8"));
  const en = translator(data("extensions-en"), "extensions-en.json");
  for (const zh of [false, true]) {
    const t = zh ? (s) => s : en;
    let body = read(`templates/extensions.${zh ? "zh" : "en"}.md`);
    for (const m of body.matchAll(/\{\{api:(\w+)\}\}/g)) {
      const members = interfaceMembers(source, m[1]);
      const rows = members
        .map((x) => `| \`${cell(shortSignature(x.sig))}\` | ${x.doc ? t(x.doc) : ""} |`)
        .join("\n");
      if (members.some((x) => !x.doc)) missing.push(`extensions/protocol.ts：接口 ${m[1]} 里有成员没写注释`);
      body = body.replace(m[0], `| ${zh ? "成员" : "Member"} | ${zh ? "说明" : "Description"} |\n| --- | --- |\n${rows}`);
    }
    put(zh ? "zh/reference/extensions.md" : "reference/extensions.md", body);
  }
}

// ---------------------------------------------------------------- 首页（仓库地址只在 data/site.json 里写一处）
for (const zh of [false, true]) {
  put(zh ? "zh/index.md" : "index.md", read(`templates/index.${zh ? "zh" : "en"}.md`).replaceAll("{{title}}", siteInfo.title).replace("{{repo}}", siteInfo.repo));
  put(zh ? "zh/contributing.md" : "contributing.md", read(`templates/contributing.${zh ? "zh" : "en"}.md`).replaceAll("{{title}}", siteInfo.title).replaceAll("{{repo}}", siteInfo.repo));
}

// ---------------------------------------------------------------- 把仓库里的文档搬进站
/** 仓库文档里的相对链接 → 站内链接（有对应页的）或仓库里的地址（其余） */
function rewriteLinks(markdown, zh, src) {
  return markdown.replace(/\]\(([^)\s]+)\)/g, (all, target) => {
    if (/^(https?:|mailto:|#)/.test(target)) return all;
    const [p, anchor] = target.split("#");
    const clean = path.posix.join(path.posix.dirname(src), p);
    const page = {
      "docs/format-spec.md": "/reference/format",
      "docs/versioning.md": "/reference/versioning",
      "CHANGELOG.md": "/changelog",
      "deploy/README.md": "/guide/deploy",
    }[clean];
    if (page) return `](${link(page, zh)}${anchor ? `#${anchor}` : ""})`;
    const inRepo = clean.replace(/\/$/, "");
    const isFile = (rel) => fs.existsSync(path.join(repo, rel)) && fs.statSync(path.join(repo, rel)).isFile();
    const where = /\.(md|toml|json|rs|ts|sh|mjs)$/i.test(inRepo) || isFile(inRepo) ? "blob" : "tree";
    return `](${siteInfo.repo}/${where}/main/${inRepo}${anchor ? `#${anchor}` : ""})`;
  });
}

function wrapRepoDoc({ src, out, title, zh, note = "" }) {
  let body = fs.readFileSync(path.join(repo, src), "utf8").replace(/^# .*\n/, "");
  put(out, `---\ntitle: ${title}\noutline: [2, 3]\n---\n\n${note ? `${note}\n\n` : ""}${rewriteLinks(body, zh, src).trim()}`);
}

// ---------------------------------------------------------------- 格式规范：英文版与中文源的章节要对得上
/** 带编号的标题（1、3.2、7.1 …）。不带编号的不算——中文源的 H1 在英文页里是 frontmatter 的 title。 */
function sectionNumbers(markdown) {
  return markdown
    .split("\n")
    .map((l) => /^#{1,4} (\d+(?:\.\d+)*)[.．\s]/.exec(l)?.[1])
    .filter((n) => n !== undefined);
}
function checkFormatSpec() {
  const zhSrc = fs.readFileSync(path.join(repo, "docs/format-spec.md"), "utf8");
  const enPage = fs.existsSync(path.join(site, "reference/format.md")) ? read("reference/format.md") : "";
  const a = sectionNumbers(zhSrc);
  const b = sectionNumbers(enPage);
  if (!enPage.trim()) problems.push("reference/format.md（英文格式规范）不存在");
  else if (a.join(",") !== b.join(",")) {
    const at = a.findIndex((x, i) => x !== b[i]);
    problems.push(
      `英文格式规范的章节与 docs/format-spec.md 对不上：从第 ${at + 1} 个标题起（中文 ${a[at]}，英文 ${b[at] ?? "缺"}）`,
    );
  }
}

// ---------------------------------------------------------------- 英中对照：每种语言的页面都要有，标题数要对得上
function checkPairs() {
  const pages = [
    "index.md",
    "contributing.md",
    ...fs.readdirSync(path.join(site, "guide")).filter((f) => f.endsWith(".md")).map((f) => `guide/${f}`),
  ];
  const headings = (body) => body.split("\n").filter((l) => /^#{1,6} /.test(l)).length;
  for (const page of pages) {
    const en = read(page);
    // 手写的页从磁盘读；生成出来的页（首页、贡献）用这次刚生成的内容
    const zhBody = outputs.get(`zh/${page}`) ?? (fs.existsSync(path.join(site, "zh", page)) ? read(`zh/${page}`) : null);
    if (zhBody === null) {
      problems.push(`缺中文页 zh/${page}`);
      continue;
    }
    const a = headings(en);
    const b = headings(zhBody);
    if (a !== b) problems.push(`zh/${page} 有 ${b} 个标题，${page} 有 ${a} 个`);
  }
}

// ---------------------------------------------------------------- 跑
const table = commandTable();
cliPages(table);
extensionPages();
wrapRepoDoc({ src: "docs/versioning.md", out: "reference/versioning.md", title: "Versioning and compatibility", zh: false });
wrapRepoDoc({
  src: "docs/versioning.md",
  out: "zh/reference/versioning.md",
  title: "版本与兼容性",
  zh: true,
  note: "::: info\n这一页暂时只有英文版。\n:::",
});
wrapRepoDoc({ src: "docs/format-spec.md", out: "zh/reference/format.md", title: "XVP 格式规范", zh: true });
wrapRepoDoc({ src: "CHANGELOG.md", out: "changelog.md", title: "Changelog", zh: false });
wrapRepoDoc({ src: "CHANGELOG.md", out: "zh/changelog.md", title: "更新日志", zh: true, note: "::: info\n这一页暂时只有英文版。\n:::" });
checkFormatSpec();
checkPairs();
console.log("OK 练习页与面板清单一致（" + checkTutorials().length + " 页）");

if (missing.length) {
  console.error(`翻译表缺 ${missing.length} 条：\n  ${missing.join("\n  ")}`);
}
if (problems.length) console.error(problems.join("\n"));
if (missing.length || problems.length) process.exit(1);

const stale = [];
const written = [];
for (const [rel, body] of outputs) {
  const file = path.join(site, rel);
  const old = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  if (old === body) continue;
  if (check) {
    stale.push(rel);
    continue;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  written.push(rel);
}
if (check) {
  if (stale.length) {
    console.error(`生成的文件过期了（在 docs-site 下跑 pnpm gen 再提交）：\n  ${stale.join("\n  ")}`);
    process.exit(1);
  }
  console.log(`OK 生成物与源码一致（${outputs.size} 个文件）`);
} else {
  console.log(written.length ? `已更新 ${written.length} 个文件` : `生成物没有变化（${outputs.size} 个文件）`);
}
