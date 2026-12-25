# ROS 兼容性测试套件

验证 traxis 的 ROS 支持（消息类型系统 / 数据源 / 渲染 / 实时 / 控制 / 性能）。

## 快速开始

```bash
# 1. 拉起 ROS 测试环境（Docker）
tests/ros/scripts/setup.sh            # ROS2 humble + rosbridge + foxglove_bridge
tests/ros/scripts/setup.sh --ros1     # 额外拉起 ROS1 noetic + rosbridge

# 2. 生成测试数据（bag / db3 / 实时话题）
tests/ros/scripts/gen_test_data.sh

# 3. 跑全部用例
tests/ros/scripts/run_all.sh

# 4. 清理
tests/ros/scripts/teardown.sh
```

## 环境组成

| 服务 | 端口 | 用途 |
|---|---|---|
| `ros2` | - | ROS2 humble 容器（`ros2 topic pub/echo`） |
| `rosbridge` | 9090 | rosbridge_websocket（JSON 协议） |
| `foxglove_bridge` | 8765 | Foxglove Bridge（MCAP 流） |
| `ros1` | 9091 | ROS1 noetic rosbridge（`--ros1` 时启动） |
| `xvp-agent` | 9100 | 我们的 XVP 流 agent（P3，见下） |

## 测试用例总览

共 **6 组 / 58 条**。每条用例标注：ID、覆盖点、前置、步骤、预期。

| 组 | 用例数 | 覆盖 |
|---|---|---|
| A 消息类型系统 | 12 | .msg 解析、CDR/ROS1 解码、边界 |
| B 数据源 | 10 | bag(v2.0/lz4/bz2)、db3、大文件 |
| C 标准消息渲染 | 16 | PointCloud2/LaserScan/Path/Marker/OccupancyGrid/TF/Image |
| D 格式转换 | 6 | bag/db3 → XVP 一致性与守恒 |
| E 实时连接 | 8 | rosbridge/Foxglove Bridge/XVP 流、重连、背压 |
| F 发布/服务/参数 | 6 | publish / call_service / set_param |

详见 `cases/` 目录（每组一个文件）。

## 测试数据

`scripts/gen_test_data.sh` 生成：

| 文件 | 内容 | 用途 |
|---|---|---|
| `fixtures/simple.bag` | ROS1：3 个 topic × 100 条 | B1-B4 |
| `fixtures/simple_lz4.bag` / `_bz2.bag` | 同上，不同压缩 | B2-B3 |
| `fixtures/simple.db3` | ROS2：同 3 topic | B5-B7 |
| `fixtures/all_types.db3` | 覆盖全部基础类型 + 嵌套 | A1-A12 |
| `fixtures/markers.db3` | MarkerArray 11 种类型 | C9-C11 |
| `fixtures/pointcloud.db3` | PointCloud2 10 万点（含 rgb/intensity） | C1-C4, G1 |
| `fixtures/large_pointcloud.db3` | 1000 万点 | G1 性能 |

> 大文件不入库（`.gitignore`），由脚本按需生成。

## Web 端样例（`apps/web/public/ros-samples/`）

入库的小包，供 Web 端 e2e 使用（CI 和别人 clone 后能直接跑）：

| 包 | 来源 | 内容 |
|---|---|---|
| `simple-ros1` | `fixtures/simple.bag` | ROS1：Int32、String、PoseStamped 各 100 条 |
| `simple-ros2` | `fixtures/simple.db3` | ROS2：Int32、String 各 100 条 |
| `misc-ros2` | `fixtures/misc.db3` | ROS2：LaserScan、Path、OccupancyGrid 各 1 条；TFMessage 2 条——`/tf`（map → base_link）与 `/tf_static`（base_link → laser），两个通道合起来是一棵完整的树 |
| `markers-ros2` | `fixtures/markers.db3` | ROS2：MarkerArray（11 种类型） |
| `images-ros2` | `fixtures/images.db3` | ROS2：`sensor_msgs/Image` 四幅 64×48（rgb8、bgr8、mono8、16UC1，像素是设计好的色块与渐变）与一幅 16×16 的 PNG `CompressedImage` |

由 fixtures 经 CLI 转换生成，重新生成：

```bash
bash tests/ros/scripts/gen_web_samples.sh
```

fixtures 不入库，所以这一步要在有素材的机器上做。这五个素材由 `scripts/gen_data.py` 生成（基于 rosbags，时间戳固定，产物可重现）：

```bash
python3 tests/ros/scripts/gen_data.py --skip-large
```
改动了转换器里与数值路径 / 摘要
预计算相关的逻辑后，应重新生成并一并提交。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `ROS_DISTRO` | `humble` | ROS2 发行版 |
| `ROSBRIDGE_PORT` | `9090` | rosbridge 端口 |
| `FOXGLOVE_PORT` | `8765` | foxglove_bridge 端口 |
| `APP_URL` | `http://localhost:5183` | Web 应用地址 |
| `SKIP_DOCKER` | `0` | 1 = 用已有 ROS 环境（不启容器） |

## 前置条件

- Docker + docker-compose（或本机 ROS 环境 + `SKIP_DOCKER=1`）
- Node 22 + pnpm（跑 e2e）
- 已构建 wasm：`cd apps/web && pnpm build:wasm`

## 用例执行矩阵

| 环境 | 可执行组 | 说明 |
|---|---|---|
| 仅 Node（无 Docker） | A 全量、C 部分（适配器单测） | 纯 Rust/TS 单测，无需 ROS |
| Docker ROS2 | A/B/C/D/E(rosbridge,XVP)/F | 完整 |
| Docker ROS2 + ROS1 | 全量 | 含 ROS1 bag |
| 真实机器人 | E/F 补充 | 端到端联调 |
