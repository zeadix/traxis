// English is unprefixed. All five languages share the tutorial routes.
// 部署在子路径下时设环境变量 XV_DOCS_BASE（例如 GitHub Pages 项目页是 /<仓库名>/）。
import { defineConfig } from "vitepress";
import site from "../scripts/data/site.json";
import cliNav from "./generated/cli-nav.json";
import { languages, paths, prefix, text } from "../scripts/learn/text.mjs";
import { searchSections } from "../scripts/learn/pages.mjs";
import { verifyTutorials } from "../scripts/learn/verify.mjs";

function website(lang: keyof typeof languages) {
  return { text: text(lang).website, link: `https://traxis.zeadix.com/${lang}/` };
}

function tutorials(lang: keyof typeof languages) {
  const labels = text(lang);
  return {
    text: labels.learn,
    items: paths.map((id: string) => ({
      text: id === "learn" ? labels.directory : labels[id],
      link: "/" + prefix(lang) + "guide/" + id,
    })),
  };
}
function tutorialLocale(lang: "de" | "fr" | "ja", outline: string, menu: string, top: string) {
  const group = tutorials(lang);
  const link = group.items[0].link;
  return {
    lang, label: languages[lang], link,
    description: text(lang).intro,
    themeConfig: {
      nav: [website(lang), { text: group.text, link }, { text: "API (EN)", link: "/reference/extensions" }],
      sidebar: [group], sidebarMenuLabel: menu, returnToTopLabel: top,
      outline: { label: outline },
      docFooter: false,
    },
  };
}
function searchLabels(button: string, none: string, reset: string, select: string, navigate: string, close: string) {
  return { translations: {
    button: { buttonText: button, buttonAriaLabel: button },
    modal: { noResultsText: none, resetButtonTitle: reset, footer: { selectText: select, navigateText: navigate, closeText: close } },
  }};
}

const base = process.env.XV_DOCS_BASE ?? "/";
// The Pages bundle may be built before the repository has a public URL.
const repo = process.env.XV_PUBLIC_REPO ?? site.repo;
if (repo && !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(repo)) {
  throw new Error("XV_PUBLIC_REPO must be https://github.com/owner/repo");
}

const guide = (t: {
  gettingStarted: string;
  quickStart: string;
  concepts: string;
  using: string;
  desktop: string;
  deploy: string;
  live: string;
  embed: string;
  more: string;
  performance: string;
  migrate: string;
  troubleshooting: string;
  contributing: string;
}) => ({
  "/guide/": [
    tutorials("en"),
    {
      text: t.gettingStarted,
      items: [
        { text: t.quickStart, link: "/guide/quick-start" },
        { text: t.concepts, link: "/guide/concepts" },
      ],
    },
    {
      text: t.using,
      items: [
        { text: t.desktop, link: "/guide/desktop" },
        { text: t.deploy, link: "/guide/deploy" },
        { text: t.live, link: "/guide/live" },
        { text: t.embed, link: "/guide/embed" },
      ],
    },
    {
      text: t.more,
      items: [
        { text: t.performance, link: "/guide/performance" },
        { text: t.migrate, link: "/guide/migrate" },
        { text: t.troubleshooting, link: "/guide/troubleshooting" },
        { text: t.contributing, link: "/contributing" },
      ],
    },
  ],
});

// zh 的侧栏：把英文路径前面加上 /zh
const toZh = (items: { text: string; link?: string; items?: unknown[] }[]) =>
  items.map((g) => ({
    ...g,
    items: (g.items as { text: string; link: string }[]).map((it) => ({ ...it, link: `/zh${it.link}` })),
  }));

export default defineConfig({
  base,
  buildEnd: verifyTutorials,
  vite: {
    server: { port: 5193 },
    plugins: [{
      name: "xvdata-public-repo",
      enforce: "pre",
      transform(source, id) {
        if (!id.endsWith(".md") || !source.includes(site.repo) || repo === site.repo) return;
        if (repo) return source.replaceAll(site.repo, repo);
        // Leave the file names readable, without publishing dead GitHub links.
        return source
          .replace(/    - theme: alt\r?\n      text: GitHub\r?\n      link: https:\/\/github\.com\/OWNER\/xvdata\r?\n/g, "")
          .replace(/\[([^\]]+)\]\(https:\/\/github\.com\/OWNER\/xvdata[^)]*\)/g, "$1");
      },
    }],
  },
  title: site.title,
  locales: {
    de: tutorialLocale("de", "Auf dieser Seite", "Menü", "Nach oben"),
    fr: tutorialLocale("fr", "Sur cette page", "Menu", "Haut de page"),
    ja: tutorialLocale("ja", "このページの内容", "メニュー", "ページ上部へ"),
    root: {
      label: "English",
      lang: "en",
      description: site.description,
      themeConfig: {
        nav: [
          website("en"),
          { text: "Guide", link: "/guide/learn", activeMatch: "/guide/" },
          { text: "Reference", link: "/reference/cli/", activeMatch: "/reference/" },
          { text: "Changelog", link: "/changelog" },
        ],
        sidebar: {
          ...guide({
            gettingStarted: "Getting started",
            quickStart: "Quick start",
            concepts: "Concepts",
            using: "Using traxis",
            desktop: "Desktop app",
            deploy: "Self-hosting the viewer",
            live: "Live connections",
            embed: "Embedding and URL parameters",
            more: "More",
            performance: "Performance",
            migrate: "Migrating from other tools",
            troubleshooting: "Troubleshooting",
            contributing: "Contributing",
          }),
          "/reference/": [
            {
              text: "Reference",
              items: [
                { text: "Command line", link: "/reference/cli/", items: cliNav.en },
                { text: "Extensions", link: "/reference/extensions" },
                { text: "Format specification", link: "/reference/format" },
                { text: "Versioning and compatibility", link: "/reference/versioning" },
              ],
            },
          ],
        },
      },
    },
    zh: {
      label: "简体中文",
      lang: "zh-CN",
      description:
        "traxis 录制、转换、回放机器人数据：MCAP、ROS 1 的 bag、ROS 2 的 db3 转成 XVP 包，经 HTTP 打开、按关键帧定位，在浏览器或桌面应用里回放。",
      themeConfig: {
        nav: [
          website("zh"),
          { text: "指南", link: "/zh/guide/learn", activeMatch: "/zh/guide/" },
          { text: "参考", link: "/zh/reference/cli/", activeMatch: "/zh/reference/" },
          { text: "更新日志", link: "/zh/changelog" },
        ],
        sidebar: {
          "/zh/guide/": [tutorials("zh"), ...toZh(
            guide({
              gettingStarted: "开始",
              quickStart: "快速上手",
              concepts: "概念",
              using: "使用 traxis",
              desktop: "桌面应用",
              deploy: "自托管网页查看器",
              live: "实时连接",
              embed: "嵌入与地址参数",
              more: "更多",
              performance: "性能",
              migrate: "从其它工具迁移",
              troubleshooting: "排障",
              contributing: "参与贡献",
            })["/guide/"].slice(1),
          )],
          "/zh/reference/": [
            {
              text: "参考",
              items: [
                { text: "命令行", link: "/zh/reference/cli/", items: cliNav.zh },
                { text: "扩展", link: "/zh/reference/extensions" },
                { text: "格式规范", link: "/zh/reference/format" },
                { text: "版本与兼容性", link: "/zh/reference/versioning" },
              ],
            },
          ],
        },
        outline: { label: "本页内容" },
        docFooter: { prev: "上一页", next: "下一页" },
        lastUpdated: { text: "最后更新" },
        returnToTopLabel: "回到顶部",
        sidebarMenuLabel: "菜单",
        darkModeSwitchLabel: "主题",
      },
    },
  },
  themeConfig: {
    // Non-tutorial reference pages exist only in English and Chinese. Each
    // tutorial links to its own translations while this switch opens the hub.
    i18nRouting: false,
    logo: { light: "/traxis-light.svg", dark: "/traxis-dark.svg", alt: site.title },
    siteTitle: false,
    socialLinks: repo ? [{ icon: "github", link: repo }] : [],
    search: {
      provider: "local",
      options: {
        miniSearch: { _splitIntoSections: searchSections },
        locales: {
          de: searchLabels("Suchen", "Keine Treffer", "Zurücksetzen", "Auswählen", "Navigieren", "Schließen"),
          fr: searchLabels("Rechercher", "Aucun résultat", "Effacer", "Choisir", "Naviguer", "Fermer"),
          ja: searchLabels("検索", "結果がありません", "クリア", "選択", "移動", "閉じる"),
          zh: {
            translations: {
              button: { buttonText: "搜索文档", buttonAriaLabel: "搜索文档" },
              modal: {
                noResultsText: "没有结果",
                resetButtonTitle: "清除查询条件",
                footer: { selectText: "选择", navigateText: "切换", closeText: "关闭" },
              },
            },
          },
        },
      },
    },
    footer: {
      message: "Released under the MIT License.",
      copyright: "Trademarks belong to their owners; traxis is not affiliated with them.",
    },
  },
  lastUpdated: true,
  srcExclude: ["templates/**", "scripts/**", "README.md"],
  head: [["link", { rel: "icon", type: "image/svg+xml", href: `${base}icon.svg` }]],
});
