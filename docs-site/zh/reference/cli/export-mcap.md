# xvdata export-mcap

把一个 XVP 包（或一段时间窗、一组话题）导出成标准 MCAP 文件。默认保留消息字节和 schema。使用字段脱敏策略时，只保留策略指定的话题和字段。视频和图像轨不参与导出。

```sh
xvdata export-mcap <pkg-dir|pkg.xvp> -o <out.mcap>
```

## 选项

| 选项 | 说明 |
| --- | --- |
| ` --t0 &lt;NS&gt;` | 时间窗起点（纳秒时间戳，默认包的开头） |
| ` --t1 &lt;NS&gt;` | 时间窗终点（默认包的结尾） |
| ` --topics &lt;a,b,c&gt;` | 话题清单（逗号分隔；缺省 = 全部非视频通道） |
| `--strip-metadata` | 省略源通道元数据、附加元数据与附件；保留话题名、模式和消息内容 |
| ` --redact-json &lt;policy.json&gt;` | 由 JSON 对象指定话题及保留的 JSON Pointer 路径列表。数组用 * 匹配各元素。脱敏移除 schema、源元数据和附件，只写入新路径。不能与 --topics 同用。 |
| ` --redact-fields &lt;policy.json&gt;` | 沿用 JSON Pointer 白名单。支持 JSON、ROS1 .msg、ROS2 .msg 的普通 CDR1/CDR2、ROS2 IDL 的 CDR1/CDR2（含 PL_CDR 和 PL_CDR2），以及带 FileDescriptorSet 的 Protobuf。所选通道统一写为无 schema 的 JSON，省略源元数据与附件。二进制消息和定义各限 4 MiB；只写入新路径。不能与 --redact-json 或 --topics 同用。 |
| `-o,  --output &lt;out.mcap&gt;` | 输出文件（必需） |
