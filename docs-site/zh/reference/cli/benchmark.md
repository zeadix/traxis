# xvdata benchmark

输出 JSON，记录打开和索引就绪时间，交错读取最多 64 个块各自的前 64 KiB。计时单位为纳秒，保留系统缓存，不代表解码或网络性能。

```sh
xvdata benchmark <pkg-dir|pkg.xvp>
```
