# traxis 开发规则

适用于整个仓库。先读[项目说明](README.md)了解当前功能，再按[开发计划](docs/dev-plan.md)选择未完成项。`AGENTS.md` 链接到本文件，只维护这里。

## 工作方式

1. 开始前运行 `git status --short`，检查目标模块、已有测试和局部约定。保留工作区里他人的修改，禁止用全局重置解决冲突。软件日常开发在 `develop` 进行。需要独立分支时从 `develop` 创建 `codex/` 前缀的分支，PR 目标选 `develop`。
2. 先明确可复现的问题、输入、预期结果和测量方法。优先修正数据路径和交互中的实际障碍。参考同类工具时按用户任务设计，保持独立的界面、文案和实现。
3. 改动范围围绕一个可验证的行为。修复缺陷要有回归用例，新增能力覆盖成功、空数据、错误和清理路径。报告实际运行的命令、失败项、跳过原因与剩余风险。
4. 真实录制只读，转换输出使用新路径。测试、截图与演示只用已获准公开或合成的样例。软件和官网源码历史禁止保存任何 XVP、MCAP 数据，含测试夹具、目录包、分块、压缩或编码副本及 LFS 指针。数据相关提交限于生成器、测试代码、元数据和校验摘要。私有数据留在仓库外或本地忽略目录 `apps/web/.dev-samples/`，不得进入 public、dist、日志、分享链接、测试快照或公共样例服务。
5. 提交遵循[贡献指南](CONTRIBUTING.md)的 DCO 签署要求。未经明确授权不发布包、不推送远端、不向团队服务写数据。

### 发版指令

软件仓库的 `main` 只在明确发版时接收已验证的 `develop`。合并前确认候选提交的全部 CI 通过，优先快进合并。分支分叉时先在 `develop` 整合并重新验证，禁止强推。推送 `main` 后核对远端提交并等待该分支全部 CI 通过，再为该提交打标签。含录制数据的旧仓库历史不得合并或推送到公开仓库，只同步审核过的源码变更。

在 traxis 项目中，用户明确下达“发版”时按[发版计划](docs/dev-plan.md#githubcloudflare-与客户端发版改造计划)执行软件发布并跟踪到验收。软件目标为 `zeadix/traxis`，官网目标为 `zeadix/traxis-website`。“官网发版”只更新官网。规划、讨论和演练不触发生产写入。推送前核对目标仓库、提交范围、版本、在途运行和线上状态。首次公开导入先审查可达历史和数据来源。安装包回收仅限 `traxis-releases`，新版验收后按已知旧清单清理，保留未知对象及 GitHub 历史版本。禁止调用其他项目的生产发布脚本或使用其凭据。

仅发行 Windows、macOS、Linux 的安装包和免安装包，以及必要的更新文件和签名。桌面内嵌界面仍须编译和测试。官网不部署独立 Web 工作台，发布不使用 Docker。桌面端和官网样例中心共用 `https://traxis.zeadix.com/samples/catalog.json`。发布样例独立于软件和官网发版，仅向 `traxis-samples` 写入审核过的公开数据。演示和测试分目录管理，先核对来源、文件和摘要再切换清单。测试使用锁定版本，禁止把录制打进应用或发布附件。

### 提交检查

在新克隆中可用 `git config --local core.hooksPath .githooks` 启用检查。已有自定义钩子时，在原钩子中调用 `node scripts/check-index.mjs`。现有脚本与 Web CI 检查 Git 索引、缓存及单文件 10 MiB 上限，仍有待移除的样例豁免。脚本通过不能作为提交数据的许可。新增检查须同步更新 `node scripts/test-index.mjs` 用例。首次导入和发版前复核全部可达历史的路径及对象内容，不能仅查最新工作树。

## 数据与播放

- 格式变更先查 [XVP 规范](docs/format-spec.md)、[版本策略](docs/versioning.md)和 [RFC 流程](docs/rfcs/README.md)。优先复用现有索引。目录包、单文件包、本地和 HTTP 读取须保持相同语义。同步更新[一致性向量](format/conformance/)和兼容测试。
- 区分记录时间、发布时间、消息头时间、视频 PTS 与播放头。显式标出单位和时钟来源，保留纳秒精度。缺少 TF、标定、字段或匹配采样时展示缺失，禁止静默填零或猜测坐标关系。
- 同一资源的并发请求要合并，按需取块，限制预取和缓存。跳转、切源、关闭面板时取消过期请求或丢弃迟到结果。检查快速连续跳转后最后一次定位是否生效。
- 多面板共享播放时钟。高频解码、扫描和点云处理尽量移出主线程。明确 VideoFrame、ImageBitmap、Worker、GPU 缓冲的所有权，在成功、异常和卸载时释放。验证后台绘制、硬解不可用以及预览失败时的回退。
- 性能回归同时看首帧、全部出画、每路实际更新率、路间同步、播放头偏差、请求字节和内存。禁止以降低分辨率、跳过样本或放宽断言掩盖回退。记录机器负载、电源模式、浏览器、GPU、网络、布局、缓存和数据版本。

## 界面与面板

- 面向长时间、多面板复盘。沿用现有 Button、Icon、输入框和主题令牌。控件以 24 px 为基准，强调色用于操作和选中，曲线用序列色。画布用已有主题取色函数。状态不能只靠颜色表达。
- 新文案同时提供中文和英文。保证键盘可达、焦点可见、图标有可访问名称。文字对比度至少 4.5∶1，必要控件边界至少 3∶1。检查 Studio、云屿、素纸、Cockpit 四种皮肤的明暗模式、小面板和长文本。
- 新面板检查入口、话题绑定、默认配置、布局保存与恢复、撤销重做、双源时间对齐和卸载。修改 Workspace 的渲染回调时同步核对 useCallback 依赖，避免使用过期状态。

## 验证命令

默认从仓库根目录执行。使用稳定版 Rust、Node.js 22.18+、pnpm 10。安装依赖用 `pnpm install --frozen-lockfile`。根据改动范围运行相应检查，CI 入口见 [Rust](.github/workflows/rust.yml) 和 [Web](.github/workflows/web.yml)。

| 改动 | 检查 |
| --- | --- |
| Rust | `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace --exclude xv-desktop` |
| 桌面 | `cargo test -p xv-desktop`，发布前按[逐平台清单](docs/desktop-release-checklist.md)验收 |
| Rust 与 WASM | `pnpm --dir apps/web check:wasm`。源码指纹变化时安装 wasm-pack 和 wasm32-unknown-unknown 目标，执行 `pnpm --dir apps/web build:wasm` 后复查。同步两个生成目录和构建指纹，不手改生成物 |
| Web | 在 `apps/web` 运行 `pnpm exec tsc -b`、`pnpm test:unit`、`pnpm build`、`pnpm check:csp` |
| 界面 | 在 `apps/web` 运行 `pnpm check:i18n && pnpm check:tokens && pnpm check:contrast && pnpm check:inline` |
| 浏览器交互 | 在 `apps/web` 启动开发服务后运行 `pnpm check:devserver`，通过 `pnpm e2e:list` 选择相关用例，完整回归用 `pnpm e2e:all` |
| 时间与相机 | `node apps/web/scripts/check-time.mjs` 和 `node apps/web/scripts/check-calibration.mjs`，多路性能按[开发计划](docs/dev-plan.md)复现 |
| 依赖与扩展 | 更新对应许可清单，执行 `node scripts/licenses.mjs rust --check` 或 `node scripts/licenses.mjs web --check`。模板变化后用 `node registry/build.mjs --check` 核对注册表 |
| 文档站 | `pnpm --filter @xvdata/docs-site check` 和 `pnpm --filter @xvdata/docs-site build`。生成页修改对应源码、模板或翻译，运行 `pnpm --filter @xvdata/docs-site gen` 后检查差异 |

Web 首屏 gzip 目标 ≤ 0.45 MB，主 WASM gzip 预算 215 KiB。性能结论只覆盖实测组合。没有真实样本或硬件时记录覆盖缺口，不能用合成短测代替长期验收。

## 文档归属

- [README.md](README.md) 写当前能做什么、如何运行、限制和模块入口。
- [docs/dev-plan.md](docs/dev-plan.md) 写优先级、验收条件、当前结果和未完成项。原始证据放在 `docs/perf/<日期>/`，复现脚本放在对应模块的 scripts 或 e2e。
- [agent.md](agent.md) 写长期有效的开发约定与检查方法。避免为每轮工作新增计划、总结或进度副本。
- 面向用户的详细操作维护在 [docs-site](docs-site/) 中英文指南。规范、许可、发布清单、包级说明和变更记录按各自用途维护。删除或迁移文件时同步检查文档、CI、脚本和应用内引用。
