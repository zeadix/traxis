# B 组：数据源（10 条）

被测：`xv-rosmsg::bag` / `chunk` / `db3` + `xv-convert::rosimport`
执行：`cargo test -p xv-rosmsg -p xv-convert`

| ID | 用例 | 输入 | 预期 |
|---|---|---|---|
| B1 | bag 魔数校验 | `#ROSBAG V2.0\n` | 通过；非法魔数报错 |
| B2 | bag 记录流 | connection + msg 记录 | conn(u32)/topic/type/definition 正确 |
| B3 | bag 时间戳 | `time` 字段 sec+nsec | 纳秒 = sec×1e9+nsec |
| B4 | chunk 无压缩 | compression=none | 直接读出记录序列 |
| B5 | chunk lz4 | lz4 压缩 | 解压后记录完整 |
| B6 | chunk bz2 | bz2 压缩 | 解压后记录完整（feature 开启时） |
| B7 | db3 topics | sqlite topics 表 | id/name/type/serialization_format 正确 |
| B8 | db3 消息 | messages 表 | 按 timestamp 升序；topic 过滤生效 |
| B9 | db3 时间范围 | MIN/MAX(timestamp) | 返回纳秒区间；空表返回 None |
| B10 | bag → MCAP 归一化 | 最小 bag | 产出 MCAP 可被 `xv-mcap::read_summary` 读回（topic/schema/消息数一致） |

## 数据文件

`fixtures/simple.bag`、`simple_lz4.bag`、`simple_bz2.bag`、`simple.db3`
（由 `scripts/gen_test_data.sh` 生成）
