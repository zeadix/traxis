---
title: 命令行
outline: [2, 3]
---

`xvdata` 把录制转成 XVP 包、查看与校验包、导出通道、给网页查看器提供包。它是一个不依赖运行库的可执行文件。

```sh
xvdata --version            # xvdata {{version}}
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
{{commands}}

## 视频参数

`convert` 与 `convert-batch` 用同一组视频参数（`--video`、`--ffmpeg`、`--profile`、`--codec`、`--crf`、`--preset`、`--max-width`、`--gop`、`--jpeg-policy`），各命令的页面里都有，含义见[概念](/zh/guide/concepts#视频轨)。视频转码需要 ffmpeg，安装包与二进制都不带它。ffmpeg 起不来时，要视频的转换会直接报错，消息里写明怎么指定可执行文件。
