# 桌面应用

桌面应用支持 Windows、Intel Mac 和 Linux。可直接从磁盘读取包和录制，也能用内置的原生转换器单独或批量转换录制。

## 安装

在[官网下载页](https://traxis.zeadix.com/zh/download/)选择与操作系统和处理器匹配的版本。

| 平台 | 文件 |
| --- | --- |
| Windows x64 | NSIS `.exe`、`.msi`、免安装 `.zip` |
| Windows ARM64 | NSIS `.exe`、免安装 `.zip` |
| macOS Intel x64 | `.dmg`、含 `.app` 的免安装 `.zip` |
| Linux x64 / ARM64 | `.deb`、`.rpm`、`.AppImage` |

从 0.3.4 起，macOS 仅为 Intel Mac 提供下载和更新。Apple 芯片原生版（ARM64）和 Universal 版停止发布。使用 Apple 芯片的用户可以[在浏览器中打开工作台](https://traxis.zeadix.com/app/?lang=zh)。

想从源码跑起来，需要 stable 渠道的 Rust 工具链、Node 22、pnpm 10，Linux 上还要 WebKitGTK 4.1 和 GTK 3 的开发包：

```sh
pnpm install --frozen-lockfile
pnpm --dir apps/web dev        # 终端一
(cd apps/desktop && pnpm exec tauri dev)   # 终端二
pnpm package:desktop          # 独立打包，无需开发服务
```

## 检查更新

点击顶栏最右侧的版本号打开「关于与更新」，选择稳定版或 Beta。发现新版后，版本号会变为「版本更新」。点击查看更新说明，选择「稍后」可关闭窗口并保留提示。已配置签名源的构建默认每天检查一次，也可以手动检查。点击「立即升级并重启」后，客户端按当前系统、架构和安装格式下载并验签。启用自动下载后，安装前仍需确认。录制、转换或下载进行中时，先完成任务再安装。网络错误或验签失败时保留当前版本。

开发构建缺少公钥或仓库配置时会显示提示。此时需要使用新安装包手动升级。首次安装和 Linux 的系统包升级可能需要系统授权。

## 打开数据

启动页和工作台的「打开」菜单都能打开本地数据。

- 「打开文件」：单个 `.xvp` 单文件包，或一段录制（`.mcap`、ROS 1 `.bag`、ROS 2 `.db3`）。
- 「打开本地目录」：一个目录包。
- 把上面任意一种拖进窗口。
- 在文件管理器里双击文件。Linux 上，应用第一次启动时会为当前用户注册这四种文件类型；macOS 和 Windows 上由安装包完成。

首次打开录制时，Traxis 会在应用缓存中生成 XVP 目录包，保留原始录制和所在目录不变。默认不转码视频。录制内容、格式、应用版本和转换设置一致时，会复用已完成的缓存包。

文件既不是包也不是录制，或者目录里没有 `index.bin` 时，会显示错误。

## 批量转换

「工具 → 批量转换」把一个目录里的录制一次转完，多个文件并行。

1. 选好输入目录，点「扫描」。直接位于该目录下的每个 `.mcap`、`.bag` 和 `.db3` 都会列出来；不搜索子目录。
2. 选输出目录。每段录制变成一个同名的包。
3. 设置选项，和命令行一致：视频转码及其码率档位、编码、质量、preset、最大宽度和图像组；JPEG 图片要不要转码；并发数是多少。
4. 开始。有进度，可以取消，也能中断后续跑；已经有包的录制会跳过，除非勾选「覆盖已完成」。

### ffmpeg

视频转码需要 ffmpeg，安装包不带它。勾选「视频转码」后会出现一个路径输入框：留空就用 `PATH` 上的 `ffmpeg`，或者填可执行文件的完整路径。路径会被记住。

ffmpeg 启动不了时，每个需要它的文件都会带着说明失败，面板里会讲怎么修。转换不会停在半路：要么得到要的视频轨，要么得到一个错误。

## 与网页版的差异

- **扩展**　桌面端和网页端都通过「工具 → 扩展」安装 API v3 的 `.xvext` 包。插件在沙箱中运行，安装前请核对来源与权限。
- **标注由应用保管**，存在它自己的本地存储里；不会写回包里的 `annotations.json`。
- **没有地址栏。** 包来自磁盘或数据源窗口，不来自页面地址。

## MCP 服务模式

桌面应用也能提供与 `xvdata mcp` 相同的 Model Context Protocol 工具面，另外带上播放控制：以 `xvdata-desktop --mcp` 启动（或设环境变量 `XV_MCP=1`），把 MCP 客户端指到桌面二进制即可。除只读工具（open / list_channels / series / query / export_clip / make_layout）之外，还有五个播放工具——`playback_state`、`playback_seek`、`playback_play`、`playback_pause`、`playback_set_speed`——它们经嵌入式查看器的同一套 postMessage 接口驱动查看器窗口。AI 助手因此可以查数据、剪片段，再在打开的窗口里逐步回放。

## 平台说明

**Linux**：`.deb` 依赖 `libwebkit2gtk-4.1-0` 和 `libgtk-3-0`。装了 FUSE 的机器上 AppImage 双击就能跑；否则用 `--appimage-extract` 解开，运行解出来的二进制。

**Windows**：应用需要 WebView2。没有它的机器上，安装包会下载引导程序。

**macOS**：应用签名并公证之前，Gatekeeper 第一次会拒绝打开；在系统设置的「隐私与安全性」里放行。
