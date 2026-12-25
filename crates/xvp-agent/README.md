# traxis Agent

Linux 采集端由 Python 3.8+ 订阅进程和 Rust 写入器组成。DEB 安装到 `/opt/traxis-agent`，提供 `/usr/bin/traxis-agent`。解开 tar.gz 后在解包目录运行 `./traxis-agent`。不安装 ROS 也能用合成源测试。原生 ROS 需要加载对应环境和消息包，不能在同一个进程混用 ROS 1 和 ROS 2。

## 直接采集

```bash
traxis-agent record --source synthetic --seconds 5 -o ./synthetic
source /opt/ros/humble/setup.bash
traxis-agent record --source ros2 --topics /tf,/tf_static,/odom \
  --split-duration 10m --split-size 4GB --min-free 512MB -o ./captures
```

- ROS 2 使用 rclpy 的原始 CDR 订阅，`--qos auto` 对静态 TF 使用 reliable 和 transient local，对其他话题用 best effort。可设置 `--qos reliable` 或 `--qos best-effort` 以及 `--depth 50`。ROS 1 使用 rospy.AnyMsg，先加载对应的 setup.bash 并设置 ROS_MASTER_URI，再指定 `--source ros1`。
- 也可选 `--source foxglove --connect ws://127.0.0.1:8765` 或 `--source rosbridge --connect ws://127.0.0.1:9090`。需要 Python 包 `websockets>=12`，rosbridge 端需 rosapi。连接断开时自动重订阅。rosbridge 记录桥接 JSON，Foxglove 保留上游编码。
- `--all` 或省略话题时订阅全部。原生 ROS 和 rosbridge 以系统纳秒时间记录，Foxglove 使用桥接帧时间。缺少发布时间时用记录时间代替，适配器按话题计数生成序号。来源和策略写入 recording.json，原始载荷中的时间戳不变。
- `--pre 30s --post 30s --buffer-bytes 128MB` 控制事件前后窗口与预录字节上限。用 `--trigger-topic /emergency` 按消息到达触发，JSON 话题可加 `--trigger-field state --trigger-value '"stop"'`。连续录制会另存事件。缓存不足、启动不久或提前停止会缩短窗口。分段按近似字节数及到达时间决定，单条大消息不拆分，时间回退会换段。队列超限或磁盘触及保留空间时停止并报错，不自动清理旧录制。
- 用 Ctrl+C 或 SIGTERM 正常结束。每段为独立的 XVP 目录包。异常中断后执行 `traxis-agent recover ./captures/原录制.xvp -o ./recovered.xvp`，只向新目录复制日志中完整、CRC 正确的块。用 `xvdata validate ./recovered.xvp` 复核。未刷盘的尾部无法恢复。

## 设备与录制

```bash
read -rs TRAXIS_AGENT_TOKEN
export TRAXIS_AGENT_TOKEN
traxis-agent manage --source ros2 --listen 127.0.0.1:9121 \
  --origin http://localhost:5183 --serve 127.0.0.1:9120 -o ./captures
```

管理令牌使用独立的随机字符串，至少 24 个字符。可用 `TRAXIS_READ_TOKEN` 设置不同的只读令牌。按工作台实际 Origin 重复传 `--origin`，例如 `http://127.0.0.1:5183`、`tauri://localhost` 或 `http://tauri.localhost`。跨机器使用 SSH 端口转发或 HTTPS 反向代理，不要暴露裸端口。可选 XVP/1 预览只绑定本机，浏览器检查来源，非浏览器连接须在可信主机内使用。分段后需要重新连接预览。

工作台顶栏打开「设备与录制」，连接 `http://127.0.0.1:9121`。可搜索、选择话题、开始、停止、手动分段、保存事件、回放和下载。设备页选择限制落盘范围，订阅范围由启动时的 `--topics` 决定。断开不会停录。历史只显示已封包的托管录制。下载时在采集目录按需缓存一份 .download 文件，请留足空间。大文件建议用 CLI 包的 `scripts/pull.py` 续传。

带 Bearer 令牌的 HTTP API 提供 GET /v1/status、GET /v1/history、POST /v1/control 和 GET 或 HEAD /v1/files/{id}/download。控制请求 JSON 的 action 可取 start、stop、split、trigger。start 可带 topics 数组、duration 秒数与 size 字节数。历史包支持按字节范围读取。

## 部署和验证

DEB 提供 traxis-agent.service，默认不启动。配置仅管理员可读的 `/etc/traxis-agent.env`，设置 ROS_DISTRO、TRAXIS_ORIGIN 和 TRAXIS_AGENT_TOKEN。服务使用动态用户，输出目录为 `/var/lib/traxis`。Docker 构建在源码根目录执行 `docker build -f packaging/agent.Dockerfile -t traxis-agent:local <包含解包后traxis-agent目录的路径>`，挂载 /data 并按照车端 DDS 配置选择网络。原生采集与容器需要单独验证设备权限和 ROS 发现。

兼容入口 `xvp-agent --connect ws://127.0.0.1:8765 --record ./new.xvp --serve 127.0.0.1:9120` 直接连接 Foxglove，不含管理端和分段。XVP/1 以增量索引日志和磁盘块提供回放。长期录制优先使用带分段的 traxis-agent。
