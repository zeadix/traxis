/**
 * 转发：真正的实现在 packages/create-xvdata-extension/lib/xvext.mjs（那个 npm 包要自包含，
 * 仓库里别的地方——注册表构建、e2e——从这里引，保证用的是同一份）。
 */
export * from "../packages/create-xvdata-extension/lib/xvext.mjs";
