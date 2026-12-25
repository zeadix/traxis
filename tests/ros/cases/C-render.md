# C 组：标准消息渲染（16 条）

被测：`apps/web/src/ros/adapters.ts` + `Scene3DPanel` ROS 路径
执行：`node e2e/ros-support.mjs` + 手动

| ID | 用例 | 输入 | 预期 |
|---|---|---|---|
| C1 | PointCloud2 基础 | x,y,z float32 | 点数正确；坐标按 pose 平移 |
| C2 | PointCloud2 颜色 | rgb packed uint32 | 按 b,g,r,a 字节序解析 |
| C3 | PointCloud2 字段类型 | intensity float64 / uint16 等 | 各 NumericType 正确读取 |
| C4 | PointCloud2 缺字段 | 只有 x,y | 报错「缺少 x/y/z」（不崩溃） |
| C5 | LaserScan 极坐标 | angle_min/max/inc + ranges | 极坐标→笛卡尔正确 |
| C6 | LaserScan 范围过滤 | range_min=0.1, range_max=30 | 越界/inf 点被过滤 |
| C7 | Path 折线 | 3 个 PoseStamped | 1 条折线 + 3 点 + 终点序号文字 |
| C8 | PoseArray | N 个 pose | 每点朝向短线（按 yaw） |
| C9 | Marker 单类型 | ARROW/CUBE/SPHERE/CYLINDER | 对应图元（尺寸/颜色/位姿正确） |
| C10 | Marker 线/点/文字 | LINE_STRIP/LINE_LIST/POINTS/TEXT | 对应图元 |
| C11 | MarkerArray 删除 | action=DELETE | 该 marker 不渲染 |
| C12 | OccupancyGrid | 16×16 含 -1 | 未知格跳过；占用→灰度；上限抽稀 |
| C13 | TFMessage | map→base_link | 生成 TF 边（parent/child/translation/rotation） |
| C14 | Image / CompressedImage | jpeg 字节 | 图像面板渲染 |
| C15 | CameraInfo 投影 | 内参 + 3D 点 | 投影到图像像素（误差 < 0.5px） |
| C16 | 多消息合成 | 5 类消息同场景 | 统计栏 `ROS <类型> · 线/盒/球/柱/文字` 正确 |

## 验收标准

- 每条消息类型都能在 3D/图像面板中**可见**
- 统计栏数字与输入一致
- 零 console 错误
