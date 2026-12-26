---
title: XVP 格式规范
outline: [2, 3]
---

| 项 | 内容 |
| --- | --- |
| 版本 | 2（FORMAT_VERSION = 2） |
| 状态 | 实现中（参考实现：`crates/xv-format`、`crates/xv-bundle`） |
| 参考测试 | `format/golden/`（写入器的逐字节向量）、`format/conformance/`（读取器的一致性向量，`xvdata validate --conformance`）、各 crate 测试 |

XVP（xvdata Package）是面向静态 HTTP 分发与本地随机访问设计的回放包格式。核心思想：**把全部寻址信息（块表/GOP 表/帧表）离线固化进一个可整体下载的小索引文件，压缩只发生在最小独立单元（cell/GOP）**。

## 1. 物理外壳

同一逻辑包有两种物理外壳，`index.bin` 逐字节相同：

### 1.1 外壳 A：目录包（CDN/对象存储分发的正主）

```
<package>/
├── manifest.json        # 最后写入（原子发布哨兵）
├── index.bin            # 主索引，magic XVIDX002
├── .build-complete      # 内容 b"ok"
├── dicts/
│   └── dict-<track_id>.zdict
└── tracks/
    └── track-NNN-pack-NNNNN.bin   # magic XVPAK002
```

### 1.2 外壳 B：单文件 bundle（`.xvp` 文件）

ZIP 容器，**store 方法（条目零压缩）**，ZIP64 强制启用。条目名与目录包路径一一对应。远程加载 = HEAD 取 Content-Length -> 偏移 Range 取尾部中央目录（≤128KB）-> Range 取 `index.bin` -> 之后与目录包寻址完全一致。本地 mmap 零解压。禁止任何整流压缩外壳（tar.gz/deflate zip）。

### 1.3 识别（基于内容，后缀仅是提示）

- 字节流以 `PK\x03\x04` 开头且含 `manifest.json`/`index.bin` 条目 -> bundle
- 文件系统目录且含 `index.bin`（magic `XVIDX002`）-> 目录包
- JSON 且 `format:"xvlink"` -> 指针文件（`{"format":"xvlink","version":1,"kind":"dir|bundle|remote","path"|"url","label"}`）
- `.xvp` 用于 bundle 文件与目录包目录名；`.xvlink` 用于指针文件

### 1.4 sidecar（随包文件）

随包分发的小文件，不属于包的数据；两种外壳里位置一一对应：

| 文件 | 内容 | Web 端用途 |
| --- | --- | --- |
| `annotations.json` | 审查点标注（数组） | 打开包时自动读入；有本地目录句柄时自动写回 |
| `layout.json` | 工作台布局（v2，见 §6.3） | 包的默认布局 |
| `robot.urdf` | 机器人模型（XML） | 3D 面板的模型图层 |

- 目录包：放在包目录下（`<package>/annotations.json`）。
- 单文件 bundle：根上的**同名条目**，远程打开时按条目区间读取，不必整包下载。
  - 目录包里有的话，`write_bundle` 封包时带进去（排在 `manifest.json` 之后）。
  - 事后增删改用 `xvdata sidecar <pkg.xvp> list | get | set | rm`：只重写文件尾部的中央目录，
    多大的包都只写几 KB。旧的中央目录与被替换下来的旧版本留在文件里成为死数据（读者只认最后一份目录），
    所以改过 sidecar 的包不再是逐字节确定的产物（重新封包可以复原）。
  - 写入中途被打断时文件仍是改动前的内容：`<包>.journal` 记着改动前的文件长度，下次再改时先截回去。
- 单文件包没带 `robot.urdf` 条目时，Web 端退回「与包文件同级的 `robot.urdf`」（早期约定）。

## 2. 公共约定

- 所有多字节整数**小端**；时间均为纳秒（Unix epoch 或设备相对时钟）
- 字符串 = `u32 字节长度 + UTF-8 字节`
- varint = 无符号 LEB128；zigzag varint = zigzag 后的 varint（有符号数）
- CRC32 = IEEE（zlib CRC32，`crc32(b"123456789") == 0xCBF43926`）
- 轨道类型 kind：0=video 1=image 2=pointcloud 3=midrate 4=state
- 压缩码：0=none 1=zstd 2=zstd+字典 3=meshopt 4=draco 5=逐消息编码（WebP/JXL 等）
- 块标志：bit0 keyframe-start，bit1 single-message，bit2 has-cell-table
- 未入轨通道 track_id = `0xFFFFFFFF`

## 3. index.bin（主索引）

### 3.1 头部（80 字节，magic `XVIDX002`）

| 偏移 | 类型 | 字段 |
| --- | --- | --- |
| 0 | 8B | magic `XVIDX002` |
| 8 | u16 | format_version = 2 |
| 10 | u16 | header_length = 80 |
| 12 | u64 | source_file_size（源 MCAP 大小；0 = 非文件源） |
| 20 | u64 | start_time_ns |
| 28 | u64 | end_time_ns |
| 36 | u32 | track_count |
| 40 | u32 | block_count |
| 44 | u32 | channel_count |
| 48 | u32 | schema_count |
| 52 | u64 | gop_count |
| 60 | u64 | frame_count |
| 68 | u32 | dict_count |
| 72 | u64 | index_length（= 文件总字节数，自校验） |

### 3.2 正文（顺序编码，头后依次）

**Schema 表**（按 schema_id 升序去重）：`u32 数量`；每条：`schema_id u16, name str, encoding str, data(u32 len + bytes)`。schema 数据逐字节透传源文件（ros2msg/protobuf FileDescriptorSet 等）。

**Channel 表**（按 channel_id 升序）：`u32 数量`；每条：`channel_id u16, topic str, schema_id u16, message_encoding str, track_id u32`。

**Track 表**（按 track_id 升序）：`u32 数量`；每条：

```
track_id u32, kind u8
channel_ids: uvarint 数量 + u16[]
block_first u32, block_count u32        # 指向块表（绝对下标）
gop_first u32, gop_count u32            # 指向 GOP 表
frame_first u64, frame_count u64        # 指向帧条目区
block_target_ms u32
declared_bitrate uvarint                # bytes/s
gop_ns u64                              # 名义 GOP 时长（视频/图像轨）
codec str                               # "hevc"|"avc"|"av1"|"zstd"|"zstd-dict"|"meshopt"|"draco"|"webp"|"jxl"|""
codec_config str                        # JSON：crf/preset/gop/quant/scale/ffmpeg_version...
extradata u32 len + bytes               # avcC/hvcC（视频轨）；空 = 无
dict_id u32                             # 0 = 无字典
```

**Block 表**：`u32 数量`；每条按序编码（**同轨相邻条目使用增量**，轨内首条为绝对值）：

```
track_id u32                            # 每条显式携带（校验用）
pack_path_id uvarint                    # 绝对值，指向文件路径表
pack_offset uvarint                     # 轨内 delta；轨内首条或 pack 滚动时绝对
block_length uvarint                    # 绝对（块总字节数 = 头 + cell 表 + 负载 + 二级索引）
start_time_ns uvarint                   # 轨内 delta（相对前一条 end_time）；首条绝对
duration uvarint                        # end - start
message_count uvarint / uncompressed_size uvarint / stored_size uvarint   # 绝对
compression u8 / flags uvarint / crc32 u32
```

**GOP 表**（仅视频/图像轨；按轨分组连续存放，Track 表的 gop_first/gop_count 定位）：每条：

```
start_pts_ns uvarint    # 轨内 delta（相对前一 GOP 的 start_pts）；轨内首条绝对
frame_count uvarint
pack_path_id uvarint    # 绝对
pack_offset uvarint     # 绝对（GOP 负载在 pack 内的字节偏移）
byte_length uvarint     # GOP 总字节数
```

**帧条目区**（按轨、按 GOP 顺序连续；解码器按「轨道 -> GOP -> frame_count」逐组消费）：

```
每帧：
  pts_delta uvarint     # GOP 内首帧：相对该 GOP start_pts；后续：相对前一帧 pts
  dts_minus_pts zigzag varint
  byte_offset uvarint   # GOP 内首帧：不存储，隐含 0；后续：相对前一帧的 delta
  byte_length uvarint   # 该帧在 GOP 负载内的字节数
  flags u8              # bit0 keyframe（GOP 首帧必为 1）
```

**Dict 表**：`u32 数量`；每条：`dict_id u32, file_path_ref uvarint, length uvarint`。

**文件路径表**（最后）：`uvarint 数量` + str 列表（tracks/ 与 dicts/ 统一编址）。

### 3.3 帧负载编码（视频/图像轨）

帧字节 = 一个访问单元 = 连续的若干 NAL 单元，每个 NAL 前置 `u32 长度（小端）+ NAL 字节`。解码器配置（avcC/hvcC）取自 Track 表 extradata。GOP 负载 = 帧字节按帧条目顺序拼接。

## 4. Pack 文件（magic `XVPAK002`）

8 字节头 `XVPAK002`，其后块（`XVBLK002`）顺序追加，无 footer。Pack 属于单轨；块不跨 pack；目标 128MiB 滚动；发布走 `.partial` + fsync + rename。

## 5. 块结构（magic `XVBLK002`）

### 5.1 块头（96 字节）

| 偏移 | 类型 | 字段 |
| --- | --- | --- |
| 0 | 8B | magic `XVBLK002` |
| 8 | u16 | format_version = 2 |
| 10 | u16 | header_length = 96 |
| 12 | u32 | track_id |
| 16 | u8 | flags |
| 17 | u8 | compression |
| 18 | u16 | reserved = 0 |
| 20 | u64 | start_time_ns |
| 28 | u64 | end_time_ns |
| 36 | u32 | message_count |
| 40 | u64 | uncompressed_size |
| 48 | u64 | stored_size |
| 56 | u64 | cell_table_offset（相对块起点；无 = 0） |
| 64 | u64 | cell_table_length |
| 72 | u64 | secondary_index_offset（相对块起点） |
| 80 | u64 | secondary_index_length |
| 88 | u32 | payload_crc32 |
| 92 | u32 | header_crc32（块头前 92 字节的 CRC32） |

- `payload_crc32`：未压缩负载（cell 轨 = 各 cell 未压缩字节顺序拼接；视频轨 = 存储负载）的 CRC32

### 5.2 块内布局

```
[块头 96B][cell 表][负载][二级索引]
```

- **视频轨块** = 一个或多个完整 GOP；payload = 长度前缀 NAL 流；`compression=0`；无 cell 表；二级索引省略（帧表在 index.bin）
- **图像轨块** = 逐消息独立编码（WebP/all-intra HEVC 等，compression=5），复用 GOP/帧表机制（每帧皆 keyframe）
- **midrate/state 轨块** = cell 结构
- **pointcloud 轨块** = 逐消息 meshopt/Draco 缓冲（compression=3/4）或原样 + zstd 字典（无损模式）

### 5.3 cell 表与负载（midrate/state 轨）

非视频轨负载按**通道分组**为 cell：cell 内消息时间连续、单一通道、未压缩 ≤64KiB；cell 各自独立压缩（可带轨字典）后顺序拼接为负载区。cell 表置于块头之后（可单独 Range 拉取）：

```
cell_count uvarint
每 cell：
  channel_id u16
  message_count uvarint
  start_time_delta uvarint    # 相对块 start_time
  duration uvarint
  uncompressed_size uvarint
  stored_size uvarint
  payload_offset uvarint      # cell 间 delta；首个绝对（负载区内偏移）
```

**cell 内消息帧**（前缀 26 字节）：

```
channel_id u16, sequence u32, log_time_ns u64, publish_time_ns u64, data_len u32, data
```

**二级索引**（块尾；非视频轨每条消息一条）：

```
channel_id uvarint
log_time_delta uvarint      # 相对块 start_time
cell_id uvarint
offset_in_cell uvarint      # cell 内绝对偏移（指向消息前缀起点）
message_length uvarint      # data 字节数（不含 26 字节前缀）
flags uvarint
```

## 6. manifest.json（最后写入）

u64 一律十进制字符串。字段：

```json
{
  "format_version": 2,
  "generator_version": "xvconvert 0.2.0",
  "source": { "file_size": "...", "fast_hash": "...", "full_sha256": "..." },
  "index": { "path": "index.bin", "size": "...", "sha256": "..." },
  "time": { "start_ns": "...", "end_ns": "..." },
  "tracks": [ { "track_id": 0, "kind": "video", "codec": "hevc",
                "codec_config": {...}, "channel_ids": [...], "block_target_ms": 500,
                "declared_bitrate": "...", "lossy": true } ],
  "conversion": { "argv": [...], "ffmpeg_version": "...", "xvdata_version": "..." },
  "package_bitrate": "...",
  "message_count": "...", "block_count": "...", "gop_count": "...", "frame_count": "..."
}
```

有损轨必须出现在 `tracks[].lossy=true` 并携带完整转码参数（可追溯，NFR-11）。

### 6.1 channels（v2.1 追加，向后兼容）

转换器在 manifest 末尾追加 `channels` 数组，为前端提供 index.bin 之外的通道元数据
（schema 名不进入 index 二进制，避免改动块格式与 golden fixtures）：

```json
"channels": [ { "id": "62", "topic": "/planning/scene/objects",
                "message_encoding": "json", "schema_name": "foxglove.SceneUpdate",
                "paths": ["entities.0.cubes.0.color.r", "…"] } ]
```

- 读取方必须容忍该字段缺失（旧 manifest）；
- wasm 侧经 `XvpPackage::load_manifest` 注入，`channels_json` 以 `schemaName`/`paths` 字段透出；
- `paths` 为 json 通道首条消息的数值叶子路径采样（≤32 条、深度 ≤8，"a.b.0.c" 形式），
  供 Plot 路径预填；serde_json BTreeMap 键序 + 数组序号 → 输出确定性（P-12）。

### 6.2 转换期预计算字段（v2.2 追加）

```json
"channels": [{
  "id": "62", "topic": "/planning/scene/objects", "message_encoding": "json",
  "schema_name": "foxglove.SceneUpdate",
  "paths": ["entities.0.cubes.0.color.r"],
  "summaries": [{ "path": "size", "min": 0, "max": 1024, "samples": 100 }],
  "recommendedPanel": "scene3d",
  "sceneBounds": [-0.9, -0.9, 0, 3.7, 0.9, 0]
}]
```

| 字段 | 说明 |
| --- | --- |
| `paths` | json 数值叶子路径（≤32，深度 ≤8） |
| `summaries` | 每路径均匀采样（≤100 点）的 min/max/samples → Plot 零扫描预览 |
| `recommendedPanel` | 推荐面板类型（schema 名优先，退化到 topic/内容启发式） |
| `sceneBounds` | SceneUpdate 的 AABB（lines/triangles points + cubes pose 采样）→ 相机自动适配 |

全部字段可缺失（旧包兼容）；输出确定性（BTreeMap 序 + 采样步长固定）。

### 6.3 布局分发（layout.json / ?layout=）

工作台布局（v2：外层单例窗口 + 内层面板画布）可序列化为 JSON：

```json
{ "version": 2,
  "outerWindows": { "workspace": { "id": "workspace", "title": "工作区" } },
  "outerTree": { "type": "split", "direction": "row", "children": ["workspace", "settings"] },
  "inner": { "version": 1, "windows": { "plot-1": { "id": "plot-1", "type": "plot", "bindId": null, "title": "Plot" } }, "tree": "plot-1" } }
```

优先级：`?layout=<base64url|URL>` > localStorage `xv-layout:<pkg>` > `<pkg>/layout.json` > 默认种子。
base64url 使用 UTF-8 编解码（中文标题需要）。

### 6.4 转换来源与 MCAP 附加记录

[提案 0002](https://github.com/zeadix/traxis/blob/main/docs/rfcs/0002-recording-provenance.md) 在现有索引之外记录以下可选信息。没有这些信息的旧包仍可打开。

- `source.full_sha256` 是整个源文件的 SHA-256 小写十六进制摘要。`source.message_count` 是源消息数的十进制字符串，独立于顶层输出消息数。`source.recipe` 用来区分转换参数和转换器版本，读者只比较其值，无需自行推导。
- `source.channel_metadata` 将十进制通道 ID 映射到原始字符串键值表。附加记录存在时，`source.auxiliary_sha256` 指向同一包根目录下 `source-records.bin` 的 SHA-256 小写十六进制摘要。预览子包相对于自己的清单解析。
- 附加文件按源顺序连续写入 MCAP 数据区的顶层 Attachment 和 Metadata 记录。每条完整保留原操作码、8 字节小端长度和原始内容，不含文件魔数、索引、额外分隔符或对齐填充。不得将附件名称作为文件路径。声明了摘要时，附加文件丢失、截断或摘要不匹配必须报错。
- 目录包和单文件的附加文件字节一致。按来源验证需要明确提供完整源文件，缺少来源摘要时不能报验证成功。逐条还原需要原始消息，转码后只保留派生帧的轨道无法还原。

### 6.5 可选的视频重复页提示（RFC 0003）

原生转换器可以在清单中写入 `videoPages`。这是 [RFC 0003](https://github.com/zeadix/traxis/blob/main/docs/rfcs/0003-shared-video-pages.md) 的可选优化。每条轨道仍有完整的视频字节，目录包和单文件使用相同的表。没有提示或不支持提示时照常按索引读取。

- 对象的键为完整页的 SHA-256 小写十六进制摘要，值为至少两个 `[pack 相对路径, 页号]` 的数组。页长为 65,536 字节，页号从对应 pack 开头按零计数，单文件也按条目内偏移计算。只登记整个页位于 GOP 负载内的页，跳过第 0 页、头部、非完整页。表中每个位置唯一，最多 4,096 个位置。
- 读取只复用同一录制中已经请求的内容。页长度和摘要必须与清单一致。保留各轨自己的索引、时钟、头部和解码器。不得根据提示打开新的资源，也不得据此省略对原始 pack 的完整性校验。
- 表无效、功能不可用或共享失败时回到原轨道取数。对未读取的目标页，提示依赖发布者清单的正确性。发布前可用 [生成向量检查器](https://github.com/zeadix/traxis/blob/main/format/conformance/video_pages.py) 逐处核对。提示增加少量清单开销，不改变视频码率。

## 7. XVP 流式实时协议（XVP/1）

实时场景（ROS 直连、机器人边录边看）下，XVP 以**流式**形式传输：与离线包共用块格式
（XVBLK002 字节完全相同），但索引用**追加式增量**代替一次性快照。

> 设计目标：实时与离线**同一读取器**。`Xv pPackage`（离线）与流式读取器共享
> `BlockHeader::decode` / `decode_cell_table` / `read_channel_messages`，无第二套解码路径。

### 7.1 传输层

WebSocket 二进制帧，每条消息：

```text
[u8 op][u32 payload_len][payload]
```

| 方向 | op | 名称 | 载荷 |
|---|---|---|---|
| C→S | 1 | HELLO | `{version u16, pkg_id str, since_index_seq u64}` |
| C→S | 2 | SUBSCRIBE | `{channel_ids u16[], t0 u64, t1 u64}`（t1=0 表示跟随最新） |
| C→S | 3 | SEEK | `{t u64}` |
| C→S | 4 | UNSUBSCRIBE | `{channel_ids u16[]}` |
| C→S | 5 | PING | `{}` |
| S→C | 16 | HELLO_ACK | `{pkg_id str, start_ns u64, end_ns u64, live bool}` |
| S→C | 17 | INDEX_DELTA | 一条或多条 §7.2 记录（原样字节） |
| S→C | 18 | BLOCK | `{pack_path_id u64, offset u64, block bytes}` |
| S→C | 19 | STATUS | `{state: 0=live,1=ended,2=error, detail str}` |

**BLOCK 的 `block bytes` 就是离线块文件中的 XVBLK002 块**——按需加载 + 视锥/预算裁剪
在客户端进行，服务端只按订阅集合过滤通道。

### 7.2 增量索引 XVIDXS001

文件头（12 字节）：

```text
"XVIDXS01"            ; 8 字节魔数
u16 version = 1
u16 header_len = 12
```

随后是记录序列，每条：

```text
[u8 op][u32 payload_len][payload]
```

| op | 名称 | 载荷 |
|---|---|---|
| 1 | ADD_SCHEMA | `u16 schema_id, str name, str encoding, bytes data` |
| 2 | ADD_CHANNEL | `u16 channel_id, str topic, str message_encoding, u16 schema_id, u32 track_id` |
| 3 | ADD_TRACK | `u32 track_id, u8 kind` |
| 4 | ADD_BLOCK | `u32 track_id, u64 pack_path_id, u64 pack_offset, u64 block_length, u64 start_time_ns, u64 end_time_ns, u64 message_count, u64 uncompressed_size, u64 stored_size, u8 compression, u64 flags, u32 crc32` |
| 5 | ADD_FILE | `str path`（pack 文件首次出现时） |
| 6 | SET_TIME | `u64 start_ns, u64 end_ns` |
| 7 | ADD_GOP | `u64 start_pts_ns, u64 frame_count, u64 pack_path_id, u64 pack_offset, u64 byte_length` |
| 8 | ADD_FRAME | `u64 pts_ns, u64 dts_ns, u64 byte_offset, u64 byte_length, u8 flags` |

**str / bytes** 编码：`u32 len` + UTF-8/原始字节（小端，无对齐填充）。

**重放语义**（`xv_format::stream_index::replay`）：

- 按顺序应用 delta 构建 `PackageIndex`（与离线索引**等价**，可互操作）
- **容忍截断**：尾部不完整记录丢弃并计入 `skipped`，不报错（流式连接随时可能中断）
- **自动建轨**：ADD_BLOCK 遇到未知 track 时补建（流式下 track 元数据可能后到）
- 同 id 的 schema/channel 重复出现时**覆盖**（支持重连重发）

**为什么不用完整快照**：每小时数万块，快照重发是 O(n²)；delta 是 O(1)/块，
且断线重连只需 `since_index_seq` 之后的增量。

### 7.3 与离线包的关系

| 形态 | 索引 | 块 | 读取器 |
|---|---|---|---|
| 离线目录包 / bundle | `index.bin`（XVIDX002，快照） | XVBLK002 | `XvpPackage` |
| 实时流 | `XVIDXS001`（追加） | XVBLK002（字节相同） | 流式读取器（同一套块解码） |
| 录制落盘 | 落盘时写 XVIDXS001；可在会话结束后合成 XVIDX002 快照 | 同 | 两者皆可 |

**录制中断可读**：因为索引是追加式，进程被杀后已写部分仍可重放打开。

## 8. 确定性（P-12）

无转码路径要求逐字节可复现：

- index/pack/块编码不含任何时间戳、随机数、哈希表遍历序（一律有序结构）
- bundle 的 zip 时间戳固定（DOS 时间 1980-01-01）、store 方法、固定条目顺序（`index.bin` -> `dicts/*` -> `tracks/*` -> `manifest.json`）
- 同输入同参数 -> 逐字节相同输出（CI 哈希断言）

## 9. 校验与容错

- 块头 CRC / 负载 CRC / 索引 index_length 自校验；zip 条目 CRC（标准工具可独立校验）
- 损坏块：跳过并精确报告（时间范围 + 偏移），不中断整包回放
- 解码器对任意字节输入不 panic（模糊测试保证）

## 10. 变更记录

| 版本 | 变更 |
| --- | --- |
| 2 | 初版：双外壳、cell 结构、GOP/帧表、字典、增量索引 |
