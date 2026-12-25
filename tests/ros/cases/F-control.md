# F 组：发布/服务/参数（6 条）

被测：`LiveConnection.publish/callService/setParam/getParam`
执行：`node e2e/live-control.mjs`

| ID | 用例 | 操作 | 预期 |
|---|---|---|---|
| F1 | 发布 topic | 发送 `geometry_msgs/Twist` | ROS 侧 `ros2 topic echo` 收到 |
| F2 | 发布 JSON 校验 | 输入非法 JSON | 行内提示「JSON 无效」，不发送 |
| F3 | 调用服务 | `/rosapi/topics` | 返回 topic 列表并显示 |
| F4 | 服务错误 | 不存在的服务 | 显示错误信息（不崩溃） |
| F5 | 设置参数 | `/use_sim_time=true` | `ros2 param get` 确认生效 |
| F6 | 读取参数 | `/use_sim_time` | 显示返回值 |

## 安全边界

- 未连接时所有控制按钮为 no-op（不抛错）
- 发布内容原样透传，无隐式转换
