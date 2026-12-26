# xvdata export-mcap

把一个 XVP 包（或一段时间窗、一组话题）导出成标准 MCAP 文件，消息字节与 schema 原样透传——再交给别处的 Foxglove / ROS 工具链。视频轨（原始帧编码）不参与导出。

```sh
xvdata export-mcap <pkg-dir|pkg.xvp> -o <out.mcap>
```

## 选项

| 选项 | 说明 |
| --- | --- |
| ` --t0 &lt;NS&gt;` | 时间窗起点（纳秒时间戳，默认包的开头） |
| ` --t1 &lt;NS&gt;` | 时间窗终点（默认包的结尾） |
| ` --topics &lt;a,b,c&gt;` | 话题清单（逗号分隔；缺省 = 全部非视频通道） |
| `-o,  --output &lt;out.mcap&gt;` | 输出文件（必需） |
