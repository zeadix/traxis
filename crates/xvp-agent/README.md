# traxis Agent

Linux 采集端由 Python 3.8+ 订阅进程和 Rust 写入器组成。DEB 安装到 `/opt/traxis-agent`，提供 `/usr/bin/traxis-agent`。解开 tar.gz 后在解包目录运行 `./traxis-agent`。不安装 ROS 也能用合成源测试。原生 ROS 需要加载对应环境和消息包，不能在同一个进程混用 ROS 1 和 ROS 2。

## 直接采集

```bash
traxis-agent record --source synthetic --seconds 5 -o ./synthetic
source /opt/ros/humble/setup.bash
traxis-agent record --source ros2 --topics /tf,/tf_static,/odom \
  --split-duration 10m --split-size 4GB --min-free 512MB -o ./captures
```

`traxis-agent record`、`traxis-agent manage` 和原生 `xvp-agent` 均可加 `--compression zstd`。默认 `--compression none`。启用时写入器复用 Zstandard 级别 1 的压缩器，按消息块独立处理。压缩后没有节省空间的块仍按原始字节保存，恢复命令自动识别两种块。这个选项不转码视频轨，也不更改图像分辨率或采集频率。建议用相同话题试录，比较磁盘用量、进程 CPU、队列峰值和丢弃计数后再决定是否启用。`xvdata convert` 的 `fast`、`balanced`、`compact` 仅用于离线转换。

- ROS 2 使用 rclpy 的原始 CDR 订阅，`--qos auto` 对静态 TF 使用 reliable 和 transient local，对其他话题用 best effort。可设置 `--qos reliable` 或 `--qos best-effort` 以及 `--depth 50`。ROS 1 使用 rospy.AnyMsg，先加载对应的 setup.bash 并设置 ROS_MASTER_URI，再指定 `--source ros1`。
- 也可选 `--source foxglove --connect ws://127.0.0.1:8765` 或 `--source rosbridge --connect ws://127.0.0.1:9090`。需要 Python 包 `websockets>=12`，rosbridge 端需 rosapi。连接断开时自动重订阅。rosbridge 记录桥接 JSON，Foxglove 保留上游编码。
- `--all` 或省略话题时订阅全部。原生 ROS 和 rosbridge 以系统纳秒时间记录，Foxglove 使用桥接帧时间。缺少发布时间时用记录时间代替，适配器按话题计数生成序号。来源和策略写入 recording.json，原始载荷中的时间戳不变。
- `--pre 30s --post 30s --buffer-bytes 128MB` 控制事件前后窗口与预录字节上限。用 `--trigger-topic /emergency` 按消息到达触发，JSON 话题可加 `--trigger-field state --trigger-value '"stop"'`。连续录制会另存事件。缓存不足、启动不久或提前停止会缩短窗口。分段按近似字节数及到达时间决定，单条大消息不拆分。默认按原始记录时间在 20 ms 内重排，可用 `--reorder-ms 0..1000` 调整。超出窗口且无法按顺序追加的回拨会换段。每段首帧前复用已选择的 tf_static、camera_info 和 robot_description 话题最新可用消息，原始时间与附加快照单独记入 recording.json。队列超限或磁盘触及保留空间时停止并报错。默认保留所有分段。
- 用 Ctrl+C 或 SIGTERM 正常结束。每段为独立的 XVP 目录包。异常中断后执行 `traxis-agent recover ./captures/原录制.xvp -o ./recovered.xvp`，只向新目录复制日志中完整、CRC 正确的块。用 `xvdata validate ./recovered.xvp` 复核。未刷盘的尾部无法恢复。

### 自动封存独立文件

`record` 和 `manage` 支持可选的 `--archive DIR`，服务使用 `TRAXIS_ARCHIVE`。独立目录必须支持硬链接。每次换段、结束、暂停或保存事件后，单个后台线程按块复制已封存的下载视图。文件同步到磁盘后以原分段名原子发布，不覆盖同名文件。

```bash
traxis-agent record --source synthetic --seconds 5 --split-duration 2s -o ./captures --archive ./archives
traxis-agent archive ./captures/已完成分段.xvp -o ./archives
```

- 状态和估算中的 `storageRate` 按原分段及其副本估计总写入量。共用磁盘时，先扣除磁盘预留和待归档大小，再按双份写入折算时长。分盘时取两盘可录时长的较小值。待归档包括当前段已写入量和队列中的整段，在复制过程中按完整副本预留。估算不提前计入未来的回收空间。索引、文件系统开销与变码率会产生误差。归档盘不可用或速率未知时不显示预计时长。
- 源目录和独立文件默认全部保留。加 `--archive ./archives --keep-segments 8 --keep-archives 40` 可分别保留最近 8 个普通源分段与 40 个普通单文件。服务对应 `TRAXIS_KEEP_SEGMENTS` 与 `TRAXIS_KEEP_ARCHIVES`，各自设 0 关闭回收。**同时启用两项可能删除旧分段的最后一份副本**。请另行备份重要录制。
- 单文件仅在新文件成功封存后按顺序回收本进程创建的普通副本，不扫描或回收历史文件、事件、已修改或另建硬链接的文件。源分段在启用归档时也仅在归档成功后进入回收队列。状态提供 `removedArchives` 与 `protectedArchives`。
- `archived`、`archivePending`、`archiveFailed` 和 `archiveError` 报告进程累计完成数、待处理数、失败数和最近错误。任务队列最多等待 8 个分段。队列满、目标卷触及保留空间或源文件发生变化时保留原目录并报错，退出状态非零。正常停服等待队列结束。
- 意外掉电后，未封存的源目录先执行下文的恢复流程。已有完整源目录可用上面的 `archive` 命令重新封存。崩溃遗留的 `.sealing-*.partial` 不是可交付文件。下载始终使用源目录的同一视图，Range 请求支持 `If-Match` 和 `If-Range`。版本不匹配时前者返回 412，后者返回 200 全量，避免新旧内容拼接。

### 循环录制与意外中断

长时间挂机时可显式启用 `--keep-segments N`。例如每 10 分钟或 4 GB 分段，保留当前进程最近 36 个已封存的普通分段。

```bash
traxis-agent record --source ros2 --split-duration 10m --split-size 4GB \
  --keep-segments 36 --min-free 2GB -o ./captures
```

- **此选项会删除当前进程创建的旧分段**。默认值 0 不执行回收。正在写的分段另计。管理服务进程跨多次开始和停止共用保留队列。
- 上一次运行留下的录制、事件包、正在通过本服务响应下载请求的包、内容或目录结构发生变化的包不会被回收。跳过的包不再重试。跨请求暂停下载和逐块回放不长期占用保护，请提前复制要保留的录制。
- 分段上限无法替代磁盘配额。请为正在写的分段、事件副本、编码器缓存、索引及受保护文件预留空间。磁盘不足时管理服务默认停录，释放空间后需手动开始。可显式启用下文的空间恢复。
- 管理服务启动时统计目录中有日志和数据块但尚未完整封包的托管录制。先停止所有写入者，再用以下命令批量恢复到**源目录外的全新目录**。程序不改写源文件，也不会跟随指向录制的符号链接。

```bash
traxis-agent recover-all ./captures -o ./recovered
```

恢复使用 Rust 写入器按日志和 CRC 校验完整块。每项输出一行 JSON。部分失败时保留成功项，命令返回非零。丢失的录制策略和事件标签无法从日志还原，元数据标记为 `recovered`，请结合报告逐项复核。使用 `xvdata validate` 检查后，可将恢复目录交给一个新的管理服务浏览。单独指定文件仍使用 `recover`。

## 设备与录制

```bash
read -rs TRAXIS_AGENT_TOKEN
export TRAXIS_AGENT_TOKEN
traxis-agent manage --source ros2 --listen 127.0.0.1:9121 \
  --origin http://localhost:5183 --serve 127.0.0.1:9120 -o ./captures
```

管理令牌使用独立的随机字符串，至少 24 个字符。可用 `TRAXIS_READ_TOKEN` 设置不同的只读令牌。按工作台实际 Origin 重复传 `--origin`，例如 `http://127.0.0.1:5183`、`tauri://localhost` 或 `http://tauri.localhost`。跨机器使用 SSH 端口转发或 HTTPS 反向代理，不要暴露裸端口。可选 XVP/1 预览只绑定本机，浏览器检查来源，非浏览器连接须在可信主机内使用。工作台会在分段后自动重连，使用新分段的通道和索引。新块到达前保留上一段的画面，重连间隔和等待新段首块期间不显示新数据。

工作台顶栏打开「设备与录制」，连接 `http://127.0.0.1:9121`。可搜索、选择话题、开始、停止、手动分段、保存事件、回放和下载。设备页选择在入队前过滤，订阅范围由启动时的 `--topics` 决定。status 区分收到、过滤、选中、丢弃和已确认持久化的常规录制条数。事件副本与静态快照不计入 committed。remainingSeconds 优先基于近 15 秒的实际写入速率 writeRate 估算，在测量不足时使用策略估算，未知时返回 null。计算已扣除 minFree，额外备份空间需另行预留。断开不会停录。历史只显示已封包的托管录制。首次下载按块读取各文件并计算 CRC，使用目录映射生成支持 Range 的单文件视图。后续请求可复用同一版本的校验摘要，设备端不再额外写入一份整包。下载按 ETag、总长度和起始偏移确认版本。桌面端流式写入同目录临时文件，完成后以硬链接发布，选择支持硬链接的卷和全新的 .xvp 文件名。浏览器缺少流式文件 API 时限制在 128 MiB 以内。应用内中断最多自动续传两次。跨进程续传可使用 CLI 包的 `scripts/pull.py`，保留同名分片及版本记录，版本已变化时请另选新路径。

带 Bearer 令牌的 HTTP API 提供 GET /v1/status、GET /v1/history、POST /v1/control 和 GET 或 HEAD /v1/files/{id}/download。控制请求 JSON 的 action 可取 start、pause、resume、stop、split、trigger、estimate、retune。start 可带 topics 数组、duration 秒数、reserve 预留字节数与 size 字节数。历史包支持按字节范围读取。

普通录制期间可在设备中心暂停和继续。暂停先封存分段，保留选题与相机策略，清空事件前窗。暂停期间继续统计输入速率，不写入新消息。恢复前会复查磁盘，在下一条消息到达时新建分段。保存事件过程中不能暂停，暂停期间不能触发事件或手动分段。

状态中的 `active` 在暂停时仍为真，`paused` 表示暂停，`recordingSeconds` 为扣除暂停的录制秒数，重新连接后可继续显示。`segments` 为本次普通录制已封存的分段数。`queuedPeak` 和 `queueLimit` 分别为进程采集队列峰值和上限，单位为字节。`removedSegments`、`protectedSegments` 分别统计进程累计回收和跳过回收的数量，`interruptedAtStartup` 为启动时发现的中断数量。每个普通分段的 `recording.json` 记录结束原因和各话题选中数、原始输入字节数及成功写入计数。最后一项按原始输入消息计数，不重复计算派生副本。

空闲时发送 trigger 可用 topics 选择独立事件的范围。选中的话题同时约束事件前窗、静态快照和事后采样。选中内容没有缓存时返回错误，不自动录入其他话题。连续录制期间，事件范围不能超出已选话题。空列表在空闲时表示所有订阅话题，录制时沿用当前范围。重复触发只能延长当前事件，不可改变选择。status 中的 selectedTopics 和 eventTopics 分别列出当前采集和事件范围。recording.json 中记录选择范围、静态快照、实际前后窗、触发次数和结束原因。

### 任务模板、话题切换与自动恢复

- 「设备服务策略」显示采集端约束。新模板锁定策略快照，包括 ROS 2 默认和按话题的 QoS、动态订阅、自动恢复余量、最低预留、压缩、归档开关与两类保留数量。服务端可通过 `TRAXIS_QOS`、`TRAXIS_DEPTH` 与 `TRAXIS_TOPIC_QOS` 配置 QoS。模板不包含设备文件路径。载入时检查策略标识，估算、开始、换段时代理复核 `policyId`。策略不符时需核对设备并另存模板，不能通过控制接口更改服务权限或保留规则。
- 在工作台连接新版设备后，展开「录制任务模板」保存或载入最多 64 个具名本地配置。包含数据源类型、话题及消息类型、相机策略、分段秒数、大小和磁盘预留空间。不含地址与令牌。载入时核对来源和已选话题，空选择仍代表所有允许的话题。开始录制前请检查设备、分辨率与编码器。
- 管理 API 的 `start` 和 `estimate` 可传 `reserve` 字节数。取任务值与 `--min-free` 的较高者。管理模式可指定 `--resume-free 1GB`，当磁盘触及下限时封存普通分段并暂停，待剩余空间高于下限加 1 GiB 时恢复原任务并换段。暂停期间不写盘。默认关闭，手动暂停、停止和事件录制不会自动恢复。
- 录制中打开「相机策略」→「调整相机策略」，修改编码、最大尺寸、帧率、码率或质量后先估算，再点「换段并应用」。例如 `{"action":"retune","topics":["/cam"],"cameras":{"/cam":{"codec":"h264","width":1280,"height":720,"bitrate":2000}}}`。这里的 `cameras` 是完整替换，传空对象可恢复原样。校验拒绝时原段继续录制。有效策略变化将封存旧编码器剩余帧，标注 `cameraPoliciesChanged`，后续帧进入新段。与调整话题一样会重置事件预录窗口。
- 录制中「调整录制话题」编辑选择，再点「换段并应用」。对应 `{"action":"retune","topics":["/odom"]}`。按命令队列边界执行，清空事件预录窗口，保留已有相机策略。仅能选择设备已发现且被 `--topics` 允许的话题。暂停、事件采集期间拒绝变更。
- 默认只调整录入过滤。在 `manage` 加 `--dynamic-subscriptions` 后，ROS 和桥接会释放未选订阅，切换时重新订阅，停止后恢复发现。订阅切换可能错过切换期间的原始消息。需要低延迟切换的设备可保留默认模式。
- ROS 2 可用 `--topic-qos qos.json` 指定完整话题名的覆盖规则。支持 `reliability`（auto、best-effort、reliable）、`durability`（auto、volatile、transient-local）、`depth`（1 至 65536）。未指定字段沿用全局配置。分段元数据记录有效策略，实际匹配取决于发布端设置。

```json
{
  "/odom": {"depth": 50, "reliability": "reliable"},
  "/front/image_raw": {"depth": 4, "reliability": "best-effort", "durability": "volatile"}
}
```

服务配置对应 `TRAXIS_TOPIC_QOS`、`TRAXIS_DYNAMIC_SUBSCRIPTIONS=1` 和 `TRAXIS_RESUME_FREE`。

## 相机录制策略

默认保留收到的消息，不修改相机参数，也不需要 FFmpeg。上游已有符合要求的压缩话题时可直接选择它。需要从原始像素缩放或编码时，在采集设备安装 FFmpeg，重新编码 JPEG 来源额外需要 Python Pillow。ROS 1、ROS 2 的 Image 与 CompressedImage，以及 Foxglove protobuf 的 RawImage、CompressedImage 可按话题配置。RGB、BGR、RGBA、BGRA、常见 YUV 和 JPEG 支持处理。深度、掩码、热成像、未识别格式保留原始数据。单色或其他定量测量数据请保持原始模式，按话题名称识别用途存在局限。

在设备中心检查当前编码器，或用 `traxis-agent record --source ros2 --camera-policy cameras.json -o ./captures`。策略文件是以话题为键的 JSON 对象。管理 API 的 start、estimate 均可带同结构的 cameras 对象。未指定话题保持原样。

```json
{
  "/front/image_raw": {"codec":"h264","width":1280,"height":720,"fps":15,"bitrate":2000,"gop":1,"encoder":"auto"},
  "/left/image_raw": {"codec":"jpeg","quality":88,"width":960,"keepOriginal":true},
  "/rear/image_raw": {"codec":"hevc","encoder":"libx265","crf":24}
}
```

- codec 取 raw、jpeg、h264、hevc。raw 忽略压缩设置，拒绝降帧或改尺寸。width、height 是按比例缩小的偶数输出边界，0 表示无限制。fps 是按原始记录时间选帧的上限，0 表示保留全部。JPEG 的 quality 为 1–100。视频 bitrate 单位 kbps，默认 4000。软件视频编码也可选 crf 0–51，与 bitrate 互斥。gop 以秒指定目标关键帧间隔，按编码器启动时估计的输入帧率及上限折算，索引记录实际帧时间。
- 每路相机使用独立的长驻 FFmpeg 进程和串行任务队列。auto 优先采用本机实际通过低延时试编码的硬件后端，再选择软件。小图探测不能保证设备原始尺寸、多路并发或长时运行可用。编码失败时报告故障，避免把无法确认的输出标为成功。分辨率或编码变化触发换段。视频分 GOP 持久化，只承诺已提交数据可恢复。分段尺寸和容量为估值，未封口 GOP 与在途任务可能使文件超出目标。
- 处理后使用原话题名。keepOriginal 额外保留原消息，此时派生图像或视频使用原话题加 `/traxis`。转码不是无损归档。视频帧表使用记录时刻，不能从中还原原始消息头、序号和发布时间。事件另存原始数据，未压缩的原始图像仍消耗通信和预录内存。bufferSeconds 是现有预录覆盖时长，实际事件范围在 recording.json 中记录。队列达到容量限制会停止并报告错误。
- 同时选择标定话题时保留原始标定。ROS CameraInfo 和支持的 Foxglove CameraCalibration 必须与图像 frame_id、尺寸唯一匹配。无裁剪或分箱的标定可派生到输出话题加 `/traxis_camera_info`，同步缩放 K、P，保留 D、R。缺失、含糊或无法解析时不猜测外参和标定。
- status 的 encoders 是本机探测结果，cameraPolicies 为当前应用策略。topics 中 encoded、skipped、dropped 分别是编码帧数、主动限帧数和异常丢失数。encoderQueued 表示编码队列当前占用字节，encoderWaits 为因预算等待的次数。图像输入速率与编码输出速率需区分。JPEG 和 CRF 在未测试前无法准确估算体积。

## 部署和验证

DEB 提供 `traxis-agent.service`，安装后默认不启动。使用动态用户与私有状态目录 `/var/lib/traxis`。用 `sudoedit /etc/traxis-agent.env` 配置仅管理员可读的环境文件，使用 `sudo chmod 600 /etc/traxis-agent.env` 限制权限。以下为无需 ROS 的本地试录配置。启动前替换示意令牌，例如用 `openssl rand -hex 32` 生成独立随机值。

```ini
TRAXIS_SOURCE=synthetic
TRAXIS_MODE=manage
TRAXIS_ORIGIN=http://localhost:5183
TRAXIS_AGENT_TOKEN=REPLACE_ME
TRAXIS_COMPRESSION=zstd
TRAXIS_SPLIT_DURATION=10m
TRAXIS_SPLIT_SIZE=4GB
TRAXIS_MIN_FREE=512MB
TRAXIS_KEEP_SEGMENTS=0
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now traxis-agent.service
sudo systemctl status traxis-agent.service
```

- `TRAXIS_SOURCE` 默认为 ros2，使用 ros1 或 ros2 时设置 `ROS_DISTRO`，例如 humble。使用 rosbridge 或 foxglove 时设置 `TRAXIS_CONNECT`。可用 `TRAXIS_TOPICS=/tf,/odom` 限定订阅范围。
- `TRAXIS_MODE=manage` 默认仅在本机 9121 端口接受工作台指令，预览端口为 9120。`TRAXIS_MODE=record` 随服务启动自动录制，不提供管理接口，允许设置 `TRAXIS_CAMERA_POLICY` 指向动态用户可读的策略文件。
- 支持 `TRAXIS_QUEUE_BYTES`、`TRAXIS_BUFFER_BYTES`、`TRAXIS_PRE`、`TRAXIS_POST` 和 `TRAXIS_TRIGGER_TOPIC`。配置变更后重启服务生效，重启会结束当前录制。订阅权限、硬件编码和 DDS 发现仍需在目标设备上验证。

兼容入口 `xvp-agent --connect ws://127.0.0.1:8765 --record ./new.xvp --serve 127.0.0.1:9120` 直接连接 Foxglove，不含管理端和分段。XVP/1 以增量索引日志和磁盘块提供回放。长期录制优先使用带分段的 traxis-agent。

## 合成录制验收

在 Linux 软件仓库根目录执行。请预先安装 FFmpeg，确认测试卷有足够空间。脚本按实际时间生成独立的 ROS 1 图像消息和状态消息，不接入真实车辆。默认使用四路 1280×720、15 Hz、每路 H.264 目标码率 2 Mbps。指定 --encoder 可强制某个已通过低延时探测的编码器，--max-width 可测试缩放。

```bash
cargo build --release --locked -p xv-cli -p xvp-agent
export TRAXIS_WRITER="$PWD/target/release/xvp-agent"
export TRAXIS_CLI="$PWD/target/release/xvdata"
python3 tests/ros/test-agent-recorder.py
# 另行启动本机工作台后可验证录制任务与预览重连
XV_BASE=http://127.0.0.1:5183 node tests/ros/test-agent-tasks.mjs
python3 tests/ros/soak-camera-recorder.py --duration 10s --split 3s
python3 tests/ros/soak-camera-recorder.py --duration 2h --split 60s --scratch /var/tmp
python3 tests/ros/soak-camera-recorder.py --duration 8h --split 60s --scratch /var/tmp
```

测试完整走过合成数据源、摄取队列、编码、分段写盘与 CLI 校验。每段核对块 CRC，总消息量和各路实际编码数须与输入一致。临时文件只在指定的仓库外卷创建，测试结束自动清理。8 小时默认视频目标约 28.8 GB，另需预留码率波动、索引和系统磁盘余量。原图模式需要更大空间。标准错误按间隔输出占用与队列，标准输出给出汇总 JSON。进程树 RSS 含重复的共享页。CPU 包括测试图生成。各路复用相同测试图，输入调度延迟不等同于上屏延迟。该测试不验证 DDS、驱动、真实负载或硬件掉电。
