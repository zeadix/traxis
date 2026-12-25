# 参与贡献

traxis 在开放状态下开发，欢迎贡献。规矩都在仓库里：工作流程和各项检查看 [CONTRIBUTING.md](https://github.com/zeadix/traxis/blob/main/CONTRIBUTING.md)，安全问题私下报告看 [SECURITY.md](https://github.com/zeadix/traxis/blob/main/SECURITY.md)。

## 搭建开发环境

需要 stable 渠道的 Rust 工具链（带 `wasm32-unknown-unknown` target）、Node 22 和 pnpm 10。pnpm workspace 在仓库根目录。

```sh
git clone <repository url> xvdata && cd xvdata
pnpm install
rustup target add wasm32-unknown-unknown
cargo build --release -p xv-cli

cd apps/web && pnpm dev      # 查看器跑在 http://localhost:5183
```

`ffmpeg` 是可选的：没有它，转换照常工作，压缩图片原样保留。

## 从哪里入手

- **一个 bug。** 开一个 issue，附上 `xvdata --version` 的输出、跑过的命令、实际发生了什么、期望是什么。
- **改动碰到文件格式、公开接口（扩展 API 3、`postMessage` 消息、地址参数）或查看器的包体积。** 先开 issue。格式是兼容性契约：读取端支持当前版本和它的前一个版本，改 `format/` 需要一份 RFC 和更新后的一致性向量。
- **其他改动。** 直接提 PR 就行。要说清楚对用户有什么变化、关闭了哪个 issue、怎么验证的。

## 改动要带什么

- Rust 改动带单元测试或集成测试。取数路径上的改动带浏览器测试。
- 界面文字走字典（`apps/web/src/i18n.ts`）；一道门禁会拦下硬编码的字符串。
- WebAssembly 产物是提交进仓库的。改了 `crates/` 下的任何东西之后，跑 `cd apps/web && pnpm build:wasm` 并提交结果。
- 文档页面尽可能从源码生成：命令行参考来自 CLI 的命令表，扩展 API 来自接口注释。改了这些之后，跑 `pnpm --filter @xvdata/docs-site gen` 并提交结果。

## 提交

提交信息遵循 `type(scope): summary`，每条都带 sign-off：

```sh
git commit -s -m "feat(cli): add …"
```

sign-off 是[开发者原创声明（DCO）](https://github.com/zeadix/traxis/blob/main/CONTRIBUTING.md#developer-certificate-of-origin)：它声明这个改动是你写的，或者你有权按项目的 MIT 许可证提交它。

## 参与即同意

参与即表示你同意遵守[行为准则](https://github.com/zeadix/traxis/blob/main/CODE_OF_CONDUCT.md)。
