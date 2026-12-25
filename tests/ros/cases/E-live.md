# E 组：实时连接（8 条）

被测：`apps/web/src/ros/live.ts`（rosbridge）+ `xvp-live.ts`（XVP 流）
执行：`node e2e/live-connection.mjs`、`node e2e/xvp-live.mjs`

| ID | 用例 | 协议 | 预期 |
|---|---|---|---|
| E1 | rosbridge 连接 | WS | 状态 open |
| E2 | 订阅/退订 | rosbridge | 只收订阅 topic；退订后停止 |
| E3 | 消息频率 | rosbridge | 面板显示 Hz（±10% 准确） |
| E4 | 断线重连 | rosbridge | 指数退避重连，订阅自动恢复 |
| E5 | XVP 流握手 | XVP | HELLO → HELLO_ACK（pkgId/时间范围） |
| E6 | XVP 索引增量 | XVP | INDEX_DELTA 应用后通道/块计数正确 |
| E7 | XVP 块接收 | XVP | BLOCK 落内存后 `raw_message` 可读 |
| E8 | 高频背压 | 两者 | 1000Hz 下 UI 不卡（rAF 合并），无内存泄漏 |

## 高频压测

```bash
# 1000Hz 发布
ros2 topic pub -r 1000 /test/hz std_msgs/msg/Int32 "{data: 1}"
# 观察：面板 Hz 稳定、CPU < 30%、内存不增长
```
