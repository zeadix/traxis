# xvdata ext

查看器扩展的打包、校验，以及对着静态注册表列出、安装、移除。装进本机的一个目录（默认 ~/.xvdata/extensions），目录里同时生成一份 index.json（带 sha256），用静态服务器提供出去就能当注册表给查看器用。

```sh
xvdata ext <pack|validate|list|install|remove> …
```

## 子命令

| 用法 | 说明 |
| --- | --- |
| `xvdata ext pack &lt;dir&gt; [-o out.xvext]` | 把一个目录打成扩展包（manifest.json 在根下） |
| `xvdata ext validate &lt;file.xvext&gt;` | 校验扩展包：清单、入口文件、条目名 |
| `xvdata ext list [--registry url] [--dir dir]` | 列出注册表里的（或已安装的）扩展 |
| `xvdata ext install &lt;name\|url\|file&gt; [--registry url] [--dir dir] [--sha256 hex]` | 安装：按名字从注册表装（核对 sha256），或给地址 / 本地文件 |
| `xvdata ext remove &lt;name&gt; [--dir dir]` | 移除一个已安装的扩展 |

## 选项

| 选项 | 说明 |
| --- | --- |
| `-o,  --output &lt;out&gt;` | pack：输出文件（默认 &lt;目录名&gt;.xvext） |
| ` --registry &lt;url&gt;` | 注册表地址（静态 JSON，本机路径或 http(s) 地址） |
| ` --dir &lt;dir&gt;` | 扩展目录（默认 ~/.xvdata/extensions，或 $XV_EXT_DIR） |
| ` --sha256 &lt;hex&gt;` | install：核对下载内容的 sha256 |
