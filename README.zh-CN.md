<h1 align="center">
  <a href="https://traxis.zeadix.com/zh/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="apps/web/src/brand/traxis-dark.svg">
      <img src="apps/web/src/brand/traxis-light.svg" width="244" alt="traxis">
    </picture>
  </a>
</h1>

[English](README.md)　·　**简体中文**　·　[Deutsch](README.de.md)　·　[日本語](README.ja.md)

**多源数据，一条时间轴。** traxis 是面向车辆、机器人、飞行器和船舶的开源数据可视化工具。同步回放多路相机、3D 点云和控制信号，逐帧追查异常。

[MIT 开源，免费商用](LICENSE)　·　Windows / Linux / macOS (Intel x64)

## [下载桌面版](https://traxis.zeadix.com/zh/download/)

**安装包与免安装版**

| Windows x64 / ARM64 | macOS Intel x64 | Linux x64 / ARM64 |
| --- | --- | --- |
| EXE · MSI (x64) · ZIP | DMG · ZIP | DEB · RPM · AppImage |

从 0.3.4 起，macOS 安装包、免安装包和更新仅面向 Intel Mac。Apple 芯片原生版和 Universal 版停止发布。使用 Apple 芯片的用户可以[在线体验](https://traxis.zeadix.com/app/?lang=zh)。

从启动页打开「多相机行车」，拖到第 14 秒，点击前视相机里的行人框，在点云里查看同一目标。

**[官网首页](https://traxis.zeadix.com/zh/)**　·　[在线体验](https://traxis.zeadix.com/app/?lang=zh&sample=fusion)　·　[全部示例](https://traxis.zeadix.com/zh/examples/)　·　[下载客户端](https://traxis.zeadix.com/zh/download/)　·　[使用教程](https://traxis.zeadix.com/docs/zh/guide/learn.html)　·　[English docs](https://traxis.zeadix.com/docs/guide/learn.html)

[![多相机行车第 14 秒，左侧为功能面板和 3D 街景点云，右侧为四路相机、方向盘和车速曲线](docs/images/projects/fusion.webp)](https://traxis.zeadix.com/app/?sample=fusion&t=14&lang=zh&skin=cloud&theme=light)

[智能驾驶与泊车](#智能驾驶与泊车) · [四款浅色主题](#四款浅色主题)　·　[项目图集](#项目图集)　·　[产品亮点](#产品亮点)　·　[本地运行](#本地开发)　·　[打包](#构建与打包)　·　[导航](#快速导航)

## 0.3.4 · 智能驾驶与泊车复盘

打开[人工接管的第 16 秒](https://traxis.zeadix.com/app/?sample=takeover&t=16&lang=zh)。系统在第 13 秒请求接管，驾驶员在第 16 秒转动方向盘，第 19 秒踩下制动踏板。点击转向接管事件旁的回放按钮，查看事件前后各 5 秒，再按事件类型筛选并导出 JSON。

- **五个 3D 工程**　APA 自动泊车、HAVP 记忆泊车、高速 NOA、城市智驾和人工接管各有两套布局、三个关键时刻。两套布局都能对照 3D 场景、驾驶模式和方向盘转角。
- **复用信号映射**　按消息类型区分 Autoware、Apollo 和自定义报告。字段路径和枚举映射随布局保存，也可应用到当前工作区的其他智驾面板，或导出 JSON 共享。
- **对照设备仪表**　行车时看方向盘，机器人运动时看关节和足端接触，飞行时对照遥控输入与姿态，航行时比较舵角和左右推进器转速。
- **从左侧添加面板**　示例默认选中「功能面板」，旁边是「话题」和「布局」。进入空工作区时，功能面板和布局列表同时展开。

[从一次录制到一份复盘报告 ↗](https://traxis.zeadix.com/docs/zh/guide/toolchain.html) · [CLI](docs-site/reference/cli/index.md) · [Python SDK](crates/xvdata-py/README.md)

## 四款浅色主题

工程截图统一使用英文界面。点击图片，以中文界面打开对应的示例、主题、布局和时刻。用鼠标滚轮拉近 3D 视角，或点击「原图」查看细节。

| 自动驾驶 · 转向与变道 | 四足机器人 · 步态与落点 |
| --- | --- |
| [![浅色 Cockpit 自动驾驶工作台，车辆向左转弯，方向盘、四轮状态和转向跟踪曲线同步显示](docs/images/projects/steering-light.webp)](https://traxis.zeadix.com/app/?sample=steering&t=11.95&lang=zh&skin=cockpit&theme=light) | [![素纸浅色主题，四足机器人右后足高亮，旁边显示落足位置、支撑区域、步态时序和关节表](docs/images/projects/quadruped-light.webp)](https://traxis.zeadix.com/app/?sample=quadruped&t=12.08&lang=zh&skin=paper&theme=light&layout=demo:quadruped:1) |
| Cockpit · 11.95 秒 · [原图](docs/images/projects/steering-light.webp) | 素纸 · 12.08 秒 · [原图](docs/images/projects/quadruped-light.webp) |

| 无人机巡检 · 返航 | 六轴机械臂 · 关节联动 |
| --- | --- |
| [![云屿浅色主题，四旋翼无人机返航时的 3D 视场、飞行仪表、高度剖面和云台角度](docs/images/projects/quad-flight-light.webp)](https://traxis.zeadix.com/app/?sample=quad-flight&t=24&lang=zh&skin=cloud&theme=light) | [![浅色 Studio 六轴运动对照布局，机械臂在 3D 中联动，右侧显示关节角度曲线和末端六维力](docs/images/projects/force-light.webp)](https://traxis.zeadix.com/app/?sample=force&t=12.48&lang=zh&skin=studio&theme=light&layout=demo:force:1) |
| 云屿 · 24 秒 · [原图](docs/images/projects/quad-flight-light.webp) | Studio · 12.48 秒 · [原图](docs/images/projects/force-light.webp) |

## 产品亮点

- **在线回放大文件**　把 XVP 放在支持字节范围请求的 HTTP 服务上。拖动播放头时，工作台按时间索引优先读取目标数据块和视频帧组，再预取后续内容。[查看读取过程](https://traxis.zeadix.com/zh/#featured) · [回放与渲染测试](https://traxis.zeadix.com/zh/performance/)
- **从画面追到信号**　把本地 MCAP 拖入工作台，在同一时刻对照相机投影、3D 目标和原始消息。选中曲线上的异常区间，循环回放前后几秒。[相机墙](https://traxis.zeadix.com/docs/zh/guide/panels/wall.html) · [信号分析](https://traxis.zeadix.com/docs/zh/guide/panels/signals.html)
- **按任务搭工作台**　拖动窗口分屏或合并成标签，按话题自动布局，导出 JSON 与同事共享。四款皮肤均支持明暗切换，界面可选中、英、德、法、日五种语言。[试排布局](https://traxis.zeadix.com/zh/#workspace) · [71 套布局模板](https://traxis.zeadix.com/zh/templates/)
- **远程控制设备录制**　在 Linux 设备上用 `traxis-agent` 采集 ROS 1、ROS 2、Foxglove WebSocket 或 rosbridge 数据，在工作台控制录制、分卷和下载。已有 MCAP 可批量转换为 XVP。[设备录制与转换](https://traxis.zeadix.com/docs/zh/guide/toolchain.html)
- **接入自己的工具**　用扩展 API v3 添加业务面板、独立窗口和菜单命令。已有网页也能嵌入查看器。[开发扩展](https://traxis.zeadix.com/docs/zh/guide/extend.html) · [嵌入查看器](https://traxis.zeadix.com/docs/zh/guide/embed.html)

### 在 3D 面板替换模型

打开「城市紧急制动」示例，点击 3D 面板的立方体按钮「模型与设备」，在「内置模型」里搜索 SUV。拖动预览旋转，点「应用」只替换车辆，街景和播放位置保持不变。选「自动」并应用可恢复默认显示。

- 主设备可用录制中的模型、15 款内置模型、已安装的扩展包或本地 GLB，也可隐藏。「添加设备」可绑定 TF 坐标系或位姿话题。只想替换一件物体时，选择「场景实体」并指定话题、实体 ID 和从 0 开始的模型序号。
- 在模型选择器或「工具 → 扩展」安装 11 个可选资源包，共有 12 款扩展造型。包内不执行脚本，安装后离线可用。布局保存包版本、尺寸、偏移、角度、外观和关节映射。缺少资源或关节不匹配时面板会提示，静态示意需手动开启。
- 本地 GLB 默认仅在本次会话中使用。可选择在本机保留副本，重开时按摘要核验，也可在模型库移除。导入器支持自包含静态三角网格和基础材质色，上限 32 MiB、12 万个三角形。带关节的机器人可在自动模式加载 URDF 及配套网格，绑定关节反馈。

### 城市点云 · 从整条街到一辆车

[![深色 Cockpit 工作台按反射强度显示城市激光雷达点云，街道中可见车辆、建筑轮廓和路面标线](docs/images/projects/lidar.webp)](https://traxis.zeadix.com/app/?sample=lidar&t=3&lang=zh&skin=cockpit&theme=dark)

[打开第 3 秒的街景](https://traxis.zeadix.com/zh/examples/#example-lidar)，在「示例布局」里从「反射强度」切到「高度剖析」，用测距工具检查车距。这段合成街景以 10 Hz 生成，每帧约 23 万至 29 万个输入点。3D 视图优先使用 WebGPU，可回退到 WebGL2 和 Canvas 2D。[3D 操作教程](https://traxis.zeadix.com/docs/zh/guide/panels/scene3d.html) · [数据与渲染说明](#城市激光雷达点云)

## 项目图集

本页可点击回放的 **42 张英文界面截图**来自 **34 个合成工程**，按项目类型分为 7 组。

点击截图打开示例，点击「原图」放大查看。图注中的面板名称可直接打开对应的操作教程。

[多传感器与 ROS](#多传感器与-ros) · [汽车、摩托车与能源](#汽车摩托车与能源) · [机械臂、抓取与触觉](#机械臂抓取与触觉) · [足式与人形机器人](#足式与人形机器人) · [移动底盘与载荷](#移动底盘与载荷) · [飞行器与飞控](#飞行器与飞控) · [航海与声呐](#航海与声呐)

### 多传感器与 ROS

| 自动驾驶会车 · 24 s · [原图](docs/images/projects/fusion-alt.webp) | 点云高度剖析 · 14 s · [原图](docs/images/projects/lidar-alt.webp) |
| --- | --- |
| [![前视相机用绿色投影框标出对向公交车，左侧点云呈现同一辆车，右下显示车速](docs/images/projects/fusion-alt.webp)](https://traxis.zeadix.com/app/?sample=fusion&lang=zh&skin=studio&theme=light&t=24&layout=demo:fusion:1) | [![路面、行人和街边建筑按高度分层着色，下方车速曲线指向停车时刻](docs/images/projects/lidar-alt.webp)](https://traxis.zeadix.com/app/?sample=lidar&lang=zh&skin=cloud&theme=light&t=14&layout=demo:lidar:1) |
| 在[图像](https://traxis.zeadix.com/docs/zh/guide/panels/image.html)上找到对向公交车，再回看点云里的位置。 | 在[3D 场景](https://traxis.zeadix.com/docs/zh/guide/panels/scene3d.html)按高度着色，分辨路面、车辆和楼体。 |

| ROS 2 激光扫描 · 快照 · [原图](docs/images/projects/misc-ros2.webp) | 移动机器人导航 · 8 s · [原图](docs/images/projects/amr.webp) |
| --- | --- |
| [![激光扫描、话题关系与原始消息并排显示，可核对 LaserScan、Path 和 TF 的消息类型](docs/images/projects/misc-ros2.webp)](https://traxis.zeadix.com/app/?sample=misc-ros2&lang=zh&skin=studio&theme=light&panel=topicGraph) | [![室内移动机器人的三维路线、占据栅格、规划路径、里程计曲线和车载相机](docs/images/projects/amr.webp)](https://traxis.zeadix.com/app/?sample=amr&lang=zh&skin=studio&theme=light&t=8) |
| 从[话题关系](https://traxis.zeadix.com/docs/zh/guide/panels/topicGraph.html)查到激光扫描的消息类型，核对[原始消息](https://traxis.zeadix.com/docs/zh/guide/panels/raw.html)。 | 用[机器人导航](https://traxis.zeadix.com/docs/zh/guide/panels/navigation.html)对照代价地图和规划路径，查看绕障过程。 |

### 汽车、摩托车与能源

| APA 自动泊车 | HAVP 记忆泊车 |
| --- | --- |
| [![APA 自动泊车 · 17.5 s](docs/images/projects/apa.webp)](https://traxis.zeadix.com/app/?sample=apa&lang=zh&skin=studio&theme=light&t=17.5) | [![HAVP 记忆泊车 · 22 s](docs/images/projects/havp.webp)](https://traxis.zeadix.com/app/?sample=havp&lang=zh&skin=cloud&theme=dark&t=22) |
| 17.5 s · 找到让泊车进度停在 42% 的障碍物。 [智能泊车](https://traxis.zeadix.com/docs/zh/guide/panels/driveParking.html) · [原图](docs/images/projects/apa.webp) | 22 s · 核对倒车时谁在控制转向和车速。 [驾驶模式](https://traxis.zeadix.com/docs/zh/guide/panels/driveMode.html) · [原图](docs/images/projects/havp.webp) |

| 高速 NOA | 城市智驾 |
| --- | --- |
| [![高速 NOA · 10.5 s](docs/images/projects/highway-noa.webp)](https://traxis.zeadix.com/app/?sample=highway-noa&lang=zh&skin=cockpit&theme=dark&t=10.5) | [![城市智驾 · 13 s](docs/images/projects/urban-noa.webp)](https://traxis.zeadix.com/app/?sample=urban-noa&lang=zh&skin=paper&theme=light&t=13) |
| 10.5 s · 对照 3D 车辆和自动变道（ALC）状态。 [智驾功能](https://traxis.zeadix.com/docs/zh/guide/panels/driveFunctions.html) · [原图](docs/images/projects/highway-noa.webp) | 13 s · 回看第 11 秒的预警和第 12 秒的制动。 [驾驶模式时间轴](https://traxis.zeadix.com/docs/zh/guide/panels/driveTimeline.html) · [原图](docs/images/projects/urban-noa.webp) |

| 人工接管 | 车队 GPS 定位恢复 |
| --- | --- |
| [![人工接管 · 16 s](docs/images/projects/takeover.webp)](https://traxis.zeadix.com/app/?sample=takeover&lang=zh&skin=studio&theme=light&t=16) | [![车队 GPS 定位恢复 · 23 s](docs/images/projects/gps-recovery.webp)](https://traxis.zeadix.com/app/?sample=gps-recovery&lang=zh&skin=cloud&theme=dark&t=23) |
| 16 s · 核对接管请求与转向干预相隔多久。 [接管与异常事件](https://traxis.zeadix.com/docs/zh/guide/panels/driveEvents.html) · [原图](docs/images/projects/takeover.webp) | 23 s · 对照转向动作和恢复后的 GPS 轨迹。 [地图](https://traxis.zeadix.com/docs/zh/guide/panels/map.html) · [原图](docs/images/projects/gps-recovery.webp) |

| 城市紧急制动 · 19.6 s · [原图](docs/images/projects/aeb.webp) | 摩托车弯道骑行 · 11.95 s · [原图](docs/images/projects/motorcycle.webp) |
| --- | --- |
| [![前车距离、驾驶舱踏板、制动响应曲线和 AEB 状态](docs/images/projects/aeb.webp)](https://traxis.zeadix.com/app/?sample=aeb&t=19.6&lang=zh&skin=cockpit&theme=dark) | [![弯道上的摩托车、车把仪表与前后轮状态](docs/images/projects/motorcycle.webp)](https://traxis.zeadix.com/app/?sample=motorcycle&t=11.95&lang=zh&skin=cloud&theme=light) |
| 对照车距与踏板，检查[驾驶辅助](https://traxis.zeadix.com/docs/zh/guide/panels/demoAssist.html)中 AEB 的介入时刻。 | 在[驾驶舱](https://traxis.zeadix.com/docs/zh/guide/panels/demoCockpit.html)看车把转角，结合[车辆状态](https://traxis.zeadix.com/docs/zh/guide/panels/demoWheels.html)比较前后轮速。 |

| 制动能量回收 · 19.8 s · [原图](docs/images/projects/regen.webp) | CAN 总线解码 · 19.6 s · [原图](docs/images/projects/can.webp) |
| --- | --- |
| [![电池荷电状态、96 节电芯矩阵、电机和功率曲线](docs/images/projects/regen.webp)](https://traxis.zeadix.com/app/?sample=regen&t=19.8&lang=zh&skin=paper&theme=light) | [![CAN 原始报文、DBC 字段、解码曲线和仪表](docs/images/projects/can.webp)](https://traxis.zeadix.com/app/?sample=can&t=19.6&lang=zh&skin=studio&theme=dark) |
| 从[电池功率曲线](https://traxis.zeadix.com/docs/zh/guide/panels/demoPower.html)找到回收时刻，在[电芯监控](https://traxis.zeadix.com/docs/zh/guide/panels/demoCells.html)中比较 96 节电芯。 | 选中一条[CAN 报文](https://traxis.zeadix.com/docs/zh/guide/panels/demoBus.html)，通过[DBC 解码](https://traxis.zeadix.com/docs/zh/guide/panels/demoDbc.html)核对制动反馈字段。 |

### 机械臂、抓取与触觉

| 视觉抓取与训练 · 6 s · [原图](docs/images/projects/grasp.webp) | 机械臂跟踪误差 · 7 s · [原图](docs/images/projects/arm.webp) |
| --- | --- |
| [![机械臂抓取场景与多视角相机墙，底部是末端轨迹、夹爪开度和训练回合](docs/images/projects/grasp.webp)](https://traxis.zeadix.com/app/?sample=grasp&lang=zh&skin=cloud&theme=light&t=6) | [![六轴机械臂与多关节曲线、关节表、末端位姿和限位状态](docs/images/projects/arm.webp)](https://traxis.zeadix.com/app/?sample=arm&lang=zh&skin=cockpit&theme=light&t=7) |
| 对照[相机墙](https://traxis.zeadix.com/docs/zh/guide/panels/wall.html)、[夹爪状态](https://traxis.zeadix.com/docs/zh/guide/panels/gripper.html)和[训练回合](https://traxis.zeadix.com/docs/zh/guide/panels/episode.html)，回看夹取动作。 | 在[关节曲线与跟踪误差](https://traxis.zeadix.com/docs/zh/guide/panels/jointplot.html)中比较指令与反馈，检查[末端位姿](https://traxis.zeadix.com/docs/zh/guide/panels/endpose.html)。 |

| 六轴机械臂力控 · 18.32 s · [原图](docs/images/projects/force.webp) | 移动抓取 · 12 s · [原图](docs/images/projects/mobile-pick.webp) |
| --- | --- |
| [![六轴机械臂姿态、关节角度、末端六维力与曲线](docs/images/projects/force.webp)](https://traxis.zeadix.com/app/?sample=force&t=18.32&lang=zh&skin=paper&theme=light) | [![移动底盘上的机械臂、工具末端路径和手指状态](docs/images/projects/mobile-pick.webp)](https://traxis.zeadix.com/app/?sample=mobile-pick&t=12&lang=zh&skin=cloud&theme=light) |
| 点选一个关节，沿[关节运动曲线](https://traxis.zeadix.com/docs/zh/guide/panels/demoJointCurve.html)回看末端受力时的姿态。 | 从停车回放到伸臂，在[移动操作](https://traxis.zeadix.com/docs/zh/guide/panels/proR8.html)中检查工具末端偏差。 |

| 双臂指尖触觉 · 4 s · [原图](docs/images/projects/bimanual-alt.webp) | 固定双臂工位 · 12 s · [原图](docs/images/projects/bimanual.webp) |
| --- | --- |
| [![双臂夹取工件时的手指示意、各指压力、触觉热图和执行器状态](docs/images/projects/bimanual-alt.webp)](https://traxis.zeadix.com/app/?sample=bimanual&lang=zh&skin=cloud&theme=light&t=4&layout=demo:bimanual:1) | [![双臂交接工件时的末端位置、手指触觉和执行器状态](docs/images/projects/bimanual.webp)](https://traxis.zeadix.com/app/?sample=bimanual&t=12&lang=zh&skin=cockpit&theme=dark) |
| 用[灵巧手与触觉](https://traxis.zeadix.com/docs/zh/guide/panels/proR7.html)查看夹取时的指尖压力分布。 | 在[双臂协作](https://traxis.zeadix.com/docs/zh/guide/panels/proR6.html)中回看工件交接，核对两侧夹爪的开合顺序。 |

### 足式与人形机器人

| 四足巡检 · 12.08 s · [原图](docs/images/projects/quadruped.webp) | 双足机器人换重迈步 · 12.5 s · [原图](docs/images/projects/biped.webp) |
| --- | --- |
| [![四足机器人的足端接触、支撑区域与载荷](docs/images/projects/quadruped.webp)](https://traxis.zeadix.com/app/?sample=quadruped&t=12.08&lang=zh&skin=cloud&theme=dark) | [![人形机器人单足支撑姿态、步态时序和左右足力曲线](docs/images/projects/biped.webp)](https://traxis.zeadix.com/app/?sample=biped&t=12.5&lang=zh&skin=studio&theme=light) |
| 对照[足端接触](https://traxis.zeadix.com/docs/zh/guide/panels/proR1.html)和计划时刻，查看右后足晚落地的 80 毫秒。 | 左脚抬起时，观察[支撑与平衡](https://traxis.zeadix.com/docs/zh/guide/panels/proR4.html)中的支撑区域如何缩小。 |

| 六足交替支撑 · 14 s · [原图](docs/images/projects/hexapod.webp) | 人形机器人平衡 · 7 s · [原图](docs/images/projects/humanoid.webp) |
| --- | --- |
| [![六足机器人中足采样恢复，右侧显示六条腿的接触力、支撑区域和执行器](docs/images/projects/hexapod.webp)](https://traxis.zeadix.com/app/?sample=hexapod&lang=zh&skin=paper&theme=light&t=14) | [![人形机器人全身关节、左右手末端轨迹及双脚支撑状态](docs/images/projects/humanoid.webp)](https://traxis.zeadix.com/app/?sample=humanoid&lang=zh&skin=paper&theme=light&t=7) |
| 查看左中足恢复采样后，六条腿如何交替支撑。用[动力与执行器](https://traxis.zeadix.com/docs/zh/guide/panels/proC2.html)核对负载。 | 对照左右手的[末端轨迹](https://traxis.zeadix.com/docs/zh/guide/panels/toolpath.html)和[姿态与平衡](https://traxis.zeadix.com/docs/zh/guide/panels/robotstate.html)，检查双脚承重。 |

### 移动底盘与载荷

| 轮足越障 · 12.08 s · [原图](docs/images/projects/wheel-leg.webp) | 履带坡道转弯 · 12.08 s · [原图](docs/images/projects/tracked.webp) |
| --- | --- |
| [![轮足机器人抬腿跨越障碍时，轮腿协同面板显示每只轮腿的状态和动力读数](docs/images/projects/wheel-leg.webp)](https://traxis.zeadix.com/app/?sample=wheel-leg&lang=zh&skin=studio&theme=light&t=12.08) | [![履带式底盘和左右驱动示意图，右侧对照两侧执行器的负载](docs/images/projects/tracked.webp)](https://traxis.zeadix.com/app/?sample=tracked&lang=zh&skin=cockpit&theme=light&t=12.08) |
| 在[轮腿协同](https://traxis.zeadix.com/docs/zh/guide/panels/proR5.html)中查看哪一条腿已经抬起，哪些轮子仍在滚动。 | 查看[动力与执行器](https://traxis.zeadix.com/docs/zh/guide/panels/proC2.html)中的左右驱动转速，判断差速转弯方向。 |

| 全向底盘运动 · 11 s · [原图](docs/images/projects/omni.webp) | 四足偏载调平 · 13 s · [原图](docs/images/projects/quad-load.webp) |
| --- | --- |
| [![全向底盘、四轮驱动状态、轨迹、姿态与速度曲线](docs/images/projects/omni.webp)](https://traxis.zeadix.com/app/?sample=omni&t=11&lang=zh&skin=paper&theme=dark) | [![四足机器人背负偏载，左前足增载，支撑区域和左右足力曲线同步变化](docs/images/projects/quad-load.webp)](https://traxis.zeadix.com/app/?sample=quad-load&lang=zh&skin=cloud&theme=light&t=13) |
| 底盘横移时，对照[底盘运动轨迹](https://traxis.zeadix.com/docs/zh/guide/panels/demoPath.html)和[惯性姿态](https://traxis.zeadix.com/docs/zh/guide/panels/demoImu.html)，检查车头朝向。 | 从[足端接触](https://traxis.zeadix.com/docs/zh/guide/panels/proR1.html)读出左前足载荷，沿[曲线图](https://traxis.zeadix.com/docs/zh/guide/panels/plot.html)追踪重心回正过程。 |

### 飞行器与飞控

| 四旋翼巡检 · 14 s · [原图](docs/images/projects/quad-flight.webp) | 四旋翼动力与飞控 · 14 s · [原图](docs/images/projects/quad-flight-alt.webp) |
| --- | --- |
| [![四旋翼航点转向时的主飞行仪表、云台与航线](docs/images/projects/quad-flight.webp)](https://traxis.zeadix.com/app/?sample=quad-flight&t=14&lang=zh&skin=studio&theme=dark) | [![转向中的四旋翼，右侧是四台电机的转速、遥控摇杆、飞控事件与风向风速](docs/images/projects/quad-flight-alt.webp)](https://traxis.zeadix.com/app/?sample=quad-flight&lang=zh&skin=cockpit&theme=light&t=14&layout=demo:quad-flight:1) |
| 在航点转向时，对照[主飞行仪表](https://traxis.zeadix.com/docs/zh/guide/panels/proA1.html)和[云台与视场](https://traxis.zeadix.com/docs/zh/guide/panels/proA4.html)。 | 对照[遥控输入](https://traxis.zeadix.com/docs/zh/guide/panels/proC3.html)与四台电机的转速，再查[飞控健康与事件](https://traxis.zeadix.com/docs/zh/guide/panels/proA3.html)。 |

| 无人机侧风纠偏 · 15 s · [原图](docs/images/projects/gust-flight.webp) | 固定翼航线 · 14 s · [原图](docs/images/projects/fixed-wing.webp) |
| --- | --- |
| [![侧风下的无人机、航线偏差、风向仪及横滚曲线](docs/images/projects/gust-flight.webp)](https://traxis.zeadix.com/app/?sample=gust-flight&t=15&lang=zh&skin=cockpit&theme=light) | [![固定翼飞机盘旋时的仪表、地图航迹和高度剖面](docs/images/projects/fixed-wing.webp)](https://traxis.zeadix.com/app/?sample=fixed-wing&t=14&lang=zh&skin=cloud&theme=light) |
| 飞机偏离航线 8 米。对照[风向风速](https://traxis.zeadix.com/docs/zh/guide/panels/proC4.html)和[地图](https://traxis.zeadix.com/docs/zh/guide/panels/map.html)，跳到第 23 秒看它回正。 | 在[航线与高度剖面](https://traxis.zeadix.com/docs/zh/guide/panels/proA2.html)查看盘旋段，比较空速、地速和高度。 |

### 航海与声呐

| 双体无人船 · 13 s · [原图](docs/images/projects/usv.webp) | 无人船差速转向 · 13 s · [原图](docs/images/projects/usv-alt.webp) |
| --- | --- |
| [![双体无人船转向时的航海驾驶台、双侧推进和水深剖面](docs/images/projects/usv.webp)](https://traxis.zeadix.com/app/?sample=usv&t=13&lang=zh&skin=studio&theme=dark) | [![双体无人船的左右推进转速、航向、操纵输入和声呐回波](docs/images/projects/usv-alt.webp)](https://traxis.zeadix.com/app/?sample=usv&lang=zh&skin=cloud&theme=light&t=13&layout=demo:usv:1) |
| 通过[航海驾驶台](https://traxis.zeadix.com/docs/zh/guide/panels/proM1.html)对照船舶航向、航速与水深。 | 在[操舵与推进](https://traxis.zeadix.com/docs/zh/guide/panels/proM2.html)中比较两侧转速，核对转向时的[遥控输入](https://traxis.zeadix.com/docs/zh/guide/panels/proC3.html)。 |

| 港口会遇 · 15 s · [原图](docs/images/projects/harbor-ais.webp) | 测量船穿越浅滩 · 15 s · [原图](docs/images/projects/shoal.webp) |
| --- | --- |
| [![港口船舶、AIS 目标与会遇距离、地图轨迹和航向](docs/images/projects/harbor-ais.webp)](https://traxis.zeadix.com/app/?sample=harbor-ais&t=15&lang=zh&skin=cloud&theme=light) | [![测量船航迹、多波束声呐回波、水深剖面与航速曲线](docs/images/projects/shoal.webp)](https://traxis.zeadix.com/app/?sample=shoal&t=15&lang=zh&skin=cloud&theme=dark) |
| 从[AIS 目标与会遇](https://traxis.zeadix.com/docs/zh/guide/panels/proM3.html)选中邻船，在地图上看两船距离最近的位置。 | 在[声呐回波](https://traxis.zeadix.com/docs/zh/guide/panels/proM5.html)里找到 1.8 米的浅滩，沿[水深剖面](https://traxis.zeadix.com/docs/zh/guide/panels/proM4.html)回看减速过程。 |

[全部 47 个示例工程](https://traxis.zeadix.com/zh/examples/)　·　[81 个面板与工具入口](https://traxis.zeadix.com/zh/panels/)　·　[第一次回放](https://traxis.zeadix.com/docs/zh/guide/basics.html)　·　[跟着示例做复盘](https://traxis.zeadix.com/docs/zh/guide/projects.html)

## 快速导航

| 我想做什么 | 从这里开始 |
| --- | --- |
| 在本机运行 | [Web 查看器](#web-查看器) · [官网](#官网与-cloudflare-pages) · [桌面端](#桌面端) · [命令行与实时代理](#rust-命令行与实时代理) |
| 接入录制 | [打开自己的录制](#打开自己的录制) · [设备录制](#车端录制和远程复盘) · [多路在线播放](#多路在线播放) · [本地专业日志](#本地专业日志) |
| 调整界面与分析数据 | [启动页与项目布局](#启动页与项目布局) · [智能驾驶与泊车](#智能驾驶与泊车) · [城市点云](#城市激光雷达点云) · [机器人回放](#机器人回放) · [工作台扩展](#工作台扩展) |
| 构建和贡献 | [构建与打包](#构建与打包) · [测试与检查](#测试与检查) · [代码与数据流](#代码与数据流) · [开发计划](docs/dev-plan.md) · [贡献指南](CONTRIBUTING.md) |

> **[下载最新桌面版](https://traxis.zeadix.com/zh/download/)**　也可从源码运行或在本机打包。默认本地构建关闭在线升级。九路原画与高密度点云同时播放时，更新率仍受机器负载影响。参见[测试条件和已知限制](docs/dev-plan.md)。

## 本地开发

traxis 原名 xvdata。命令行仍使用 `xvdata`，桌面可执行文件为 `xvdata-desktop`。工作台扩展使用 API v3，网页嵌入使用 `xvdata.v2` 消息协议。

以下命令默认在**仓库根目录**执行，示例使用 Bash 和 Cargo 默认的 `target/` 目录。开发服务器会持续运行，后续命令另开终端执行，按 `Ctrl+C` 停止服务。

### Web 查看器

只运行 Web 需要 Node.js 22.18+ 和 pnpm 10。仓库已包含预构建的 WASM 和公开行车样例，无需先安装 Rust 或启动后端。

```sh
node --version
pnpm --version
pnpm install --frozen-lockfile
python3 scripts/restore-fixtures.py
pnpm --dir apps/web dev --port 5183 --strictPort
```

打开[查看器](http://localhost:5183/)，或直接加载[人工接管](http://localhost:5183/?sample=takeover&t=16&lang=zh)、[多相机行车](http://localhost:5183/?sample=fusion&lang=zh)、[城市激光雷达点云](http://localhost:5183/?sample=lidar&lang=zh)和[多路视频解码](http://localhost:5183/?pkg=/samples/drive)。端口被占用时先检查是否已有开发服务。桌面端和浏览器测试都使用 5183。

已有本地 XVP 目录可放在 `apps/web/.dev-samples/my-drive/`，通过 [my-drive](http://localhost:5183/?pkg=/my-drive) 打开。开发和预览服务都会提供该目录，生产构建会排除它。私有数据不要放进 `public/`，也不要对外开放带有私有样例的开发服务。

### 官网与 Cloudflare Pages

安装工作区依赖后，执行 `pnpm --dir website dev` 启动[官网开发预览](http://127.0.0.1:5192/)。要在同一个端口体验首页、样例回放和五语教程，执行以下命令并打开[完整站点](http://127.0.0.1:5194/)。

```sh
test -d website || git clone https://github.com/zeadix/traxis-website.git website
pnpm install --frozen-lockfile
pnpm --dir website build
pnpm --dir website preview
```

官网导航栏可手动切换语言，选择「自动检测」可清除偏好。无语言前缀的网址依次按语言参数、手动偏好、访问 IP 所在地区和浏览器首选语言判断，无法匹配时使用英文。

在[示例工程](http://127.0.0.1:5194/zh/examples/)搜索 47 个合成项目，或从[布局模板](http://127.0.0.1:5194/zh/templates/)按实际分屏预览 71 套内置布局。进入[教程中心](http://127.0.0.1:5194/docs/zh/guide/learn.html)可按基础操作、项目实战、面板、工具链和扩展开发学习。旧版规范与参考文档仍以中英文为主。

[功能面板手册](http://127.0.0.1:5194/zh/panels/)覆盖 64 个常驻面板、12 个示例专用面板、5 个工具窗口。工作台标题栏的书本图标打开对应教程。示例链接可以带秒数、面板和布局，如[在第 14 秒查看相机墙](http://127.0.0.1:5194/app/?sample=fusion&t=14&panel=wall&lang=zh)。教程会使用临时布局，避免覆盖已保存的工作区。音频练习需要自备含音频的录制。

构建配置、方案选择、Wrangler 预览及发布后验证见[官网部署说明](https://github.com/zeadix/traxis-website)。

### Rust 命令行与实时代理

安装稳定版 Rust 工具链。调试 CLI 时可直接用 Cargo 运行，下面的示例会读取随库样例。

```sh
cargo run --locked -p xv-cli -- --help
cargo run --locked -p xv-cli -- inspect apps/web/public/samples/drive
```

有本地 Foxglove WebSocket 数据源时，可启动[实时代理](crates/xvp-agent/README.md)，在「打开 → 实时连接 → XVP 实时流」中连接 `ws://127.0.0.1:9120`。

```sh
cargo run --release --locked -p xvp-agent -- --connect ws://127.0.0.1:9097 --serve 127.0.0.1:9120
```

### 桌面端

桌面端使用 Tauri 2。先安装 Rust 和平台构建工具。Linux 依赖可参考[发布工作流](.github/workflows/release.yml)，Ubuntu 上可执行以下命令。

```sh
sudo apt-get update
sudo apt-get install -y build-essential pkg-config libssl-dev libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf rpm file jq xvfb
```

工作区依赖已包含锁定版本的 Tauri CLI。**保持 Web 开发服务运行**，在第二个终端启动桌面窗口。[Tauri 配置](apps/desktop/src-tauri/tauri.conf.json)指向 `http://localhost:5183`，不会自动启动 Vite。

```sh
pnpm install --frozen-lockfile
(cd apps/desktop && pnpm exec tauri dev)
```

### 修改 Rust 后同步 WASM

修改参与 WASM 构建的 Rust 代码后，先运行 `pnpm --dir apps/web check:wasm`。如果提示指纹不一致，重建主模块和浏览器转换模块，再重新构建 Web。

```sh
# 首次配置
rustup target add wasm32-unknown-unknown
cargo install wasm-pack --locked

# 重建并校验
pnpm --dir apps/web build:wasm
pnpm --dir apps/web check:wasm
```

提交时同步检查 `apps/web/src/wasm-pkg/`、`apps/web/src/convert-pkg/` 和 `apps/web/scripts/wasm-build-stamp.json`。

## 构建与打包

从根目录运行。先用 `pnpm install --frozen-lockfile` 安装前端依赖，安装稳定版 Rust，桌面端还需要平台构建工具。Python wheel 需要 maturin，Windows 归档脚本需要 Git Bash 和 Python 3。统一入口默认只构建当前主机可用的目标，跨系统构建由[发布流水线](.github/workflows/release.yml)在各平台执行。

```sh
pnpm package:desktop                 # 当前平台的桌面安装包
pnpm package:desktop --bundles deb   # 只构建一种格式
pnpm package:cli                     # CLI、补全、转换和续传脚本
pnpm package:agent                   # Linux 车端采集服务，DEB 和 tar.gz
pnpm package:sdk                     # 当前 Python 的 wheel
pnpm package:verify                  # 版本、更新清单测试、CLI 解包冒烟
pnpm package                         # 默认只构建当前系统桌面版
```

桌面安装包保存在 `target/release/bundle/`，其余统一打包产物保存在 `target/packages/`。指定 CARGO_TARGET_DIR 后改用该目录。官网独立执行 `pnpm --dir website build`。

| 目标 | 产物位置 |
| --- | --- |
| Rust CLI | `target/release/xvdata`，Windows 为 `xvdata.exe` |
| 桌面应用 | `target/release/xvdata-desktop`，安装包位于 `target/release/bundle/` |
| 中英文文档站 | `docs-site/.vitepress/dist/` |
| Python SDK | `target/wheels/*.whl` |

### 桌面内嵌界面的本地预览

```sh
pnpm --dir apps/web check:wasm
pnpm --dir apps/web build
mkdir -p target/packages
pnpm --dir apps/web preview --host 127.0.0.1 --port 5297 --strictPort
```

打开[生产预览](http://127.0.0.1:5297/?pkg=/samples/drive)。构建会执行 TypeScript 检查、Vite 打包和发布目录检查。部署时将压缩包解到站点根目录，按[静态部署说明](deploy/README.md)配置 Range、跨域隔离和缓存。


### CLI 可执行文件与分发包

```sh
cargo build --release --locked -p xv-cli
target/release/xvdata --version
```

以下为 Linux 和 macOS 本机打包示例。脚本会运行二进制生成四种 Shell 补全，并附带说明与许可证。输出目录使用绝对路径，因为归档时脚本会切换工作目录。

```sh
host=$(rustc -vV | awk '/^host:/ {print $2}')
version=$(target/release/xvdata --version | awk '{print $2}')
archive=$(bash packaging/make-cli-archive.sh "$host" target/release/xvdata "$version" "$PWD/target/packages")
echo "$archive"

# 解压并验证归档中的程序
smoke=$(mktemp -d)
tar -xf "$archive" -C "$smoke"
bash packaging/smoke-cli.sh "$smoke/xvdata-$version-$host/xvdata" "$version"
```

### 桌面安装包

先完成桌面端环境配置。打包时使用生产版 Web 文件，无需启动开发服务。每次前端有变更都要重新构建。

```sh
pnpm package:desktop
```

在对应平台上构建。Linux x64 和 ARM64 生成 DEB、RPM、AppImage，macOS 仅为 Intel x64 生成 APP 与 DMG，Windows x64 提供 MSI 与 NSIS，ARM64 提供 NSIS。只需要一种格式时，可指定目标，例如在 Linux 上运行 `pnpm package:desktop --bundles deb`。安装包不含 ffmpeg，签名、公证与手工验收见[桌面发布清单](docs/desktop-release-checklist.md)。

### 桌面更新与官网下载

在启动页右下角点击「关于 traxis」，或在工作区点击顶栏最右侧的版本号，打开「关于与更新」。这里可以联系作者 [Kunpeng Wang](mailto:msr.rsm@qq.com)、复制邮箱地址、访问官网、[查看源码](https://github.com/zeadix/traxis)、[反馈问题](https://github.com/zeadix/traxis/issues)，也能离线展开 [MIT 协议](LICENSE)全文。软件设置请点击右上角的齿轮。

检测到新版本后，版本号原位显示「版本更新」。桌面端默认每天检查一次，支持手动检查、稳定版与 Beta 切换、后台预下载和点击升级。客户端校验新版安装包签名，安装前检查本地任务状态。更新源、签名和发布变量见[打包说明](packaging/README.md)。

[官网下载页](https://traxis.zeadix.com/zh/download/)提供安装包和免安装包。Windows 便携 ZIP 解压后运行 `xvdata-desktop.exe`，macOS 便携 ZIP 解压后打开应用，Linux 可执行 AppImage。0.2.0、0.2.1 和 0.2.2 的应用内更新已签名，Windows 可能提示未知发布者，macOS 可能因未经 Apple 公证而阻止打开。历史版本保留在 [GitHub Releases](https://github.com/zeadix/traxis/releases)。

### 车端录制和远程复盘

Linux 解压 Agent 压缩包后，从其中的 traxis-agent 目录运行以下命令。先加载与车辆匹配的 ROS 环境。

```bash
./traxis-agent record --source synthetic --seconds 5 -o ./sample
source /opt/ros/humble/setup.bash
./traxis-agent record --source ros2 --topics /tf,/tf_static,/odom --split-duration 10m --split-size 4GB -o ./captures
```

在 `record` 或 `manage` 后加 `--compression zstd` 可无损压缩录制的消息块，默认 `none`。启用前请在设备上检查 CPU 余量和队列深度。该选项不改变视频编码。

默认按话题原样录制。在**设备与录制 → 相机策略**中可逐路选择 JPEG、H.264 或 HEVC，设置分辨率和帧率上限，或同时保留原始消息与派生图像。转码需要在设备端安装 FFmpeg。事件按原始消息保存，实际预录时长受缓存限制。

在线播放暂停在视频关键帧时，只读取该帧所需的页。原生转换器新生成的 XVP 还支持在多路转发相同视频时复用校验过的重复页。节省量取决于重复内容，码率及各路独立轨道保持不变。

无损转换可选 `--compression fast`、`balanced`（默认）或 `compact`。加上 `--format bundle` 可输出支持 HTTP 按范围读取的独立文件。

「设备录制」中可以保存话题与采集设置为本地任务，不保存设备令牌。设备端可用 `--archive DIR` 把每段封存为一个独立 XVP 文件，默认保留原目录，请为两份数据预留容量。按话题设置 ROS 2 QoS、动态订阅和磁盘空间恢复策略见[录制代理](crates/xvp-agent/README.md)。

若要从工作台控制，改用 `manage`，按[车端说明](crates/xvp-agent/README.md)设置令牌、Origin 和端口，再打开顶栏「设备录制」。支持 ROS 1、ROS 2、Foxglove WebSocket、rosbridge。正常结束后可直接打开生成的 XVP 目录。异常中断使用 `./traxis-agent recover 损坏目录 -o 全新目录.xvp`，只恢复已完整写入的块。

### 独立转换工具

解压 CLI 分发包并进入目录，使用 Python 3 调用脚本。Shell 和 PowerShell 入口接受相同参数，脚本会自动定位同包的 `xvdata`。从源码运行时设置 `TRAXIS_CLI` 为已构建 CLI 的绝对路径。

当进程只能使用 1 或 2 个逻辑 CPU 时，两个脚本会自动降低转换和校验的优先级，默认一次处理一个文件，为播放留出更多 CPU 时间。转换可能耗时更长。若系统拒绝自动调整优先级，脚本会发出警告，仍按单文件并发执行。可用 CPU 超过 2 个或无法确定数量时，脚本保留当前优先级，默认最多同时处理两个文件。

可用 `--background` 强制降低优先级，或用 `--foreground` 保留当前优先级，两者互斥。显式指定 `--jobs` 可覆盖任一模式下的默认并发文件数。输出质量和校验要求不变。

```sh
./scripts/mcap-to-xvp.sh drive.mcap output.xvp
./scripts/batch-convert.sh ./recordings ./converted --jobs 2 --resume --report report.csv
./scripts/validate.sh output.xvp
python3 scripts/pull.py http://127.0.0.1:9121 RECORDING_ID downloaded.xvp
```

Windows 可使用 `./scripts/mcap-to-xvp.ps1 drive.mcap output.xvp`、`./scripts/batch-convert.ps1` 和 `./scripts/validate.ps1`。默认输出单文件，`--format dir` 输出目录。默认 archive 保留原始消息，`--preset online` 或 `--preset share` 需要 ffmpeg。目录监视用 `--watch 10`，仅处理连续两次扫描大小与修改时间相同的新文件。请在录制结束后移入监视目录。`--resume` 会校验已有输出和源文件摘要，匹配后才跳过。输出目录应与源目录分开。设备续传使用环境变量 TRAXIS_READ_TOKEN 和历史记录 ID，校验成功后才将临时数据发布到目标文件。

### 文档站与 SDK

文档站会通过 Rust CLI 生成命令参考。开发时运行 `pnpm --filter @xvdata/docs-site dev`。下列命令使用已编译的 CLI 检查并打包文档。

```sh
export XV_CLI="$PWD/target/release/xvdata"
pnpm --filter @xvdata/docs-site check
pnpm --filter @xvdata/docs-site build
pnpm --filter @xvdata/docs-site preview
```

[Python SDK](crates/xvdata-py/README.md) 在已激活的虚拟环境中构建。开发安装与生成 wheel 可按需选择。

```sh
python -m pip install 'maturin>=1.5,<2'
maturin develop --release -m crates/xvdata-py/Cargo.toml
maturin build --release -m crates/xvdata-py/Cargo.toml -o target/wheels
```

[嵌入式查看器](packages/viewer/README.md) 和[扩展脚手架](packages/create-xvdata-extension/README.md) 可分别在本地生成 npm 压缩包。

```sh
mkdir -p target/packages
pnpm --dir packages/viewer pack --pack-destination "$PWD/target/packages"
pnpm --dir packages/create-xvdata-extension pack --pack-destination "$PWD/target/packages"
```

## 测试与检查

```sh
# Web 单元测试与界面检查
pnpm --dir apps/web test:unit
pnpm --dir apps/web check:i18n
pnpm --dir apps/web check:tokens
pnpm --dir apps/web check:contrast
pnpm --dir apps/web check:inline

# Rust 核心与桌面端
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --exclude xv-desktop
cargo test -p xv-desktop
```

浏览器测试需要 Playwright Chromium。保持 5183 开发服务运行，完整回归前准备好 ffmpeg 和所需[测试样例](tests/synth/README.md)。留意缺失样例导致的跳过项。

```sh
pnpm --dir apps/web exec playwright install chromium
pnpm --dir apps/web check:devserver
pnpm --dir apps/web e2e
pnpm --dir apps/web e2e:list
pnpm --dir apps/web exec node e2e/launch.mjs
pnpm --dir apps/web exec node e2e/telemetry.mjs
pnpm --dir apps/web exec node e2e/workspace-shell.mjs
pnpm --dir apps/web exec node e2e/sidebar-docks.mjs
pnpm --dir apps/web exec node e2e/timeline-transport.mjs
pnpm --dir apps/web exec node e2e/project-layout.mjs
pnpm --dir apps/web exec node e2e/launch-directory.mjs
pnpm --dir apps/web exec node e2e/workbench-modes.mjs
pnpm --dir apps/web exec node e2e/panel-catalog.mjs
pnpm --dir apps/web exec node e2e/map.mjs
pnpm --dir apps/web e2e:all

# 对已构建的 dist 检查桌面内容安全策略
pnpm --dir apps/web check:csp

# 默认端口 5189 被占用时，可指定其他端口单独检查内置信号工程
XV_CSP_PORT=5289 pnpm --dir apps/web check:csp dist telemetry.mjs

# 离线复核最新九路回放记录。原画和高密度点云各有一次未达标，预期返回 1，见 failed 列
node apps/web/scripts/check-nine.mjs --check docs/perf/2026-12-18/nine-retest
```

运行 `node apps/web/scripts/capture-portal.mjs --readme --check` 可检查四语图集、示例链接和两张行车教程截图。更新前，先准备[行车、机器人](tests/synth/README.md)和 [ROS](tests/ros/README.md) 的公开合成样例。执行 `node apps/web/scripts/capture-portal.mjs --readme --dev`，脚本会按链接指定的工程、布局、时刻和皮肤更新 `docs/images/projects/`，并在 `docs/images/` 生成 `workbench.png` 和 `review-event.png`。追加 `--only=drive` 可只更新两张行车教程截图。

正式发布前运行 `node packaging/check-version.mjs 0.3.4`，将版本号替换为拟发布版本。该检查要求 [CHANGELOG](CHANGELOG.md) 已包含相应版本章节。更多检查见[贡献指南](CONTRIBUTING.md)，九路回放与长稳复现步骤见[开发计划](docs/dev-plan.md)。

## 启动页与项目布局

打开[查看器](http://localhost:5183/)，按任务分类或用中文、英文和信号名搜索示例工程。每页最多显示 60 个工程，超出可见高度时在列表内滚动。切换分类、搜索或翻页会回到列表顶部。点卡片进入工作区。左侧可以打开本地文件、目录、链接和最近记录，也可连接实时数据或选择「进入空工作区」。浏览示例时只加载目录和预览图，选择后才读取或生成数据。

右上角的「软件设置 → 语言」支持中文、英语、德语、法语和日语。语言选择保存在本机。用 `?lang=zh`、`?lang=en`、`?lang=de`、`?lang=fr` 或 `?lang=ja` 可临时指定语言。

首次打开时，按 `Esc`、关闭启动页或选择「进入空工作区」都会进入空工作区。空工作区左侧同时显示功能面板和布局列表，话题与功能面板共用标签组。打开示例时，功能面板、话题、布局合为一组，默认选中最左侧的功能面板。勾选「下次启动时不再显示」并确认后，后续启动直接进入工作区。已有项目时关闭启动页会回到原项目。点击左上角 traxis 标志或选择「窗口 → 启动页」可以重新浏览示例。「打开」菜单集中提供最近记录、链接、实时连接和对比数据入口。需要转换命令时，选择「工具 → 通过本地服务打开 XVP」。

- 点击左上角 traxis 或「窗口 → 启动页」返回。勾选或取消「下次启动时不再显示」后，点「确认设置」才会保存。直接打开数据或按 `Esc` 会放弃未确认的修改。
- 工作台顶栏依次为「编辑」「窗口」「工具」「打开」、项目名和项目位置。「窗口」管理工作区与停靠窗口，「打开」统一管理文件、目录、链接、实时连接、对比和最近记录。点击项目名可查看位置或复制去掉账号、密码、查询参数和片段的连接地址。浏览器无法获取本地绝对路径时显示「本地文件」或「本地目录」。右侧齿轮管理外观，设备录制和最右侧的版本号分别进入各自窗口。
- 点击右上角明暗切换按钮右侧的地球图标，选择界面语言。默认面板标题、面板配置和布局预览随语言更新。搜索「曲线图」或 `Plot` 可以找到同一面板。自定义标题、录制中的话题路径、日志原文和导出字段名保持原样。
- 左侧依次切换功能面板、话题、布局列表、面板配置和时间轴。点亮的按钮可以关闭对应窗口。窗口可以拖动、分屏或合并标签。工作区只能与其他工作区合并，右侧的加号和复制按钮分别新建空工作区和复制当前工作区。关闭前会确认，始终保留至少一个。
- 「功能面板」和快速添加菜单先列通用分类，再列汽车、机器人、飞行器、航海与水下、能源与动力、控制与环境。已收藏的常用面板仍然置顶。
- 「功能面板 → 机器人」下分为关节与运动、机械臂与操作、足式机器人、移动与导航、训练与学习。搜索框右侧可收起或展开全部分类。搜索中文、英文或旧分类名会临时展开匹配项，按 `Esc` 恢复。收藏后面板移到「常用」，仍可按原分类搜索。按 `Ctrl+K` 也能按分类查找并添加面板。示例专用面板仅在对应工程中显示。
- 「窗口 → 布局列表」依次显示「我的布局」「示例布局」「自动」。未选布局时默认打开「我的布局」，有活动布局时定位到对应标签。「示例布局」直接列出当前工程推荐和全部通用示例，向下滚动即可浏览。缩略图按实际分屏比例绘制，标出面板和堆叠标签。调整示例后会建立个人副本。
- 按 `Ctrl+Shift+K` 打开布局列表并聚焦搜索框。在当前标签中按布局名或面板名搜索，用 ↑ 或 ↓ 选择，回车或单击布局即可切换。`Esc` 清空搜索，`Ctrl+Z` 撤销。macOS 可用 `⌘` 代替 `Ctrl`。
- 点布局行尾的「…」可固定、复制或导出布局，自己的布局还可改名、删除。已固定和最近使用的布局优先显示。列表底部可新建空白布局、保存或另存当前布局，选择「当前数据」或「跨数据通用」。通用布局按话题、编码和消息类型重新匹配，无法唯一定位的绑定会提示手动选择。「导入导出」支持导入 traxis JSON 和兼容的 Foxglove 布局、导出包内布局和复制分享链接。
- 可用 [`?sample=arm`](http://localhost:5183/?sample=arm) 直达示例，`&rev=` 要求目录中的版本一致。已有 `?pkg=` 链接仍然可用，优先于 `?sample=`。文件关联、`Ctrl+O`、拖入文件也会直接进入工作区。

本地开发默认使用内置示例。可用 `VITE_SAMPLE_CATALOG_URL` 指定同源或 HTTPS 的示例目录。示例入口与封面须与目录同源。目录请求失败后会提供重试，优先展示上次有效的目录，再回退到内置示例。目录缓存只保存元数据。官网的 11 个指定版本示例可在卡片中另存离线副本，逐文件校验 SHA-256，支持取消、复查和移除。断网时可在桌面端或已加载的网页中打开。更换浏览器或清理网站数据后需要重新下载。

### 示例工程与 3D 场景

本地目录有 47 个工程。其中 35 个由浏览器按需生成，11 个读取已有样例包，环视回放提供三档公开单文件 XVP，本地可另生成九路 1080p30。下表按本地样例齐全时的示例布局说明。远程目录可以提供不同的录制。

47 个示例中，41 个按设备或信号显示专用仪表，其余 6 个 ROS 示例用于检查消息、图像或空间数据。左侧「功能面板」可添加视图，「话题」可查找信号来源，「布局」可切换视图组合。调整窗口大小会保留手动移动或关闭的停靠窗口。

从「精选推荐」进入目标复盘、双源对比、环视回放和故障排查，或用「按功能」筛选。点击卡片的「练习指南」可定位关键时刻、核对预期结果，在时间轴上也能重新打开。「操作练习」提供录制、转换、脱敏和私有库检索等 8 项任务，完成进度保存在本机。

在仓库根目录依次运行 `cargo build --release -p xv-cli`、`python3 -B tests/synth/gen_stream.py --missing` 生成环视样例。FFmpeg 和 Python 依赖、移动机器人偏航及机械臂跟踪误差的生成方法见[合成数据说明](tests/synth/README.md)。练习转换时，安装 Python 的 `mcap` 包后执行 `cargo build -p xv-cli` 和 `python3 scripts/practice.py convert`。

- **从启动页点击示例卡片**会展示当前版本的推荐布局。在同一工程里关闭过 3D 面板，也可以点左上角 traxis 后重新选这张卡片。无需清除浏览器数据。
- **从「最近打开」选择工程**可继续上次的个人布局和草稿。浏览示例会保留它们。若开始编辑示例或切换布局，尚无副本的旧草稿会保存在「我的布局」中，名称含「上次的布局」。

| 示例 | 首次打开的视图 |
| --- | --- |
| [路口目标复盘](http://localhost:5183/?sample=tracking&lang=zh) | 行人丢失与重获 · 跨面板联动 |
| [感知算法 A/B 对比](http://localhost:5183/?sample=regression&lang=zh) | 双源对齐 · 漏检与误检 |
| [九路环视回放](http://localhost:5183/?sample=streaming&lang=zh) | H.264 · 单文件在线点云 |
| [多传感器故障排查](http://localhost:5183/?sample=faults&lang=zh) | 时钟漂移 · 断采 · 定位失效 |
| [跨文件连续复盘](http://localhost:5183/?sample=sequence&lang=zh) | 三段 MCAP · 制动与断采 |
| [车队 GPS 定位恢复](http://localhost:5183/?sample=gps-recovery&lang=zh) | 双车轨迹 · 路线偏差 |
| [多协议原始日志](http://localhost:5183/?sample=protocols&lang=zh) | CAN + DBC · MAVLink · ULog · AIS |
| [电机声画同步](http://localhost:5183/?sample=acoustics&lang=zh) | 轴承异响 · 振动曲线 |
| [APA 自动泊车](http://localhost:5183/?sample=apa&lang=zh) | 车位选择 · 暂停 · 重新规划 |
| [HAVP 记忆泊车](http://localhost:5183/?sample=havp&lang=zh) | 定位 · 记忆路线 · 自动泊入 |
| [高速 NOA](http://localhost:5183/?sample=highway-noa&lang=zh) | 辅助驾驶 · 自动变道 · 车道居中 |
| [城市智驾](http://localhost:5183/?sample=urban-noa&lang=zh) | 行人横穿 · 制动 · 恢复通行 |
| [人工接管](http://localhost:5183/?sample=takeover&lang=zh) | 接管请求 · 方向盘干预 · 制动 |
| 下列 7 个信号工程、14 个设备工程 | 42 套示例布局都保留 3D，可对照仪表、曲线或设备状态 |
| [城市激光雷达点云](http://localhost:5183/?sample=lidar) | 按反射强度或高度查看 3D 点云，两套布局都显示方向盘和车速曲线。无需下载录制 |
| [多相机行车](http://localhost:5183/?sample=fusion) | 四路同步街景、3D 点云、车辆和行人投影框、方向盘和车速曲线。无需下载录制 |
| [多路视频解码](http://localhost:5183/?sample=drive) | 原有 XVP 行车包。四路测试色卡、方向盘、目标、曲线和消息。附带 ROS 2 PointCloud2 合成点环，每帧 1,440 点，5 Hz |
| [机械臂](http://localhost:5183/?sample=arm)、[移动机器人](http://localhost:5183/?sample=amr)、[抓取](http://localhost:5183/?sample=grasp)、[人形机器人](http://localhost:5183/?sample=humanoid) | 关节或移动平台驱动的 3D 模型和对应专业面板，需要各自的样例包 |
| [ROS 2 目录包](http://localhost:5183/?sample=misc-ros2)、[单文件包](http://localhost:5183/?sample=misc-ros2-bundle)、[标记](http://localhost:5183/?sample=markers-ros2) | 静态快照，在 3D 中对照扫描、路径、栅格或 MarkerArray 和原始消息 |
| [ROS 1 位姿](http://localhost:5183/?sample=simple-ros1) | 按 PoseStamped 的坐标系和姿态绘制坐标轴与朝向箭头。拖动时间轴时镜头跟随位置 |
| [ROS 2 图像](http://localhost:5183/?sample=images-ros2) | 彩色、灰度、深度和压缩图像快照及原始消息。仅凭深度图无法确定相机内参 |
| [ROS 2 基础消息](http://localhost:5183/?sample=simple-ros2) | 数值曲线和文本消息，没有空间话题 |

### 智能驾驶与泊车

在本机打开[APA 自动泊车的第 17.5 秒](http://localhost:5183/?sample=apa&lang=zh&t=17.5)，对照俯视图和 3D 场景中的障碍物。车辆倒入 B23 时，泊车进度停在 42%。继续播放到第 27 秒，确认重新规划后完成泊入，剩余距离为 0 米。点击方向盘的「面板配置」，切换到「驾驶舱」可查看速度表和踏板。

在「功能面板 → 汽车」添加「驾驶模式」「智驾功能」「智能泊车」「驾驶模式时间轴」或「接管与异常事件」。示例中 `/vehicle/adas` 以 10 Hz 报告智驾状态，3D 运动和车辆状态以 20 Hz 更新。宽屏右侧同时显示驾驶模式、方向盘转角、挡位和车速，窄屏可切换面板标签。

- 分别核对横向和纵向控制权、当前功能、执行阶段和原因。Autoware `ControlModeReport.mode`、`OperationModeState.mode` 与 Apollo `Chassis.driving_mode` 的数值 4 分别代表人工驾驶、远程运行和紧急模式。不能由挡位或低速判断自动泊车。
- 在「面板配置 → 信号映射」选目标信号与话题，输入点分字段路径和枚举，每行一组，例如 `1=SEARCHING`。先用原始消息核对车企定义。映射可保存到本机或通过 JSON 导入导出。扩展可通过 `contributes.drivingProfiles` 提供预设。
- 「扫描当前录制区间」只覆盖已加载范围，报告过期后时间轴留空。每次最多扫描 25 万条消息、128 MiB 消息内容和 2.4 万个状态区间。导出前检查是否提示部分结果。事件 JSON 中的 `log_time_ns` 为原始记录时间，`workspace_time_ns` 含对比源偏移，两者都是纳秒字符串。
- 泊车几何 `scene` 以车身中心为原点，x 向前、y 向左，距离单位米。其他坐标系需先变换。超声距离 `uss` 从车头顺时针排列，进度 `progress` 填 0 到 100。

### 多相机行车

打开[四路环视与点云](http://localhost:5183/?sample=fusion&lang=zh)，在时间轴下方点[行人过街](http://localhost:5183/?sample=fusion&t=14&lang=zh)。第 14 秒车辆已停稳，前视图和点云都能看到斑马线上的行人。点击行人投影框可以在 3D 中联动选中目标。跳到[会车](http://localhost:5183/?sample=fusion&t=24&lang=zh)可以从左侧相机看对向车辆。切换到「示例布局 → 前视投影与车速」可放大前视图。

- 四路 `800 × 450` JPEG、点云、检测目标和车速共用一段 30 秒、10 Hz 的合成街景。相机墙的「3D」可以控制整墙或单路投影。点云与目标框都在 `base_link` 下生成。
- `/cameras/{front,rear,left,right}/image` 提供按需生成的图像，同目录的 `camera_info` 提供 ROS 2 相机内参。`/tf_static` 提供四路相机外参，`/perception/objects` 提供带标识的 3D 框，`/fusion/state` 提供车速、转角、挡位、里程和事件位置。
- 投影根据几何关系绘制，可能显示被遮挡的目标。要检查 XVP 视频编解码、远程读取和 ROS 2 PointCloud2，请使用[多路视频解码](http://localhost:5183/?pkg=/samples/drive)或相应录制。

### 城市激光雷达点云

启动页搜索「点云」或 `LiDAR`，选择「城市激光雷达点云」。默认在 [3 秒街区巡航](http://localhost:5183/?sample=lidar&t=3)打开。点时间轴下方的[行人过街](http://localhost:5183/?sample=lidar&t=14)查看车辆在斑马线前停车，或跳到[会车](http://localhost:5183/?sample=lidar&t=24)观察对向车辆。要从头播放可用 [0 秒入口](http://localhost:5183/?sample=lidar&t=0)。

- 在「示例布局」中切换「反射强度」与「高度剖析」。两套布局都能对照方向盘和车速曲线。用 3D 面板的点云工具选字段、调点径、裁剪或测距，点「回中」恢复街景视角。
- `/lidar/points` 是本机合成的 `traxis.demo.PointCloud`，在 `base_link` 坐标系使用米为单位，包含 `x/y/z/intensity`。消息记录扫描参数，按播放时刻生成几何。反射强度是 0 至 255 的相对值。`/lidar/state` 提供车速、转角、挡位、里程以及行人和对向车的相对位置。
- 数据跨度 30 秒，10 Hz，含首尾共 301 帧，每帧约 23 万至 29 万点。点数指生成的输入，软件渲染回退和视锥裁剪会影响实际绘制量。街景采用合成表面采样，未模拟遮挡和传感器光学特性。此示例可用于检查视图和交互，无法验证真实 ROS 录制解码和网络吞吐。

### 七个内置信号工程

首次打开会定位到一个典型时刻。点时间轴下方的三个事件之一可暂停并跳转，切换布局时保留播放位置。需要从头播放可在链接后加 `&t=0`。每个工程在本机生成 30 秒合成消息，无需下载录制或连接设备。默认布局将 3D 与仪表并排显示。车辆场景可对照车道、邻车、模拟扫描与行驶轨迹，机械臂和全向底盘可对照末端受力、轮组和运动路径。

| 本地直达 | 默认布局 | 第二套布局 | 可以尝试 |
| --- | --- | --- | --- |
| [城市紧急制动](http://localhost:5183/?sample=aeb) | 驾驶状态总览 | 制动响应对照 | 对比 AEB 介入时的制动目标和反馈 |
| [制动能量回收](http://localhost:5183/?sample=regen) | 电池与电驱 | 单体电芯诊断 | 选择电芯，切换电压与温度，查看功率方向 |
| [六轴机械臂力控](http://localhost:5183/?sample=force) | 关节与末端力 | 六轴运动对照 | 点选关节，查看角度曲线和末端力矩 |
| [CAN 总线解码](http://localhost:5183/?sample=can) | CAN 解码台 | 报文与信号 | 选择报文和解码字段，核对高亮字节和曲线 |
| [全向底盘运动](http://localhost:5183/?sample=omni) | 全向底盘总览 | 里程计与姿态 | 对照横移速度、轮速和运动轨迹 |
| [转向与变道](http://localhost:5183/?sample=steering) | 转向控制对照 | 四轮状态监控 | 查看转向回正和前轮转角 |
| [摩托车弯道骑行](http://localhost:5183/?sample=motorcycle) | 两轮骑行总览 | 倾角与转向对照 | 比较右转、左转和制动时的车身侧倾、前轮转角和两轮胎压 |

在「城市紧急制动」或「转向与变道」中，点面板标题栏右侧的滑杆图标，打开「面板配置」。点预览图即可切换，配置随布局保存，复制出的面板可以单独调整。

- **驾驶舱**默认使用经典表盘和圆形方向盘。速度表可切到电子表，转向控件另可选方形方向盘或摩托车把。车把显示前轮转角，两种方向盘显示方向盘转角。油门和制动踏板跟随各自的百分比信号。用[加速转向](http://localhost:5183/?sample=aeb&t=12.48)、[紧急制动](http://localhost:5183/?sample=aeb&t=19.6)和[停车](http://localhost:5183/?sample=aeb&t=24)对照踏板位置。
- **车辆状态**默认显示轿车，另可选跑车、MPV、SUV、公交车、卡车和摩托车。改变车型只影响示意图。在四轮示例中切换成摩托车外观时，仍按左前、右前、左后、右后显示四路信号。
- **摩托车弯道骑行**工程有独立的 3D 两轮模型、电子表和车把。前后轮分别发布轮速和胎压。倾角由合成车速和道路曲率求得，左倾为正，右倾为负。第二套布局可在同一时间轴上对照倾角和转角。

点击左侧「布局」标签查看两套布局的轮廓和个人副本，也可以从「窗口 → 布局列表」切换。首次调整内置布局会在当前工程的「我的布局」中创建同名副本，重名自动追加递增数字。切换前可选择保存、放弃或取消。通用的原始消息和曲线面板可读取合成话题。驾驶舱、车辆状态、跟踪、电池、电芯、电机和移动底盘也可从外部消息绑定。其他配套视图仍按工程启用。CAN 示例使用内置定义，外部 DBC 与日志一起选择。

### 设备复盘工程

启动页可按机器人、飞行和航海分类，也可按设备名、英文缩写和信号搜索。以下 14 个工程均在本机按需生成 30 秒数据，每个有两套布局和三个可点击时刻。地面机器人以 100 Hz 采样，飞行与船舶以 20 Hz 采样。

这 14 个设备工程和上面的 7 个信号工程在两套布局中都直接显示 3D。可在「布局列表 → 示例布局」中选择本工程的任一推荐项。窄屏下 3D 保留在上方，其他面板在下方切换标签。高度不足的横屏窗口将 3D 和仪表标签左右并排显示。

- **镜头**默认跟随设备。「全景」查看活动区域，「近景 1:1」按模型原始比例观察部件，「自由」固定当前取景，拖动可调整。跟随时也能旋转、缩放和平移，点回中恢复取景。右上方的 2D 按钮可切换俯视。
- **场景图层**可分别开关环境、历史轨迹、规划、传感器、目标和风。没有对应数据的项不可用。镜头模式和图层开关随布局保存，支持撤销与重做。
- **飞行与航海**采用东、北、上的局部坐标。历史实线随播放头回退，航点虚线表示计划。飞行读数为相对高度，仪表另列海拔。巡航时机体或船体按界面标注的倍数放大，位置、航线、相机视锥与测深几何始终使用米。旋翼相位仅作示意。合成地形、港口与道路仅供示例使用。
- **机器人**可查看足端轨迹、支撑域、接触力与落脚目标。双臂和移动抓取支持关节、夹爪、工件和末端路径。点击可选部件或从下拉框选中，和对应专业面板对照。

| 工程 | 两套布局 | 复盘操作 |
| --- | --- | --- |
| [四足机器人偏载调平](http://localhost:5183/?sample=quad-load) | 偏载与四足支撑、关节与驱动负载 | 比较 5、13、21 秒的左右承重。载荷滑向左前方时，左前足由 78.5 N 增至 109.3 N，四脚始终着地 |
| [双足机器人换重迈步](http://localhost:5183/?sample=biped) | 双足换重与步态、落足与关节驱动 | 6 秒双足支撑。12.5 秒左脚抬起，13.5 秒右脚抬起。比较摆动足的 92 mm 离地高度与左右足力 |
| [无人机侧风纠偏](http://localhost:5183/?sample=gust-flight) | 侧风与航迹偏差、姿态与电机响应 | 15 秒侧风达到 12 m/s，飞机向东偏离航线 8 m。切换布局看横滚和电机响应，再跳至 23 秒看回正 |
| [测量船穿越浅滩](http://localhost:5183/?sample=shoal) | 浅滩测深与航速、航迹与双侧推进 | 15 秒换能器下方水深为 1.8 m，船速降至 1.2 m/s。将声呐瀑布切到波束视图，再比较左右推进转速 |
| [四足巡检](http://localhost:5183/?sample=quadruped) | 机身与四足载荷、步态与落点对照 | 在 3D 选中右后足，对照计划 12.00 秒与实际 12.08 秒，再切换到关节表 |
| [轮足越障](http://localhost:5183/?sample=wheel-leg) | 轮腿与地形、模式与滑移对照 | 对照滚动、抬腿与重新接地，查看轮速和有效半径 |
| [履带坡道](http://localhost:5183/?sample=tracked) | 机身与导航、双侧驱动对照 | 查看差速转弯的左右转速 |
| [六足行走](http://localhost:5183/?sample=hexapod) | 六足载荷、交替支撑时序 | 查看 ML 在 11.60 秒至 13.60 秒前的断采与恢复 |
| [双臂工位](http://localhost:5183/?sample=bimanual) | 双臂交接、指尖触觉与力控 | 对照夹爪握持、左右手时序和指尖压力 |
| [移动抓取](http://localhost:5183/?sample=mobile-pick) | 导航与机械臂、底盘与末端误差 | 回看停车、伸臂和抓取，核对坐标系 |
| [四旋翼巡检](http://localhost:5183/?sample=quad-flight) | 飞行仪表与航线、动力与飞控事件 | 查看起飞、航点转向和返航时的飞行模式与电机转速 |
| [固定翼航线](http://localhost:5183/?sample=fixed-wing) | 姿态与航迹、空速与高度剖面 | 在地图点航点，区分空速、地速及高度基准 |
| [双体无人船](http://localhost:5183/?sample=usv) | 航海驾驶台、差速与航迹跟踪 | 比较双推进器，切换声呐瀑布图与九波束扇形图 |
| [港口会遇](http://localhost:5183/?sample=harbor-ais) | 本船与周边船舶、AIS 目标对照 | 地图和船舶列表双向选中目标，对照最近会遇与信号过期 |

前四个工程的总览各有两条联动曲线，默认定位到第二个关键时刻。在左侧「布局列表 → 示例布局」切到另一套布局，播放位置保持不变。窄屏下部分面板会合并为标签。机器人数据按关节几何和等效支撑力生成，飞行和测深数据按预设轨迹与传感器模型生成，仅用于演示复盘操作。

原有[人形示例](http://localhost:5183/?sample=humanoid)保留全身和双臂布局，可在推荐条或布局列表中使用「支撑与平衡」。在 2.00、2.50、3.50 秒查看双支撑、右脚承重和左脚承重。此录制没有物品交接信号，交接动作见双臂工位。

### 使用自己的录制

1. 打开 XVP、MCAP 或受支持的日志。发现设备时，可先展开「识别依据」核对来源、话题与字段，再应用布局或保留当前工作区。多个机器人同时存在时，在「功能面板」添加「多设备总览」查看分组、通道覆盖和样本年龄。
2. 点击面板标题栏的滑杆，在「面板配置」指定设备、主话题和字段。可限定为单话题。输入字段路径或从列表检索，按目标字段的约定填写倍率、偏移和原单位。例如把以 m/s 记录的 `velocity.forward` 绑定至 `speed_kph` 时，倍率填 `3.6`。换算采用原值乘倍率再加偏移。原单位与坐标系是说明信息，不自动换算坐标。缺数据、过期和冲突时查面板底栏。
3. 可逐行指定部件对应关系，例如 `rear_right=RR`。已核实足序的数组可用 `0=FR` 等完整编号表。未经标定的 `foot_force` 保留原值，有牛顿单位的足力绑定到 `foot_force_N`。保存或导出布局 JSON 后可复用绑定，话题、编码或消息类型变化需重新核对。
4. 对外部录制的步态、双臂、飞行状态和 AIS 面板，可在时间轴选择设备并点击「分析前 10 秒」。分析最多 1,200 个采样时刻，列出最近 60 个事件。对比另一份 XVP 时，先在「打开 → 打开对比数据」载入，再在专业面板中切换数据来源。沿用对比窗口的偏移，B 查询时刻为主播放头减偏移。不同来源独立选中，重名或越界时暂停显示对应数据。

在 3D 中单独选择设备状态话题。除内置的 `traxis.pro.*` 状态外，本地飞行日志支持以下定位输入。可识别为飞行器且定位来源唯一时，推荐布局自动加入 3D，优先选择局部位置。

| 输入 | 条件与显示 |
| --- | --- |
| MAVLink `LOCAL_POSITION_NED` | 北、东、下转换为东、北、上。同系统、同组件的 `ATTITUDE` 或 `ATTITUDE_QUATERNION` 可补充朝向 |
| MAVLink `GLOBAL_POSITION_INT` | 需要同源、有时间戳的 `HOME_POSITION` 和相对高度。近似投影限于返航点附近 50 km，返航点更新时中断旧轨迹 |
| PX4 ULog `vehicle_local_position` | 默认实例，需 `xy_valid` 和 `z_valid`。使用同源 `vehicle_attitude`，估计器重置后重新积累轨迹 |

姿态只取位置记录时刻之前或同时、相差不超过 250 ms 的有效采样。仅有位置就显示位置点和轨迹。有姿态时增加朝向标记，机型尺寸未知时不额外生成机身。外部坐标叠加仍需明确的坐标变换。地图视场落地需标定、姿态和水平地面模型。AIS 最近会遇采用局部平面近似，最近 10 秒实测与恒速外推分开显示。声呐接受有距离间隔的归一化回波，扇形视图还需要每束的角区间。所有专业面板只供数据复盘。

### 本地专业日志

用「打开 → 打开文件」或拖放导入。以下解析在本地 Worker 执行，支持取消。单次原文件及解码后数据各限 64 MiB、最多 25 万条消息，DBC 限 2 MiB。此限制仅用于下表的日志导入。缺少全段时间戳时以每条 0.1 秒的展示间隔回放，部分缺失时对齐邻近时间戳。界面会提示代用时间、损坏帧及未支持的记录。

| 输入 | 当前范围 |
| --- | --- |
| `.tlog`、`.mavlink`、`.mavlog` | MAVLink 1/2 常用的 17 种消息，按系统与组件隔离。包括 HEARTBEAT、姿态、定位、遥控、电池和云台，详见[消息表](apps/web/src/pro/formats/mavlink.ts) |
| `.ulg`、`.ulog` | PX4 ULog 0/1，解析 F/A/D/R 结构和 L/C 日志，拒绝追加段 |
| `.nmea`、`.nmea0183`、`.ais` | 有校验和的常用 NMEA 0183 语句，AIS 分片及 1、2、3、5、18、19、24A 消息 |
| `.n2k` | CANboat CSV 或 candump 中的常用 NMEA 2000 PGN，包括 129029 快速分包 |
| `.log`、`.can`、`.candump` | candump 日志，选择文件时可同时选一份 `.dbc`，支持整数信号和简单复用 |

## 图像、视频和 3D 渲染

打开[多路视频解码](http://localhost:5183/?pkg=/samples/drive&desk=engineering)，从「工具 → 渲染监控」查看每路画面的后端、解码方式、实际更新率、CPU 提交时间、可用的 GPU 绘制耗时和回退原因。也可以按 Ctrl K 搜索「渲染监控」。监控每秒刷新，关闭窗口或切到后台时停止采样。浏览器无法可靠报告是否实际启用了硬件解码，WebCodecs 只表示解码接口。

图像、视频和相机墙的「面板配置 → 画面渲染」可选择自动、优先使用 WebGPU、优先使用 WebGL2 或仅用 Canvas 2D。选项跟随布局保存。切换后端会重画暂停帧，正在从单路画布录制的 WebM 片段会结束并保存。

| 内容 | 自动模式 |
| --- | --- |
| 3D、录制视频与实时压缩视频 | 依次尝试 WebGPU、WebGL2 和 Canvas 2D。高分辨率相机墙在 GPU 不可用时可使用 Worker。3D 使用独立的渲染设置 |
| 普通图片和相机墙缩略图 | 浏览器原生解码和显示。单图配置标注、投影或热力图时使用画布，识别到软件渲染器后用 Canvas 2D 绘制底图 |
| 投影与二维标注 | 少量图元使用 SVG，密集线条由共享画布批量绘制。叠加层独立选择后端，监控中单列显示 |

如果浏览器在 10 秒内连续两次异常丢失 WebGPU 设备，本页后续使用回退路径。重新加载页面会再次探测 WebGPU。

## 工作台皮肤与 3D 场景外观

在右上角「软件设置 → 界面皮肤」选择 Studio、[云屿](http://localhost:5183/?sample=aeb&skin=cloud)、[素纸](http://localhost:5183/?sample=aeb&skin=paper) 或 Cockpit。首次使用默认启用 Studio。云屿使用悬浮侧栏和圆角面板。素纸把窗口开关放在顶部，用暖色纸面、细线和编号区分面板。右上角的明暗按钮独立切换配色。切换皮肤保留工作区布局，原 Air 偏好和旧链接会打开云屿。

四种皮肤的 3D 面板都可在「面板配置 → 3D 外观 → 场景背景」选择暮色地平线、远景天光、中心柔光或纯色。标准场景默认使用 82% 的暮色地平线，浅色和深色各有一套渐变。

3D 面板和示例布局默认显示地面网格与坐标轴。点击画布左侧工具栏的网格图标即可切换，状态与「面板配置 → 参考元素 → 地面网格与坐标轴」同步，随布局保存。关闭网格会保留背景、车道线和轨迹。

打开[四足机器人](http://localhost:5183/?sample=quad-load)或[多路视频解码](http://localhost:5183/?pkg=/samples/drive)，点 3D 场景标题栏的设置按钮，在「面板配置」展开默认收起的「3D 外观」即可调整配色。再次收起后，已应用的配色仍然生效。默认跟随软件，也可以固定浅色、固定深色、设置自定义明暗两套环境色，或临时切到「原始数据色」。标准、线框、机械和高对比四种风格均支持明暗切换。

设置按面板随布局保存。可以复制一个 3D 面板，用两个视图对照同一时刻，也可以在「外观方案」中单独导入导出 JSON。类别依赖明确的实体语义。没有分类信息时可按话题和实际字段配置。操作示例、点云字段和渲染限制见[3D 外观指南](docs-site/zh/guide/quick-start.md#设置-3d-外观)。

## 机器人回放

运行 Web 开发服务后，在「启动页 → 机器人」点击示例，或直接打开下列链接。四套数据全为合成录制，各 16 秒。首次直达会应用对应布局，已保存的布局和分享参数优先。要重新应用，在「窗口 → 布局列表 → 示例布局」搜索相应名称。

| Web 示例 | 建议操作 |
| --- | --- |
| [移动机器人导航](http://localhost:5183/?sample=amr) | 对照占据栅格、代价地图、规划路径、实际路径、里程计和激光扫描 |
| [机械臂调试](http://localhost:5183/?sample=arm) | 点关节名称或 3D 连杆，对照反馈与指令，检查关节限位、末端位姿和六维力 |
| [视觉抓取](http://localhost:5183/?sample=grasp) | 在同一时间轴看顶视、腕部和深度图，核对夹爪、动作与奖励 |
| [双臂与人形机器人](http://localhost:5183/?sample=humanoid) | 对照左右末端轨迹、全身关节、头部相机、IMU 和双脚载荷 |

3D 的「机器人模型」可选本地 URDF 与网格文件、包内 `robot.urdf` 或模型描述话题。姿态可用 TF、关节正向运动学，或优先 TF 再由关节补全。只有 `/joint_states` 时仍需提供匹配的模型。没有可用变换或关节值时会标明缺失，模型仅用于查看。操作和限制见[机器人指南](docs-site/zh/guide/quick-start.md#机器人模型与关节数据)。

运行 `node tests/synth/check-robots.mjs` 校验四套数据。开发服务运行时可执行以下回归。

```sh
cd apps/web
node e2e/project-layout.mjs
node e2e/robot-model.mjs
node e2e/robot-indexed.mjs
node e2e/robot-preferences.mjs
node e2e/robot-workspaces.mjs
```

## 行车样例操作

![工程工作台第 15 秒的点云、多路相机测试图、曲线、日志与时间轴](docs/images/workbench.png)

上图是[多路视频解码的第 15 秒](http://localhost:5183/?pkg=/samples/drive&desk=engineering&t=15&lang=zh&skin=studio&theme=light)。相机墙里的色条和测试图用于检查多路视频解码与同步。要查看街景和目标投影，请打开[多相机行车](#多相机行车)。

用「窗口」菜单切换工作台。默认保留当前数据源的原布局。两个预设各自保存布局，切换时保留播放位置和时间轴范围。用预设旁的「返回原布局」恢复原有面板。链接同时带有 `layout` 和 `desk` 时，优先应用 `layout`。

| 入口 | 适用场景 | 操作 |
| --- | --- | --- |
| [工程工作台](http://localhost:5183/?pkg=/samples/drive&desk=engineering) | 同时检查 3D、相机、曲线和消息 | 展开话题分组，拖到面板换绑。在日志、原始消息、诊断标签间按左右方向键切换 |
| [沉浸复盘](http://localhost:5183/?pkg=/samples/drive&desk=focus) | 放大一路画面并观察其余相机 | 单击缩略图或聚焦后按 Enter 切换主画面。点面板设置按钮，在底部调整布局与画质 |

以上布局按数据源可用通道生成。两种模式共用一条时间轴，本地 MCAP 的读取窗口用于选择加载范围。面板内修改话题和设置抽屉里的绑定同步生效。修改查询条件后要重新执行才能导出。

点击面板或设置里的话题选择框，可以直接输入名称、完整路径或不连续的字符。例如输入 \`  VhStAtE  \` 可找到 \`/vehicle/state\`。搜索会忽略首尾空格和大小写，保留原话题名。按上下方向键选中候选，按 Enter 确认或直接点击。按 Esc 或点击外部可取消，筛选时保持原绑定。实时连接也允许输入尚未发现的话题。

在「布局列表 → 自动」中按数据生成复盘布局，也可以用 `Ctrl+K` 搜索「曲线」、`Plot`、话题或字段名。搜索 `speed_kph` 后选择曲线、信号分析、仪表或字段对比，会直接绑定字段。在菜单中固定常用面板后，它会排在侧栏前面。用 `Ctrl+Z` 撤销布局调整。

1. 在「相机墙」点击画面标题的下拉箭头，输入 Topic 切换相机。选择已经显示的相机会交换位置。打开面板设置，在「数据绑定」中添加相机，在「相机列表」中重命名、排序或设置主视角。也可以拖动标题交换位置，双击放大一路。也可用 Tab 聚焦相机，按 Enter 切换放大，按 `Alt+方向键` 换位。选择「只看主画面」可以卸载其余视图。
2. 在「布局列表 → 自动 → 按信号生成」打开带有「信号分析」的布局。选择 `/vehicle/state` 的 `speed_kph`，输入 `超过 30 持续 2 秒` 并查找事件。点击第三条结果，播放头跳到第 15 秒的峰值。打开「事件轨 → 循环区间」，反复查看 12.4–17.6 秒的画面。事件轨汇总当前已打开面板的信号命中、健康异常、日志警告与错误，以及当前录制的标注。

   ![信号分析找到五段车速超过阈值的区间，事件轨选中第三段，时间轴选区为 12.4 至 17.6 秒](docs/images/review-event.png)

3. 在 3D 视图检查同一时刻的点云和 TF。侧栏的「选中项详情」提供话题、字段和设置入口。时间轴的「视频与播放头偏移」按画面时间减播放头计算。相机墙的「画面间最大差」取有效画面的最晚时间减最早时间，数值为零时仍可能整体滞后。在「数据健康」检查长间隔、重复、倒序及时间偏移。相机墙的显示帧率和源消息频率是两个不同指标。
4. 用「字段对比与数组」固定前一时刻，拖动时间轴查看变化。用「多包对比」按起点、峰值或手工偏移对齐两次录制，按 `B = A − 偏移` 核对取数时刻。字段单位需手动确认，输入不同单位时会暂停差值计算。

相机墙按视频轨道和图像通道自动发现相机，无需固定的 Topic 名称。打开面板设置，勾选「包括未识别的话题」可尝试手动绑定，能否出画取决于消息格式和解码支持。关闭「自动发现相机」可固定列表。网格支持自动、2×2、3×2、3×3 和自定义行列，超出固定网格的画面可向下滚动查看。设置随工作区布局保存，支持撤销与重做。

## 打开自己的录制

选择「打开 → 连续播放多段 XVP 或 MCAP」可按记录时间排列本地文件，共用一条时间轴。每个 MCAP 分段都要有分块索引，通道、消息定义和配置需一致，记录时间不能重叠。合并索引估算超过 128 MiB 时，请分批打开或先转换为 XVP。

XVP 可同时选择最多 256 个已封存的单文件包。在线连续播放时，在仓库根目录运行 `python3 scripts/xvp-sequence.py 封存目录`，通过 HTTP 提供该目录，再用「打开 → 地址」打开其中的 **session.xvseq**。分段使用同源相对路径，要求通道匹配、时间不重叠。播放器先读各段索引，再按记录时间播放并预读下一段索引。

在时间轴的「全局事件与诊断」中，按需扫描整段录制中的断采、警告日志或多个话题的字段条件。可选择同时满足或满足任一条件。扫描遇到加载上限时会列出未完成的话题，导出前请检查覆盖范围。

另开终端，使用稳定版 Rust 构建 CLI。下面的 AVC 转码需要 ffmpeg。若要保留原始压缩图像，去掉 `--video --codec avc`。

```sh
cargo build --release -p xv-cli
target/release/xvdata convert recording.mcap -o out --video --codec avc
target/release/xvdata convert recording.mcap -o original.xvp --format bundle --compression balanced
target/release/xvdata verify original.xvp --source recording.mcap
target/release/xvdata benchmark original.xvp
target/release/xvdata validate out
target/release/xvdata serve out --port 8080
```

打开[本机录制](http://localhost:5183/?pkg=http://127.0.0.1:8080)，或在「打开 → 打开链接」输入 `http://127.0.0.1:8080`。这里的服务根目录就是 `out`。跨机器部署需要配置 HTTP Range 和跨域访问，详见[部署指南](docs-site/zh/guide/deploy.md)。

打开 **数据源 → 轨道分析**，可以直接从索引查看消息量、平均频率、数据块大小和块压缩比。分窗转换的 MCAP 只统计当前窗口。**工具 → 渲染监控** 可导出最近 60 次采样的 JSON，不包含话题名和源地址。

读取基准保留操作系统缓存。单文件末尾的中央目录截断时，可尝试恢复到新路径。仅支持条目和负载完好、未追加多代目录的包。

```sh
target/release/xvdata repair truncated.xvp -o recovered.xvp
target/release/xvdata verify recovered.xvp
```

| 数据来源 | 打开方式 |
| --- | --- |
| MCAP、ROS 1 bag、ROS 2 db3 | CLI 或[桌面端](docs-site/zh/guide/desktop.md)转换。浏览器可直接选择或拖入 MCAP 和 bag，在本机处理，不做视频转码 |
| XVP 目录、单文件 `.xvp` | 本地打开或通过 HTTP 读取。单文件可用 `convert recording.mcap -o recording.xvp --format bundle` 生成 |
| CSV、Parquet、Arrow、BLF、ASC、MF4、分段 DB3 | 在独立 Python 3.10+ 环境安装 [依赖](tools/requirements-xvimport.txt)，运行 `python3 tools/xvimport.py --help` 查看转 MCAP 参数 |
| 实时数据 | 连接 rosbridge、Foxglove Bridge 或 XVP 流，见[实时连接](docs-site/zh/guide/live.md) |

### 浏览器打开本地 MCAP

在[查看器](http://localhost:5183/)点击「打开 → 打开文件」，按 `Ctrl+O`（macOS 用 `⌘O`），或把 `.mcap` 拖入页面。文件留在本机。加载期间可取消，可从「打开」菜单中的最近记录重开，刷新页面后需要重新选择文件。`Alt+O` 打开链接输入框。

带 ChunkIndex 和重复通道定义的录制按索引分段读取，播放时由后台 Worker 转换。对于不足一秒的本地片段，最多提前准备两段。相机墙支持新旧两种字段布局的 `RawImage`，包括 UYVY 4:2:2 图像。底部时间轴覆盖整份录制，拖动、步进和选区循环可以跨段。上方显示已加载范围与读取量，也可输入相对录制起点的秒数跳转。3D 话题类型取自录制摘要，TF 按消息时间回查。无可用索引时仅支持整文件不超过 64 MiB 的 MCAP。单个块编码或解压后超过 64 MiB 时请先用上面的 CLI 转换。视频解码条件见[快速入门](docs-site/zh/guide/quick-start.md)。

连续播放索引 MCAP 时，切段不会清空低频话题。原始消息和 3D 沿用播放头之前的最近一条消息，时间与序号保持不变。图像解码完再换帧，曲线只连接已读取的真实采样。按时间跳转、重新打开或循环回到开头时重新取数。跨段消息缓存总计最多 16 MiB，优先保留小消息。

### 用 GPS 地图复盘

在仓库根目录运行 `node apps/web/e2e/lib/map-recording.mjs /tmp/gps-demo.mcap` 生成一份 30 秒的合成定位录制。输出文件须不存在。将文件拖入查看器，如未自动显示地图，选择「功能面板 → 空间 → 地图」。查看 `/gps/fix` 在 10–16 秒的定位中断，再切到 `/navigation/fused` 对照。点击轨迹可跳转到对应的记录时间。

底栏统计重复时间戳和当前加载窗口内的有效轨迹长度。点击「下一处恢复定位」可跳到断采后的首个有效点。距离统计不跨越断采和无效区间。

任意布局都能添加地图，自动绑定优先识别 `NavSatFix`、`LocationFix` 和成对的经纬度字段。带视频轨或同时包含相机和 3D 的录制保留原默认布局。工程工作台有相机墙和 3D 时，可在下方页签中找到自动识别出的地图。

在面板设置里可手动映射字段、选择坐标系与单位、叠加最多 8 路定位。长 XVP 默认显示播放头附近 5 分钟，聚焦地图后按 `Home` 可查看全程。分段 MCAP 只显示已读范围，实时源受历史缓冲限制。

默认使用离线网格。可选择本地 XYZ 瓦片目录，或在地图的图层菜单里显式启用在线底图。在线请求会向瓦片服务透露查看区域。字段示例和底图限制见[地图操作指南](docs-site/zh/guide/quick-start.md#用地图复盘-gps-轨迹)。

### 多路在线播放

给多路相机生成限宽预览轨。使用新的输出目录，转换器会读取两遍录制。

```sh
python3 scripts/camera-preview.py recording.mcap drive-web --cli target/release/xvdata --width 640
target/release/xvdata serve drive-web --port 8081
```

在查看器中打开 `http://127.0.0.1:8081`。默认稀疏读取模式下，相机墙平铺时使用预览，双击主画面切回原画。像素读数、截图和录制使用当前显示分辨率。需要逐像素检查时，在相机墙的「显示设置」中选择「原画」和「原始尺寸」。主目录和 `preview/` 要一起部署。没有预览轨或预览加载失败时使用原画。单文件包可读取包内预览轨。

### 分享复盘结果

「记录与事件库」可以按设备、标签、话题和事件检索。跨记录查询会访问匹配的源地址并读取相应信号的整个时间范围。导入陌生清单前请核对地址。分享前预览来源、时间、循环区间以及布局中的曲线字段与相机墙画质偏好。链接不带媒体或标注列表，接收方仍需录制访问权限。布局设置可能包含自定义文本，发送前请自行核对。

事件中心可跨行组合最多 8 个条件。要查询 `(A 或 B) 且 C`，在第一行表达式开头输入 `(`，第二行结尾输入 `)`，第二、三行分别选择「任一满足」「同时满足」。省略括号时先计算「且」。

清空标注需确认，删除后可撤销。浏览器缓存和写回文件分别提示。若写回失败，请从标注窗口导出 JSON。若提示未能保存，请在关闭页面前立即导出。

记录库可按本地项目分组、收藏和批量移除索引。移除不删除原始文件。团队索引只手动同步记录元数据和标注，项目分组、收藏和录像仍留在本机。分享 HTML 报告前可筛选事件、填写结论和添加截图。请检查截图中的敏感信息。

用 `python3 scripts/team-index.py /path/to/index.sqlite` 启动仅供本机使用的服务。未配置角色时，本机访问具有管理员权限。多人使用时请加 `--roles /path/to/roles.json`，例如 `{"alex":"editor","lee":"reader","sam":"admin"}`。编辑者可追加记录和标注，管理员可移除记录和恢复最近 32 个历史版本。移除某个用户的角色后，其下次请求即被拒绝。

同站点代理负责鉴权，将 `/team/recordings.json` 连同查询参数转发到 `127.0.0.1:8765`，保留 `ETag` 和 `If-Match`。代理必须覆盖客户端传入的 `X-Traxis-User` 和 `X-Traxis-Proxy`，分别写入已验证的用户 ID 和与服务环境变量 `TRAXIS_TEAM_PROXY_SECRET` 一致的随机密钥（至少 32 个 ASCII 字符）。不要向浏览器下发密钥。使用 `python3 scripts/team-index.py /path/to/index.sqlite --backup /new/snapshot.sqlite` 备份到新文件。代理转发 `If-None-Match` 和 `X-Traxis-Delta` 后，再次读取只传变化的条目，历史已过期时自动取全量。恢复前先执行 `python3 scripts/team-index.py /new/restored.sqlite --restore-from /new/snapshot.sqlite`。服务会校验快照及历史，再写入全新的数据库。核对角色后再切换服务。

#### 私有团队录制库

在自建网页工作台的「记录与事件库 → 团队索引 → 私有团队录制库」中，按文件名和标签搜索并打开录像。编辑者可以上传单文件 XVP 或带索引的 MCAP，修改自己上传录制的标签，并创建七天内有效的片段书签。管理员可删除录制。书签只对原本有权访问该录制的已登录团队成员有效。可上传不超过 512 KiB 且边长不超过 1024 像素的 PNG 缩略图。导出布局 JSON 后可上传共享，服务保留停靠结构、受支持的显示设置及话题绑定。

用 Python 3.10+ 启动可选服务。存储目录应放在源码和网站目录之外。

```sh
python3 scripts/cloud-recordings.py /srv/traxis-private --roles /etc/traxis/roles.json
```

- 服务环境变量 `TRAXIS_CLOUD_PROXY_SECRET` 使用至少 32 个 ASCII 字符的随机密钥。角色文件将验证后的用户 ID 映射为 `reader`、`editor` 或 `admin`，例如 `{"alex":"editor","lee":"reader","sam":"admin"}`。角色变更会在下次请求时生效。
- 通过带鉴权的同源 HTTPS 代理提供工作台，将 `/cloud/api/` 和 `/cloud/media/` 原样转发到 `127.0.0.1:8766`。用验证后的用户 ID 和服务端密钥覆盖浏览器传入的 `X-Traxis-User` 与 `X-Traxis-Proxy`。转发 `Range` 和 `If-Range`，关闭这些路径的中间缓存，写请求只接受已鉴权的工作台来源。按目标上传大小配置代理请求体上限和超时。
- 录像存放于主机磁盘的 `objects/`，索引和操作审计写入 `recordings.sqlite`。默认单文件上限 1 GiB、录制总空间 20 GiB，最多同时上传两个文件。可通过 `--max-upload-bytes` 和 `--quota-bytes` 调整。备份需要同时包含数据库和录像目录。已有的只读 `s3://` 数据源仍可直接打开对象存储中的录像。
- 若要分享经过筛选的副本，用 `xvdata export-mcap --topics … --t0 … --t1 … --strip-metadata` 选择 XVP 话题和时段，检查输出后再上传。该选项会省略源通道元数据、附加元数据和附件，保留话题名称、模式和所选消息内的字段。导出不包含 XVP 视频与图像轨。书签只指定播放时段。
- 对 JSON 编码话题做字段筛选时，使用 `xvdata export-mcap source.xvp --redact-json policy.json -o share.mcap`。策略示例 `{"/drive":["/speed","/actors/*/id"]}` 保留车速和每个目标的 ID。指定父级路径会保留整个子树。输出保留话题名、序列号与时间戳，脱敏通道省略原模式。每条路径至少要在导出区间命中一次。请指定新的输出路径，分享前复核保留的字段。
- 二进制话题沿用同一份白名单，执行 `xvdata export-mcap source.xvp --redact-fields policy.json -o share.mcap`。例如 `{"/odom":["/pose/pose/position/x"]}` 只保留 ROS 位姿的 x 坐标。二进制输入需包含匹配的定义，支持带描述符的 Protobuf、ROS1 .msg、ROS2 .msg 普通 CDR1/CDR2，以及 ROS2 IDL 的 CDR1/CDR2（含 PL_CDR 和 PL_CDR2）。输出 MCAP 使用 JSON 通道，并省略源 schema、元数据和附件。[MCAP 导出选项](docs-site/zh/reference/cli/export-mcap.md)

新上传录制会尝试自动生成缩略图。将 `--analysis-cli` 指向已安装的 `xvdata`，并安装 FFmpeg 和 `prlimit` 可生成相机预览。XVP 使用索引中的 H.264、HEVC、JPEG 或 PNG 帧，无法解码时生成通道概览。支持索引的 MCAP 可读取 ROS 压缩图像。无法生成缩略图时仍可播放录制，上传者可补传 PNG。

已有录制可以先按名称或标签筛选，再点击「补生成缩略图」。编辑者可处理自己上传的录制，管理员可处理筛选范围内的所有录制，每批最多 16 份。列表自动刷新处理状态，已保存的缩略图会保留。S3 对象补生成上限为每份 512 MiB。

在录制条目的「消息正文检索」中可搜索已索引的 JSON、UTF-8 文本和受支持的 ROS .msg 字段，点击匹配项可定位回放。已配置 `--analysis-cli` 且安装 `prlimit` 时，新上传会排队建立索引。已有录制由上传编辑者或管理员建立索引。每份录制上限为 512 MiB 和 5 万条消息，每次最多展示 50 条命中，并报告跳过和部分扫描情况。备份录制时应一并保护私有索引库。

私有库的「跨录制正文检索」可在团队已有的正文索引中搜索，也可以按录制名称或标签缩小范围。结果显示录制、话题、命中片段和播放位置，并报告已索引及部分索引的录制数量。需要纳入未索引的录制时，从对应条目建立索引。

如需将新上传的录制保存到私有 AWS S3 或 S3 兼容桶，在服务环境安装 `boto3>=1.36,<2`，并配置桶名和专用前缀。服务通过 AWS SDK 凭据链取得凭据。请为该前缀授权读取、上传、中止分段上传及删除权限，并保留桶的私有访问权限。

```sh
python3 scripts/cloud-recordings.py /srv/traxis-private --roles /etc/traxis/roles.json \
  --s3-bucket private-recordings --s3-prefix team-archive
```

使用其他供应商时，通过 `--s3-endpoint` 指定服务的 HTTPS 地址，通过 `--s3-region` 指定区域。Cloudflare R2 使用 `auto`。服务先在本地暂存并校验上传文件，播放时通过原有鉴权按字节范围读取桶内数据。现有磁盘录制可继续播放。备份请同时包含 SQLite 索引、磁盘录制和桶内对象。每个库由一个服务进程维护。对象清理失败时保留待办和空间配额，以相同 S3 配置重启服务可重试。进程崩溃后未完成的分段上传也受桶的生命周期策略管理。[AWS SDK 凭据](https://docs.aws.amazon.com/boto3/latest/guide/credentials.html) · [Cloudflare R2 的 S3 地址](https://developers.cloudflare.com/r2/api/s3/api/)

### [插件商店](https://traxis.zeadix.com/zh/plugins/)

在「工具 → 扩展」安装或更新 API 3 扩展。已有插件时启动会检查官网目录，离线显示随软件附带的目录。点击更新后校验包的 SHA-256，再替换旧版本。

地图面板的图层菜单可选天地图，填写临时浏览器 tk 后启用 WMTS 底图。Google 地图、高德和百度支持**手动获取当前 GPS 位置静态图**，需要用 Node.js 22.18+ 启动本机服务并配置各自的密钥。取图会向地图商发送位置，可能计费。OSM 和 NASA 无需密钥。

```sh
node website/public/map-bridge.mjs
```

## 工作台扩展

工作台仅加载明确声明 API 3 的 `.xvext` 包。清单中必须填写 `"engines": ">=3.0.0"` 或其他受支持的 3.0.0 声明。旧版包需适配后重新打包，启动时会跳过不符合要求的已安装包。

主页面不提供脚本扩展入口。原有脚本示例已迁入注册表。在 **工具 → 扩展** 中安装 **通道消息** 可以搜索话题、查看 JSON 并跳回打开时刻，安装 **原点标记** 可在 3D 场景查看原点球体。旧布局里的脚本面板需重新添加为包面板。

在 **工具 → 扩展** 中安装内置的 **Signal Lab**，无需下载录制或连接设备。

1. 在 **打开** 菜单中输入链接 `lab:wave`，可以回放 301 条合成消息。也可打开内容为 `[1,2,3]` 的本地 `.labdata` 文件。
2. 从 **窗口** 打开 **信号检查**，按 `Ctrl+K` 搜索 `Signal Monitor` 添加功能面板。在原始消息面板中切换 `/lab/value` 和 `/lab/squared`，查看解码结果和派生值。
3. 展开扩展卡片的 **入口、配置与运行统计**，勾选 **允许一级菜单、顶栏按钮和快捷键**。宽屏会出现 **Signal Lab** 菜单，`Ctrl+Alt+J` 打开详情。窄屏可通过 **工具** 找到相应命令。
4. 在软件设置中试用海蓝皮肤和西班牙语预览。缺少的译文回退到英文。可在扩展管理中停用、卸载、调整显示顺序或限制来源。

在仓库根目录生成 API 3 示例项目和编辑器类型声明，修改后通过 **工具 → 扩展 → 从文件安装** 加载 `dist` 下的包。

```sh
node packages/create-xvdata-extension/index.mjs my-lab --template workbench
node my-lab/pack.mjs
```

自建插件与 Signal Lab 并用时应修改协议名及文件后缀。插件运行在沙箱内，一级菜单和快捷键需用户开启。注册表摘要校验包内容，作者字段由插件声明。只安装来源可信的包。详见[扩展参考](docs-site/zh/reference/extensions.md)。

## 代码与数据流

| 环节 | 主要位置 | 职责 |
| --- | --- | --- |
| 录制导入 | [crates](crates/) 下的 xv-mcap、xv-rosmsg、xv-convert、xv-codec-video | 解析录制与消息，将结构化数据分块，可选生成视频轨 |
| 存储与查询 | xv-format、xv-bundle、xv-io、xv-query | 目录包和单文件包共享索引语义，按时间、通道和字节范围读取 |
| 浏览器 | xv-wasm、xv-convert-wasm、[apps/web](apps/web/) | 读取或转换数据，调度播放、解码视频、绘制场景和联动面板 |
| 工具与集成 | [CLI](crates/xv-cli/)、[桌面端](apps/desktop/)、[嵌入式查看器](packages/viewer/)、[Python](crates/xvdata-py/)、[MCP](crates/xv-mcp/) | 批处理、本地查看、应用嵌入及编程访问 |

**深入使用**　[中文指南](docs-site/zh/guide/quick-start.md) · [English guide](docs-site/guide/quick-start.md) · [迁移](docs-site/zh/guide/migrate.md) · [性能调优](docs-site/zh/guide/performance.md) · [排障](docs-site/zh/guide/troubleshooting.md) · [嵌入](docs-site/zh/guide/embed.md) · [扩展 API](docs-site/zh/reference/extensions.md) · [XVP 格式](docs/format-spec.md)

**参与项目**　[贡献指南](CONTRIBUTING.md) · [版本策略](docs/versioning.md) · [更新记录](CHANGELOG.md) · [安全报告](SECURITY.md)

## 开源许可

traxis 采用 [MIT 许可证](LICENSE)，允许商业使用、修改和分发。分发软件副本或其中的重要部分时，请保留原版权声明和许可文本。

第三方组件按各自的许可证分发，详见 [NOTICE](NOTICE)、[Rust 依赖清单](licenses/rust.md)和 [Web 依赖清单](licenses/web.md)。

[English](README.md)　·　**简体中文**　·　[Deutsch](README.de.md)　·　[日本語](README.ja.md)
