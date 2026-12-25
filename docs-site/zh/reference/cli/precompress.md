# xvdata precompress

把目录（含子目录）里的 index.bin、manifest.json 压成 .gz 邻居；xvdata serve 与 nginx 的 gzip_static 直接发它。

```sh
xvdata precompress <dir>
```

## 选项

| 选项 | 说明 |
| --- | --- |
| `--force` | 已有 .gz 也重做 |
