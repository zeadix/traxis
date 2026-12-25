#!/usr/bin/env node
/**
 * `npm create xvdata-extension@latest <名字> [-- --template panel|datasource|theme|layer|workbench|channel-inspector|origin-marker]`
 *
 * 从 templates/ 里拷一份出来，把清单里的名字换成 <名字>，再补上一个零依赖的打包脚本：
 * 之后 `node pack.mjs` 就能出 dist/<名字>.xvext（有 Rust 工具链的话 `xvdata ext pack` 更全：会校验清单）。
 */
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const templatesDir = path.join(here, "templates");
const TEMPLATES = {
  panel: "一个面板（显示播放头与通道的最新值，能播放 / 暂停 / 跳转）",
  datasource: "一个数据源（把 CSV 文件变成可回放的数据源）",
  theme: "一组设计令牌（皮肤）",
  workbench: "工作台扩展 API 3（面板、窗口、菜单、数据、渲染、语言、主题）",
  layer: "3D 图层 + 消息转换器",
  "channel-inspector": "通道选择、消息预览与 JSON 格式化",
  "origin-marker": "3D 场景原点标记",
};

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
let name = args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--template");
let template = flag("template");

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(`用法：npm create xvdata-extension@latest <名字> [-- --template panel|datasource|theme|layer|workbench|channel-inspector|origin-marker]

名字：小写字母、数字与连字符（也是清单里的 name）。不给 --template 时逐个问。`);
  process.exit(0);
}
if (!name) {
  process.stderr.write("要给扩展起个名字：npm create xvdata-extension@latest my-ext\n");
  process.exit(2);
}
if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
  process.stderr.write(`名字只能是小写字母、数字与连字符：${name}\n`);
  process.exit(2);
}
if (!template) {
  const keys = Object.keys(TEMPLATES);
  const pick = process.env.XV_EXT_TEMPLATE;
  template = keys.includes(pick) ? pick : "panel";
}
if (!TEMPLATES[template]) {
  process.stderr.write(`不认识模板 ${template}（可选：${Object.keys(TEMPLATES).join(" | ")}）\n`);
  process.exit(2);
}
const out = path.resolve(name);
if (existsSync(out) && existsSync(path.join(out, "manifest.json"))) {
  process.stderr.write(`${out} 里已经有 manifest.json 了，不覆盖。\n`);
  process.exit(2);
}
mkdirSync(out, { recursive: true });
const src = path.join(templatesDir, template);
cpSync(src, out, { recursive: true });

// 清单：换成用户起的名字；显示名跟着模板
const manifestPath = path.join(out, "manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const templateName = manifest.name;
manifest.name = name;
if (manifest.displayName && manifest.displayName.toLowerCase() === templateName) manifest.displayName = name;
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

cpSync(path.join(here, "lib", "api3.d.ts"), path.join(out, "api3.d.ts"));

// 零依赖的打包脚本（与注册表构建用的是同一份实现）
const packer = readFileSync(path.join(here, "lib", "xvext.mjs"), "utf8");
writeFileSync(
  path.join(out, "pack.mjs"),
  `${packer}
// ---- 作为脚本运行：node pack.mjs → dist/<清单里的名字>.xvext ----
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
  const { bytes, sha256, manifest: m, entries } = packExtDir(dir);
  const target = path.join(dir, "dist", \`\${m.name}-\${m.version}.xvext\`);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, bytes);
  console.log(\`打包完成：\${target}（\${entries} 个条目，\${bytes.length} 字节）\\nsha256：\${sha256}\\n查看器里：扩展 → 从文件安装；或开发时 ?ext=<这个文件的地址>\`);
}
`,
);
// lib 里用到 statSync / pathToFileURL：pack.mjs 是独立文件，把 import 补全
writeFileSync(
  path.join(out, "pack.mjs"),
  readFileSync(path.join(out, "pack.mjs"), "utf8")
    .replace('import { readdirSync, readFileSync, statSync } from "node:fs";', 'import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";')
    .replace('import path from "node:path";', 'import path from "node:path";\nimport { fileURLToPath, pathToFileURL } from "node:url";'),
);

// README 换成面向这个项目的
const readmePath = path.join(out, "README.md");
const templateReadme = existsSync(readmePath) ? readFileSync(readmePath, "utf8") : "";
const firstLine = templateReadme.split("\n")[0] || "# " + name;
writeFileSync(
  readmePath,
  `${firstLine.replace(templateName, name)}

由 \`npm create xvdata-extension\` 生成（模板：${template}）。

## 开发

1. 改 \`main.js\`（扩展的入口模块，跑在查看器的沙箱里，API 见文档站「扩展开发」）与 \`manifest.json\`；
2. 打包：\`node pack.mjs\` → \`dist/${name}-<版本>.xvext\`（有 Rust 工具链的话 \`xvdata ext pack . -o dist/${name}.xvext\`，会校验清单）；
3. 装进查看器：「工具 → 扩展 → 从文件安装」。开发时不想每次重装，把包放在开发服务器能提供的地方，地址栏加 \`?ext=<包的地址>\`，这次会话直接加载。

${templateReadme.slice(firstLine.length).trim()}

## 发布

把 \`.xvext\` 放到任何静态空间上，别人就能用「从地址安装」装；要进注册表，在注册表的 \`registry.json\` 里加一条
（带 sha256：\`node pack.mjs\` 会打印）。
`,
);
console.log(`已生成 ${out}（模板：${template} — ${TEMPLATES[template]}）

  cd ${name}
  node pack.mjs        # → dist/${name}-<版本>.xvext
`);
