# 桌面版发布验收清单

[桌面构建流水线](../.github/workflows/release.yml)在各平台生成安装包和免安装包。产物打包完成后才恢复固定版本的合成样例。上传前先核对架构，再解包启动并验证录制、转换与缓存。Web CI 单独对生产构建运行 `pnpm check:csp`。

下面这些流水线验不了，要在真机上做。三个平台各走一遍，全过了才把草稿 Release 发出去——想留这一道人工关卡，就把仓库变量 `XV_RELEASE_MANUAL_APPROVAL` 设成 `true`，流水线就只上传产物、留着草稿。

每项后面的括号是这条在哪儿验过：**本机** = Linux 开发机上实际走过；**未验** = 还没在真机上走过。

## 发版前的一次性准备

- [x] 固定 `com.zeadix.traxis` 为应用标识，后续更新保持一致。
- [x] 仓库与维护者链接已替换，保留 MIT 许可及原作者署名。
- [x] 0.2.0、0.2.1 和 0.2.2 分别获准只使用 Tauri 更新签名。后续版本仍需系统证书。官网显示 Windows 未验证发布者和 macOS 未公证提示。以下系统签名检查仍待完成。
- [ ] macOS：Developer ID 证书。把 `APPLE_CERTIFICATE`（base64 的 .p12）、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_SIGNING_IDENTITY` 配成仓库 secret，流水线会自动签名；再配 `APPLE_ID` / `APPLE_PASSWORD` / `APPLE_TEAM_ID` 就自动公证。标签发布会检查上述凭据
- [ ] 配置 Windows Authenticode 的 WINDOWS_CERTIFICATE（PFX 的 base64 内容）和 WINDOWS_CERTIFICATE_PASSWORD，验证证书链和时间戳
- [x] 已配置 TRAXIS_UPDATER_PUBLIC_KEY 和 Tauri 签名密钥。0.2.0 的 12 份更新签名通过内嵌公钥校验，[官方 HTTPS 清单](https://traxis.zeadix.com/updates/latest.json) 可读。真机升级另行验收。
- [ ] 仓库变量 `XV_RELEASE_MANUAL_APPROVAL`：要不要人工关卡（见上）
- [ ] ffmpeg 不随安装包捆绑：批量转换勾了「视频转码」要本机有 ffmpeg（命令行是 `xvdata convert --video`），路径可以在面板里填、`--ffmpeg` 或环境变量 `XV_FFMPEG`。ffmpeg 起不来时转换直接报错、不出没有视频的包，面板列出失败的文件并提示怎么指定路径（**本机**：转换器这一层有测试 `crates/xv-convert/tests/ffmpeg_missing.rs`；面板上的提示没在窗口里看过）

## 通用（三个平台）

安装与启动

- [ ] 在干净用户环境解压 Windows x64 和 ARM64 便携 ZIP 并分别启动 `xvdata-desktop.exe`，解压 macOS Intel x64 便携 ZIP 并启动应用包。Linux 的 AppImage 验收见下文。

- [ ] 装得上；开始菜单 / 启动台 / 应用列表里的名字是 traxis、图标对（**本机**：deb 解包看过图标与 desktop 文件；没走 dpkg 安装）
- [ ] 卸载干净。Linux 上应用首次启动会在 `~/.local/share/mime/packages/xvdata.xml` 登记自己的文件类型，卸载不会带走它，要的话手动删（**本机**）
- [ ] 不带参数启动 → 欢迎页，没有报错（**本机**：冒烟第 1 项）
- [ ] 关窗口后没有残留进程

打开

- [ ] 「打开文件」→ 原生对话框，过滤器是 xvp / mcap / bag / db3（**未验**：对话框要点真鼠标）
- [ ] 打开单文件 `.xvp`（**本机**：冒烟第 3 项，另拿一份 4 路相机、119 通道的真实单文件包试过）
- [ ] 「打开目录」→ 目录包（目录名带不带 `.xvp` 都行）（**本机**：冒烟第 2 项走的是双击启动那条路；按钮本身未验）
- [ ] 打开录制 `.mcap` / `.bag` / `.db3`，检查应用缓存中的 XVP 来源摘要与输入一致，重复打开复用同一包，原文件和所在目录保持不变。冒烟第 4、5 项覆盖 MCAP，另需手动验证 BAG 和 DB3。
- [ ] 打开无效的包文件或缺少 `index.bin` 的目录时明确报错。冒烟第 6 项覆盖无效文件。
- [ ] 把 `.xvp`、录制、目录包拖进窗口 → 打开（**未验**：拖放事件要真拖；走的是 Tauri 的 `tauri://drag-drop`，需要 `capabilities/default.json` 里的 `core:event:allow-listen`）
- [ ] 双击 `.xvp` / `.mcap` / `.bag` / `.db3` → 应用启动并打开它（**未验**。Linux 要应用至少启动过一次才有文件类型登记；**本机**验了登记本身：`xdg-mime query filetype x.xvp` → `application/x-xvdata-package`）
- [ ] 应用已经开着时再双击：macOS 会切到新文件（`Opened` 事件）；Windows / Linux 会再开一个实例

播放与功能

- [ ] 多路视频同时播放、拖时间轴、步进、倍速、关键帧模式（**本机**只确认了包能载入；画面没看——截图抓不到合成器里的窗口）
- [ ] Plot、3D 场景（WebGPU 与 WebGL2 回退）、点云、图像面板
- [ ] 实时数据（rosbridge / xvp-live）能连
- [ ] 批量转换：选目录 → 扫描 → 转换 → 进度、取消、续跑；勾「视频转码」但 ffmpeg 路径不对时，每个文件都报错并出现「视频转码需要 ffmpeg」的提示（**未验**）
- [ ] 扩展：内置示例能加载；填一个远程地址会被拒，并说明「桌面版不加载远程扩展脚本」
- [ ] 标注存在浏览器本地存储里（桌面版不写回包旁的 sidecar）
- [ ] 大包：至少 1 小时的包，打开和拖动不卡死（桌面端帧源走主线程，没有 Worker）
- [ ] 布局、皮肤、中英切换正常

### 跨平台本地冒烟

在已恢复公开测试样例的干净测试账号中，从仓库根目录运行以下命令。路径指向已安装或解包的桌面可执行文件。macOS 使用 `.app/Contents/MacOS/` 内的二进制，Windows 使用 `.exe`。Linux 若使用无头环境，可在命令前加 `xvfb-run -a`。AppImage 解包测试仍用 `apps/desktop/scripts/smoke.sh`。

```bash
node apps/desktop/scripts/smoke.mjs <桌面可执行文件路径>
```

脚本在含中文和空格的临时目录中检查启动、目录包、单文件包、MCAP 转换与源摘要、缓存复用和坏包报错。每个用例只结束自己启动的进程。系统文件关联、菜单、安装包权限、双版本升级和签名仍需单独验收。

## 逐包验证

在对应系统的隔离测试账号中，只对本地可信构建运行。使用 [平台表](../packaging/targets.json) 中的 `platform`，将该平台当前版本的标准命名产物放入 `out/`。先恢复已审核的合成测试样例。以下命令从仓库根目录执行。

```bash
node --test apps/desktop/scripts/acceptance.test.mjs
xvfb-run -a node apps/desktop/scripts/check-products.mjs linux-x86_64 out
node apps/desktop/scripts/check-products.mjs windows-x86_64 out
node apps/desktop/scripts/check-products.mjs darwin-x86_64 out --signed
```

- Windows 使用 7-Zip 解出 NSIS 和免安装 ZIP，用 Windows Installer 管理模式解出 x64 MSI。检查主程序的 PE 架构，再启动解出的应用。ARM64 不要求 MSI。
- macOS 只读挂载 DMG，复制应用后卸载映像。另验免安装 ZIP。签名更新构建加 `--signed` 校验 `.app.tar.gz` 内的应用。对三种包内的主程序分别运行 `lipo -archs`，结果必须仅为 `x86_64`。
- Linux 使用 `dpkg-deb` 解开 DEB，使用 `bsdtar` 解开 RPM。验证 ELF 架构后执行应用。AppImage 另行解包并从 AppRun 启动。
- 任一必需产物缺失、架构不符或启动验证失败都会终止当次构建。系统级安装、卸载、签名信任和桌面集成仍需按下文实测。

## 离线更新与回滚演练

准备可信的 Linux x64 DEB、对应 Rust 依赖缓存和 Tauri CLI。可选的第二个参数是同一架构的旧版可执行程序。省略时用当前构建的另一份副本作为回滚基线，覆盖故障路径。

```bash
CARGO_NET_OFFLINE=true TRAXIS_UPDATE_DRILL=1 xvfb-run -a bash packaging/test-updater.sh out/*.deb /path/to/previous/xvdata-desktop
```

演练在临时目录创建独立 Tauri 密钥，签署候选包副本，校验更新清单、签名与文件摘要。启动基线后，把解出的候选程序切换到测试目录，模拟启动健康检查失败，回滚后核对旧程序摘要并再次启动，最后重试并启动新程序。修改包内容后须验签失败。全程不操作系统已安装的应用。演练验证的是隔离目录内的替换与恢复，系统安装器和客户端实际升级仍按下文验证。

## 在线更新

- [ ] 从 0.3.4 起，核对 5 组桌面产物共 26 个文件，包括 13 个安装及免安装文件、1 个 macOS 更新包、10 份签名、`latest.json` 和 `SHA256SUMS`。macOS 更新目标仅允许 `darwin-x86_64-app`。确认清单无 ARM64、Universal 的 macOS 文件，且 Apple 芯片原生客户端不会收到 Intel 包。
- [ ] 用同一公钥签名的前后两个版本做真实升级，分别验证 Windows x64 的 MSI、Windows x64 与 ARM64 的 NSIS、macOS Intel x64 的应用包，以及 Linux x64 与 ARM64 的 DEB、RPM 和 AppImage。确认架构、版本、安装格式、系统授权与重启行为。
- [ ] 稳定版忽略预发布，Beta 清单指向可用版本。验证无更新、离线、断网重试、签名错误、同版本与降级。确认校验失败后仍可启动旧版。
- [ ] 自动下载后需用户确认。录制、批量转换与下载期间阻止重启，任务结束后可安装，重启后布局与设置仍可用。
- [ ] 官网下载链接、清单和 SHA256SUMS 来自同一 Release，覆盖无版本、移动端、不同架构和中英文。

- [ ] 关于页显示上次检查、发布日期和当前安装格式对应的包大小。关闭更新对话框后，顶栏继续显示进度。收到未知长度时显示已下载量。安装前签名校验失败应阻止安装。
- [ ] 升级后以实际启动版本判定结果。原本打开的本地录制若仍有对应历史，用户可以选择重新打开原工作区及播放位置。显式打开的新文件优先，实时流、设备地址、浏览器临时文件及远端链接不会自动重连。恢复提示使用本机历史时间戳，不保存路径或凭据。关闭本地存储、清理历史或文件被移走时，手动重新打开。
- 桌面桥接模拟回归使用 `XV_BASE=http://127.0.0.1:5183 node apps/web/e2e/update-session.mjs`。测试使用模拟更新结果，不会下载或者安装软件。

## Linux

- [ ] `dpkg -i traxis_<版本>_amd64.deb` 装得上（依赖 `libwebkit2gtk-4.1-0`、`libgtk-3-0`）（**本机**：只解包看了内容）
- [x] 本机 x86_64 AppImage 已在 Xvfb 下解包启动并通过五项冒烟。
- [ ] 在有 FUSE 的桌面直接启动 AppImage，并在对应系统验证 RPM 安装、卸载与升级。
- [ ] Wayland 与 X11 各一遍；HiDPI 缩放
- [ ] 文件管理器里右键 `.xvp` →「打开方式」里有 traxis

## macOS

- [ ] dmg 拖进「应用程序」能打开；未签名时 Gatekeeper 的提示
- [ ] Retina 下不糊；菜单栏在屏幕顶上
- [ ] 应用开着时再双击文件 → 打开新文件

## Windows

- [ ] msi 与 nsis 各装一遍；先装一个再装另一个能不能覆盖升级
- [ ] 没装 WebView2 的机器上安装包会引导安装（默认联网下载引导程序）
- [ ] SmartScreen 对未签名安装包的提示
- [ ] 路径里有中文、空格
- [ ] 应用开着时再双击文件

## 记录

每轮验收在[开发计划](dev-plan.md)中更新平台、版本、未通过项和证据链接。
