# D 组：格式转换（6 条）

被测：`xvdata convert`（bag/db3 → XVP）

| ID | 用例 | 命令 | 预期 |
|---|---|---|---|
| D1 | bag → XVP 目录包 | `xvdata convert simple.bag -o out.xvp` | 生成 manifest/index/tracks；`inspect` 可读 |
| D2 | db3 → XVP | `xvdata convert simple.db3 -o out.xvp` | 同上 |
| D3 | 消息守恒 | 对比源消息数 | XVP `message_count` 与源一致 |
| D4 | 时间范围守恒 | 对比 start/end | 纳秒级一致 |
| D5 | topic 守恒 | 对比 topic 列表 | 全部保留，编码字段正确 |
| D6 | 转换中断可读 | 转换中 kill -9 | 已写部分可被 `inspect` 打开（XVP 流式索引特性） |

## 执行

```bash
tests/ros/scripts/run_all.sh --group D
```
