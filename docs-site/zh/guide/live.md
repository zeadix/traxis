# 实时连接

查看器可以在数据产生的同时将其显示出来。它支持连接三类 WebSocket 服务器，并且只订阅你选择的话题：未订阅的话题不占用带宽。

| 连接 | 典型地址 | 传输的内容 |
| --- | --- | --- |
| rosbridge | `ws://host:9090` | rosbridge 的 JSON 协议 |
| Foxglove Bridge | `ws://host:8765` | Foxglove WebSocket 协议，二进制帧 |
| XVP 实时流 | `ws://host:9199/xvp` | XVP 块和增量索引，与包相同的格式 |

## 连接

1. 打开「打开 → 实时连接」。
2. 选择连接类型，输入地址，点击「连接」。

   「工具 → 实时连接」会打开独立窗口，在这里可以管理订阅。
3. 话题列表到达后，勾选要订阅的话题。列表里没有的话题，输入名称和类型也能订阅。

消息一到就送进工作台，绑定到实时话题的面板——比如 3D 场景、图像面板和 Log 面板——会随数据的到来不断更新。

## 暂停、回看和多媒体

工作台跟随桥接端消息的时间戳。暂停或拖动时间轴可以查看历史，继续播放会回到最新消息。动态 TF 使用变换时间戳，缺失时使用消息时间。选定任意相连坐标系都能向上或向下求变换。静态 TF 按子坐标系保留。

每个话题最多保留 2,000 条、30 秒历史。所有话题共用 16 MiB 原始消息字节预算，超过预算时优先淘汰旧消息。大帧会缩短可回看时长，单条超过预算的消息会被丢弃。状态栏显示原始字节占用，解码后的对象、画布和 GPU 内存另计。

| 面板 | 支持范围 |
| --- | --- |
| 图像 | ROS Image、CompressedImage，Protobuf RawImage 和 CompressedImage。实时 CompressedVideo 支持 CDR 和 Protobuf 封装的 H.264 Annex B，每条一帧，关键帧包含 SPS 和 PPS。回看时最多向前查找 120 帧 |
| 3D | ROS 2 CDR PointCloud2。需要将雷达坐标变换到固定坐标时，同时订阅相应 TF |
| 音频 | CDR 或 Protobuf RawAudio，交错小端 pcm-s16。默认静音，手动开启后调度连续实时音频。整段 WAV 消息可单独回放 |

## 发布、服务与参数

仅连接获准操作的测试环境。Foxglove Bridge 需声明相应能力。ROS 2 CDR 发布支持 std_msgs/msg/String 和 geometry_msgs/msg/Twist，服务支持 std_srvs/srv/Trigger 和 SetBool。参数使用节点全名加参数名，例如 `/xv_roundtrip.marker`。写入后请读取确认。已在本机隔离的 ROS 2 Humble 和 Foxglove Bridge 3.3.0 上验证字符串回环、Trigger 与参数读写。

Twist 的按住遥控默认禁用。核对话题后手动启用，按住方向按钮或让按钮获得焦点并按住空格键。松开时发送零速，失焦或按 Esc 时同时禁用。连接中断时不能保证零速送达，接收端须具备独立超时停车与停机机制。该交互只通过模拟接收端测试。

## 三种连接的说明

**rosbridge**（`rosbridge_server`）在 WebSocket 上传输 JSON。订阅格式为 `{"op":"subscribe","topic":"…"}`；JSON 模式下消息以 base64 编码到达，二进制模式下为 CBOR。

**Foxglove Bridge**（`foxglove_bridge`）使用 Foxglove WebSocket 协议。建立连接后，服务器会通告它的通道及其 schema 定义；查看器请求需要的通道，并用通告的定义解码消息载荷。

**XVP 实时流**是 traxis 自己的协议，定义见[格式规范](/zh/reference/format)。服务器发送与包相同的块，外加增量索引记录；查看器用读取包的同一套代码来读取它们，因此播放功能在实时数据上照常工作。仓库提供 `xvp-agent` 采集与转发工具。上述实时多媒体验证使用 Foxglove Bridge。

`rosbridge_server` 和 `foxglove_bridge` 都是独立的项目，运行方式见它们各自的文档。

## 混合内容

通过 `https://` 加载的页面无法打开 `ws://` 连接，浏览器会拦截它。如果查看器通过 HTTPS 提供，WebSocket 就必须用 `wss://`，通常需要在机器人或 ROS 主机前面架一层反向代理。

## 设备与录制

在 Linux 设备上安装 traxis Agent，加载 ROS 环境。以下示例通过本机端口连接开发工作台，管理令牌由你在终端中输入，至少 24 个字符。使用独立的高强度随机令牌，妥善保存。远端设备请通过 SSH 隧道或 HTTPS 代理连接。

```bash
source /opt/ros/humble/setup.bash
read -rs TRAXIS_AGENT_TOKEN
export TRAXIS_AGENT_TOKEN
traxis-agent manage --source ros2 --origin http://localhost:5183 -o ./captures
```

点击顶栏「设备录制」，填写 `http://127.0.0.1:9121` 和令牌。来源必须和工作台实际地址完全一致。可按名称搜索话题，未勾选时录制采集端允许的全部话题。设定分段大小与时间后点击「开始录制」。用「保存事件」保留前后各 30 秒的可用数据，预录受缓冲区限制。停止后在历史中打开或下载。断开连接不停止车端录制。令牌只在本次会话中使用。
