# 桌面版发布验收清单

流水线（`.github/workflows/release.yml`）发版前自动做的是：三个平台构建安装包；Linux 上把二进制和 AppImage 放进 xvfb 真启动，确认能打开目录包、单文件包、录制，不是包的文件会报错（`apps/desktop/scripts/smoke.sh`）。Web CI 单独对生产构建运行 `pnpm check:csp`。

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

- [ ] 在干净用户环境解压 Windows 便携 ZIP 并启动 `xvdata-desktop.exe`，解压 macOS 便携 ZIP 并启动应用包，检查 x64、ARM64 和 macOS Universal。Linux 的 AppImage 验收见下文。

- [ ] 装得上；开始菜单 / 启动台 / 应用列表里的名字是 traxis、图标对（**本机**：deb 解包看过图标与 desktop 文件；没走 dpkg 安装）
- [ ] 卸载干净。Linux 上应用首次启动会在 `~/.local/share/mime/packages/xvdata.xml` 登记自己的文件类型，卸载不会带走它，要的话手动删（**本机**）
- [ ] 不带参数启动 → 欢迎页，没有报错（**本机**：冒烟第 1 项）
- [ ] 关窗口后没有残留进程

打开

- [ ] 「打开文件」→ 原生对话框，过滤器是 xvp / mcap / bag / db3（**未验**：对话框要点真鼠标）
- [ ] 打开单文件 `.xvp`（**本机**：冒烟第 3 项，另拿一份 4 路相机、119 通道的真实单文件包试过）
- [ ] 「打开目录」→ 目录包（目录名带不带 `.xvp` 都行）（**本机**：冒烟第 2 项走的是双击启动那条路；按钮本身未验）
- [ ] 打开录制 `.mcap` / `.bag` / `.db3`：第一次打开转成录制旁边的 `<名字>.xvp/`（参数与 `xvdata convert` 的默认一致，不转视频），第二次直接用转好的（**本机**：冒烟第 4 项用的是 .mcap；.bag / .db3 没试）
- [ ] 不是包的文件、没有 `index.bin` 的目录 → 报错说得清楚（**本机**：冒烟第 5 项）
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

## 在线更新

- [ ] 用同一公钥签名的前后两个版本做真实升级，分别验证 Windows MSI、NSIS，macOS Intel、Apple Silicon、Universal，Linux DEB、RPM 和 AppImage。确认架构、版本、安装格式、系统授权与重启行为。
- [ ] 稳定版忽略预发布，Beta 清单指向可用版本。验证无更新、离线、断网重试、签名错误、同版本与降级。确认校验失败后仍可启动旧版。
- [ ] 自动下载后需用户确认。录制、批量转换与下载期间阻止重启，任务结束后可安装，重启后布局与设置仍可用。
- [ ] 官网下载链接、清单和 SHA256SUMS 来自同一 Release，覆盖无版本、移动端、不同架构和中英文。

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
