# A 组：消息类型系统（12 条）

被测：`crates/xv-rosmsg`（.msg 解析 + 表驱动 CDR/ROS1 解码）
执行：`cargo test -p xv-rosmsg`

| ID | 用例 | 输入 | 预期 |
|---|---|---|---|
| A1 | 基础类型解析 | 含 13 种基础类型的 .msg | 字段数/类型正确；`byte`→int8、`char`→uint8 |
| A2 | 定长数组 | `float32[3] arr` | `ArraySpec::Fixed(3)` |
| A3 | 变长数组（ROS1） | `int32[] v` | `ArraySpec::Variable` |
| A4 | ROS2 sequence | `sequence<float64> d` | Variable，基类型 float64 |
| A5 | 有界字符串 | `string<=32 s` | 基类型 string，**不误判为常量** |
| A6 | 常量跳过 | `int8 OK=0` 行 | 不产生字段 |
| A7 | 嵌套类型 | 自定义 `Pose` 被 `Wrapper` 引用 | 注册表可解析；解码为嵌套对象 |
| A8 | Header 内置 | 未显式提供 Header 定义 | 自动注入 `uint32 seq / time stamp / string frame_id` |
| A9 | CDR 对齐 | float32+int32[2]+string 混合 | 4/8 字节对齐正确，字符串去尾 NUL |
| A10 | ROS1 无对齐 | 同结构 ROS1 序列化 | 逐字段正确（无 padding） |
| A11 | 大端 CDR | 封装头 `0x00,0x00` | 按大端解析正确 |
| A12 | 截断/未知类型 | 任意前缀截断、未注册类型 | 返回 `Err`，**不 panic**（全长度遍历） |

## 边界与异常

- 空 .msg → 0 字段
- 深度嵌套（>8 层）→ 正常解码（无深度限制）
- 超长字符串（>1MB）→ 正常
- 数组长度伪造（声明 1e9，数据不足）→ 越界检查拒绝
