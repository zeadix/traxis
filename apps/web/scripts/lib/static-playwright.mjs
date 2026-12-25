/**
 * 对着静态服务跑 e2e 时用的 Playwright：每个页面挂一个控制台过滤器。
 *
 * 应用打开目录包时会探测三个可选的 sidecar（annotations.json / layout.json / robot.urdf）。
 * 包里没带时，静态服务回 404——这是对的（不能像开发服务器那样回首页），应用也按「没有」处理；
 * 但浏览器会把每一个失败的请求记成一条控制台错误，页面脚本拦不住。脚本里的「无 JS 错误」
 * 按 console 的 error 类型收集，于是同一套脚本对着开发服务器是绿的，对着真部署就红。
 *
 * 这类行不是 JS 错误：地址是这三个文件之一的，降成 debug 类型再发给脚本（文本不动）；
 * 别的资源 404 与 JS 异常照旧报出来。
 *
 * run-against.mjs 把脚本里的 `from "playwright"` 改到这个模块上；其余导出原样。
 */
import * as playwright from "playwright";

/** 包目录下可选的随包文件；失败请求的地址以它们结尾就不算错误 */
const OPTIONAL = /\/(annotations\.json|layout\.json|robot\.urdf)$/;
/** 浏览器给失败请求记的那一行（各内核措辞不同，认开头） */
const NETWORK_LOG = /^Failed to load resource\b/;

/**
 * 是不是「可选 sidecar 没带」的那一行。按地址认，不按时间对账：这种行的 location.url 就是资源的地址，
 * 而它什么时候到不可靠——响应没人读正文时，浏览器会晚很久才记（实测比后发的请求还晚）。
 */
function optionalSidecarMiss(msg) {
  if (msg.type() !== "error" || !NETWORK_LOG.test(msg.text())) return false;
  const url = msg.location().url;
  if (!url) return false;
  try {
    return OPTIONAL.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

const attach = (page) => {
  const emit = page.emit.bind(page);
  page.emit = (event, ...args) => {
    if (event === "console" && optionalSidecarMiss(args[0])) {
      // ConsoleMessage 的方法要绑在原对象上
      const msg = args[0];
      args[0] = new Proxy(msg, { get: (target, key) => (key === "type" ? () => "debug" : Reflect.get(target, key, target).bind(target)) });
    }
    return emit(event, ...args);
  };
  return page;
};

const patchContext = (context) => {
  context.on("page", attach);
  context.pages().forEach(attach);
  const newPage = context.newPage.bind(context);
  context.newPage = async () => attach(await newPage());
  return context;
};

const patchBrowser = (browser) => {
  const newPage = browser.newPage.bind(browser);
  const newContext = browser.newContext.bind(browser);
  browser.newPage = async (options) => attach(await newPage(options));
  browser.newContext = async (options) => patchContext(await newContext(options));
  return browser;
};

/** 与 playwright.chromium 同一个对象，只是 launch 出来的浏览器带过滤器 */
export const chromium = Object.create(playwright.chromium);
chromium.launch = async (options) => patchBrowser(await playwright.chromium.launch(options));
chromium.launchPersistentContext = async (userDataDir, options) =>
  patchContext(await playwright.chromium.launchPersistentContext(userDataDir, options));

export * from "playwright";
