# xvdata serve

给网页查看器提供包目录：支持按字节区间取数（Range）、跨域头，可选弱网模拟。只监听本机（127.0.0.1）。

```sh
xvdata serve <dir>
```

## 选项

| 选项 | 说明 |
| --- | --- |
| `-p,  --port &lt;N&gt;` | 监听端口（默认 8080） |
| ` --delay-ms &lt;N&gt;` | 每个请求附加的延迟（弱网模拟） |
| ` --bandwidth &lt;KB/s&gt;` | 带宽上限（弱网模拟）；别名 --bw |
