---
title: 命令行
outline: [2, 3]
---

`xvdata` 把录制转成 XVP 包、查看与校验包、导出通道、给网页查看器提供包。它是一个不依赖运行库的可执行文件。

```sh
xvdata --version            # xvdata 0.3.0
xvdata --help               # 全部命令
xvdata <命令> --help        # 某个命令和它的选项
```

退出码是固定的：`0` 成功，`2` 用法错误（命令不认识、选项缺了或值不合法），`1` 数据错误（文件不存在、转换失败、校验不过）。

bash、zsh、fish、PowerShell 的补全脚本由二进制自己生成：

```sh
xvdata completion bash            # 也可以是 zsh、fish、powershell
source <(xvdata completion bash)  # 或者写进 shell 的补全目录
```

## 命令

| 命令 | 用法 | 说明 |
| --- | --- | --- |
| [`xvdata convert`](/zh/reference/cli/convert) | `&lt;in.mcap\|.bag\|.db3&gt; -o &lt;out-dir&gt;` | 把录制转换成 XVP 包 |
| [`xvdata bundle`](/zh/reference/cli/bundle) | `&lt;pkg-dir&gt; -o &lt;file.xvp&gt;` | 把已有目录包流式封装成单文件 XVP |
| [`xvdata convert-batch`](/zh/reference/cli/convert-batch) | `&lt;in-dir&gt; -o &lt;out-dir&gt;` | 目录下的录制批量转换 |
| [`xvdata inspect`](/zh/reference/cli/inspect) | `&lt;pkg-dir\|pkg.xvp&gt;` | 看包的概况 |
| [`xvdata export`](/zh/reference/cli/export) | `&lt;pkg&gt; --channel N -o &lt;out&gt;` | 导出通道数据 |
| [`xvdata export-mcap`](/zh/reference/cli/export-mcap) | `&lt;pkg-dir\|pkg.xvp&gt; -o &lt;out.mcap&gt;` | 把包导出成 MCAP |
| [`xvdata mcp`](/zh/reference/cli/mcp) | `` | 起 MCP stdio 服务 |
| [`xvdata serve`](/zh/reference/cli/serve) | `&lt;dir&gt;` | 起本地 HTTP 服务 |
| [`xvdata validate`](/zh/reference/cli/validate) | `&lt;pkg-dir\|pkg.xvp&gt; [--source recording]` | 校验包完整性 |
| [`xvdata verify`](/zh/reference/cli/verify) | `&lt;pkg-dir\|pkg.xvp&gt; [--source recording]` | 校验包完整性（同 validate） |
| [`xvdata benchmark`](/zh/reference/cli/benchmark) | `&lt;pkg-dir\|pkg.xvp&gt;` | 测量打开和读取延迟 |
| [`xvdata repair`](/zh/reference/cli/repair) | `&lt;file.xvp&gt; -o &lt;new.xvp&gt;` | 重建丢失的单文件中央目录 |
| [`xvdata sidecar`](/zh/reference/cli/sidecar) | `&lt;pkg.xvp&gt; &lt;list\|get\|set\|rm&gt; …` | 单文件包的随包文件 |
| [`xvdata ext`](/zh/reference/cli/ext) | `&lt;pack\|validate\|list\|install\|remove&gt; …` | 扩展包（.xvext） |
| [`xvdata precompress`](/zh/reference/cli/precompress) | `&lt;dir&gt;` | 部署前预压缩索引 |
| [`xvdata completion`](/zh/reference/cli/completion) | `&lt;bash\|zsh\|fish\|powershell&gt;` | 生成命令行补全脚本 |

## 视频参数

`convert` 与 `convert-batch` 用同一组视频参数（`--video`、`--ffmpeg`、`--profile`、`--codec`、`--crf`、`--preset`、`--max-width`、`--gop`、`--jpeg-policy`），各命令的页面里都有，含义见[概念](/zh/guide/concepts#视频轨)。视频转码需要 ffmpeg，安装包与二进制都不带它。ffmpeg 起不来时，要视频的转换会直接报错，消息里写明怎么指定可执行文件。
