# xvdata inspect

时间范围、通道 / schema / 轨道 / 块的数量，每条轨道的压缩比。

```sh
xvdata inspect <pkg-dir|pkg.xvp>
```

## 选项

| 选项 | 说明 |
| --- | --- |
| `--json` | 输出一行 JSON（字段与 manifest 对齐） |
| `--verify` | 顺带校验块头 CRC（单文件包校验条目 CRC） |
