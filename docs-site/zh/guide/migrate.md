# 从其他工具迁移

traxis 读的就是你手头已有的录制。不需要导出，也不需要重录：把文件转换一次，然后打开包。

```sh
xvdata convert drive.mcap -o drive --video     # .bag 和 .db3 也一样
xvdata validate drive
```

## 从 Foxglove 或 Lichtblick 迁移

Foxglove 和 Lichtblick 是看同类录制的查看器，在那边做的事大多能在这里找到对应。

| 那边 | 这边 | 说明 |
| --- | --- | --- |
| 3D | 3D 场景 | 场景更新、TF、点云、URDF 和 glTF 模型、测量 |
| Image | 图像、视频 | 用 `--video` 转换的相机话题变成视频轨，按图像组定位 |
| Plot | Plot | 多条曲线、过滤表达式、游标 |
| Raw Messages | Raw、Table | 原始字节和解码后的消息 |
| Log | Log | 按级别和关键字过滤 |
| Gauge, Indicator | Gauge | 仪表和指示灯 |
| Diagnostics | Diagnostics | |
| State Transitions | 状态机 | |
| Map | 地图或轨迹图 | 经纬度话题使用[地图](./quick-start.md#用地图复盘-gps-轨迹)，局部路径、激光扫描与占据栅格继续使用轨迹图。导入不会开启在线底图 |
| Topic table | Topics 窗口 | 每个通道及其频率 |
| Variable Slider | 变量窗口 | Plot 表达式用的命名值 |
| Parameters | 实时连接 | 读取和设置参数 |
| User Scripts | 扩展 | API 不同；见[扩展 API](/zh/reference/extensions) |
| Layout | 布局 | 从布局列表导入兼容的 Foxglove JSON，检查未映射的话题与面板。多路同名后缀需手工绑定 |

**话题关系**支持查找话题、消息类型和绑定面板。连接具有 connectionGraph 能力的 Foxglove Bridge 后，打开面板可以查看发布节点和订阅节点，关闭最后一个关系面板后停止订阅。离线布局只列已配置的关联。

**音频**接受单条消息内完整的 WAV、Ogg Opus 等浏览器可解码片段，每条最多 16 MiB。默认静音。选择通道后点击「开启声音」，播放、变速和定位跟随工作区。当前不支持裸 Opus 包或分片音频流。

**对象检查**支持带 ID 的不透明立方体。在 3D 场景或已标定图像的投影框中选择对象，打开 Raw 面板，勾选「跟随选中对象」即可查看同一通道当前消息中的实体。取消勾选后恢复原通道。

Teleop 和 XY 图仍待实现。

有两样东西不用转换就能带过来。**Foxglove Bridge** 服务器在原来那个地址上就能当实时数据源用。**随包文件**则取代了到处传布局文件的习惯：把 `layout.json`、`annotations.json` 和 `robot.urdf` 放在包旁边，或者用 `xvdata sidecar set` 放进单文件包，谁打开就能看到。

## 从 PlotJuggler 迁移

PlotJuggler 把 ROS bag 和其他来源的数据画成时间序列。在 traxis 里：

- 先转换 bag。Plot 绑定到 `pose.position.x` 这样的数值字段路径，可以画多条曲线、共用或分开 Y 轴，过滤表达式里可以用 `$variables`。
- `xvdata export` 在查看器之外把一个通道写成 CSV 或 JSONL：

  ```sh
  xvdata export drive --channel 7 --path pose.position.x --t0 1700000000000000000 --t1 1700000060000000000 -o x.csv
  ```

- 实时数据从「实时连接」窗口连到 rosbridge 服务器。

一句话说差别：PlotJuggler 直接打开 bag，traxis 要先转换一次，然后这个包就能走 HTTP 服务，带定位和 3D。

## 为什么要有转换这一步

bag 和 MCAP 文件是为追加写入设计的，不是为了在网络上随机访问。转换建立索引、图像组和摘要，包在哪儿都能快速打开。每段录制耗时从几秒到几分钟，可以批量跑（`xvdata convert-batch`，或桌面应用的「批量转换」），而且只跑一次。

## 名称说明

Foxglove 是 Foxglove, Inc. 的商标。Lichtblick 和 PlotJuggler 是各自所有者的项目。traxis 与它们都没有关系；这里用这些名字只是为了说明什么和什么能配合。
