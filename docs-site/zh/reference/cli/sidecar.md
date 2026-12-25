# xvdata sidecar

标注、布局、机器人模型这类随包走的文件：列出来、取出来、放进去、删掉。只重写文件尾部。

```sh
xvdata sidecar <pkg.xvp> <list|get|set|rm> …
```

## 子命令

| 用法 | 说明 |
| --- | --- |
| `xvdata sidecar list` | 列出全部条目 |
| `xvdata sidecar get &lt;name&gt; [-o &lt;out&gt;]` | 取出一个条目 |
| `xvdata sidecar set &lt;name&gt;=&lt;file&gt; …` | 放入文件（同名的旧条目被替换） |
| `xvdata sidecar rm &lt;name&gt; …` | 删除条目 |

## 选项

| 选项 | 说明 |
| --- | --- |
| `-o,  --output &lt;out&gt;` | get 时写到哪个文件（默认打印到标准输出） |
