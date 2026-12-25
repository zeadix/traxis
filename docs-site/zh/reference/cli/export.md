# xvdata export

按时间窗导出一个通道的消息，CSV 或 JSONL；表达式语法见文档的查询一节。

```sh
xvdata export <pkg> --channel N -o <out>
```

## 选项

| 选项 | 说明 |
| --- | --- |
| ` --channel &lt;N&gt;` | 通道 ID（必需） |
| ` --t0 &lt;NS&gt;` | 时间窗起点（纳秒时间戳，默认包的开头） |
| ` --t1 &lt;NS&gt;` | 时间窗终点（默认包的结尾） |
| ` --path &lt;a.b.0.c&gt;` | 数值字段路径（默认 __size） |
| ` --filter &lt;EXPR&gt;` | 过滤表达式（留空 = 全部） |
| ` --fmt &lt;csv \| jsonl \| parquet&gt;` | 输出格式（默认 csv） |
| `-o,  --output &lt;out&gt;` | 输出文件（必需） |
