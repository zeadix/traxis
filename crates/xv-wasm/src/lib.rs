//! xv-wasm：xvdata 核心的 wasm-bindgen 绑定。
//!
//! 架构：
//! - IO 由 **JS 注入**：`XvpRemotePackage` 构造时传入 manifest/index/pack 的
//!   Uint8Array（JS 侧负责 fetch + Range 合并；后续可替换为注入回调风格）；
//! - 解码/索引查找全部在 Rust：zstd 用 ruzstd（纯 Rust，无 C 依赖）；
//! - 大块数据以 Uint8Array 返回（零拷贝视图，JS 侧直接喂 WebCodecs/GPU）。
//!
//! wasm32 下 xv-io 的 mmap/HTTP 不可用，包读取基于内存字节。

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use wasm_bindgen::prelude::*;

mod image_ros;
mod images;
mod logs;
mod mcap_window;
mod pb;
mod pointcloud;
mod tf;

/// pack 缓存条目：字节 + 最近访问序号（LRU 淘汰用）。
struct PackEntry {
    data: Vec<u8>,
    last_use: u64,
    /// 稀疏模式（E1 原型）：页式区间存储。data 为空时启用。
    sparse: Option<SparsePack>,
}

/// 稀疏页：数据 + 最近访问序号（滑动窗口回收按它排序：越久没读写越先回收）。
struct SparsePage {
    data: Vec<u8>,
    last_access: std::cell::Cell<u64>,
}

/// 曲线查询的断点：同一查询再次调用时从 next 块继续，已累计的点不丢。
struct SeriesCursor {
    /// (通道, t0, t1, 取值路径, 过滤表达式, 抽块上限)
    key: (u16, u64, u64, String, String, u32),
    /// 下一个要处理的块（轨内下标）——上次停下的那块（取回后重读它）。
    next: usize,
    /// 已登记待取回的块到哪（轨内下标，不含）：[next, pending_end) 在回收时受保护。
    pending_end: usize,
    /// 轨道在 tracks 里的下标（把块下标换算成 pack 区间用）。
    track_idx: usize,
    times: Vec<f64>,
    values: Vec<f64>,
}

/// 窗口查询（查询面板）的断点：同一查询再次调用时从 next 块继续，已累计的结果不丢。
struct QueryCursor {
    /// (通道, t0, t1, 过滤表达式, 条数上限)
    key: (u16, u64, u64, String, u32),
    /// 下一个要处理的块（轨内下标）——上次停下的那块（取回后重读它）。
    next: usize,
    /// 已登记待取回的块到哪（轨内下标，不含）：[next, pending_end) 在回收时受保护。
    pending_end: usize,
    track_idx: usize,
    /// 窗口内扫过的消息数（在过滤之前数）
    total: u64,
    matched: Vec<(u64, usize, Vec<u8>)>,
}

/// 稀疏 pack：固定大小页，按需装载；登记已装载区间。
struct SparsePack {
    page_size: u32,
    total_len: u64,
    /// 页号 → 页（页长 = page_size，末页可短）。
    pages: std::collections::BTreeMap<u32, SparsePage>,
    resident_bytes: usize,
}

impl SparsePack {
    /** [offset, offset+len) 覆盖到的缺失页号（升序、去重）。 */
    fn missing_pages(&self, offset: u64, len: u64) -> Vec<u32> {
        let first = (offset / self.page_size as u64) as u32;
        let last = ((offset + len).saturating_sub(1) / self.page_size as u64) as u32;
        let mut out = Vec::new();
        for page in first..=last {
            if !self.pages.contains_key(&page) {
                out.push(page);
            }
        }
        out
    }

    /** 从已装载的页里拷出 [offset, offset+len)；有缺页返回 None。读到的页刷新访问序号。 */
    fn read(&self, now: Option<u64>, offset: u64, len: usize) -> Option<Vec<u8>> {
        if len == 0 || offset.checked_add(len as u64)? > self.total_len {
            return None;
        }
        let page_size = self.page_size as u64;
        let first = offset / page_size;
        let last = (offset + len as u64 - 1) / page_size;
        let mut out = Vec::with_capacity(len);
        for page in first..=last {
            let pg = self.pages.get(&(page as u32))?;
            if let Some(now) = now {
                pg.last_access.set(now);
            }
            let data = &pg.data;
            let from = if page == first {
                (offset - first * page_size) as usize
            } else {
                0
            };
            let to = if page == last {
                ((offset + len as u64 - 1) % page_size + 1) as usize
            } else {
                data.len()
            };
            out.extend_from_slice(data.get(from..to)?);
        }
        Some(out)
    }
}

/// 块缓存键：(pack 路径, 块偏移, 块长, 块 CRC32)。
/// CRC 取自索引记录：同位置不同内容（理论上不应发生）自动视为不同块。
type BlockKey = (String, u64, u64, u32);

/// 二级索引条目（解码后，log_time 已是块起点加偏移的绝对值）。
#[derive(Clone)]
struct SecEntry {
    log_time_ns: u64,
    /// 块内 cell 下标（构建序，与 cell 表一致）。
    cell_id: u32,
    /// 消息前缀起点（解压后 cell 内偏移）。
    offset_in_cell: usize,
    /// data 长度（不含 26 字节前缀）。
    message_length: usize,
}

/// 一个通道的点查询结果。旧块没有二级索引，按时间在原块回读。
struct SampleBlock<'a> {
    channel: &'a xv_format::ChannelRecord,
    key: BlockKey,
    entry: Option<SecEntry>,
    stamp: u64,
}

/// 块二级索引的解析结果：(cell 表, 负载区起点, 压缩方式, 每通道的二级索引)。
type ParsedBlockIndex = (
    Vec<xv_format::CellRecord>,
    usize,
    xv_format::types::Compression,
    std::collections::HashMap<u16, Vec<SecEntry>>,
);

/// 块解析缓存：每通道二级索引（升序）+ cell 表 + 已解压 cell。
/// 一次构建，供 latest_log_time（纯索引）与 raw_message_bytes 等取数路径复用。
struct CachedBlock {
    /// 与块内 cell 表一致（payload_offset 相对负载区起点）。
    cells: Vec<xv_format::CellRecord>,
    /// 负载区在块内的起始偏移（cell_table_offset + cell_table_length）。
    payload_start: usize,
    compression: xv_format::types::Compression,
    by_channel: std::collections::HashMap<u16, Vec<SecEntry>>,
    /// 已解压 cell：cell 下标 -> 字节。
    cells_decoded: std::collections::HashMap<u32, Rc<Vec<u8>>>,
    cells_bytes: usize,
    /// 最近访问时钟（淘汰用，全局 cell_clock 递增）。
    touch: u64,
}

/// 块里解析好的一条 TF 边：帧名是所在块帧名表里的下标。
struct TfEdgeRef {
    parent: u32,
    child: u32,
    translation: [f64; 3],
    rotation: [f64; 4],
    log_time_ns: u64,
}

/// 一个块里某个 TF 通道的全部边（解析顺序，即消息顺序）。
/// 帧名放进块内帧名表、边上只存下标：合并快照时逐边扫描不必克隆字符串。
struct CachedTfBlock {
    names: Vec<String>,
    edges: Vec<TfEdgeRef>,
    /// 最近访问时钟（淘汰用）。
    touch: Cell<u64>,
}

/// 每个 TF 通道「播放头之前最近的有消息的块」的记忆，见 latest_tf_block。
#[derive(Clone, Copy)]
struct TfAnchor {
    /// 已知最近的有消息的块；has_latest 为假时无意义。
    latest: usize,
    /// 已经向后找过的块下标：has_latest 为真时 (latest, scanned_to] 之间没有该通道的消息，
    /// 为假时 [0, scanned_to] 都没有。
    scanned_to: usize,
    has_latest: bool,
}

/// TF 边最多缓存的块数。回扫窗口最多 4 块，留 32 块给来回拖动播放头用；
/// 默认块长 0.5–2 秒，100Hz 的 /tf 一个块约 200 条；这里按宽裕得多的每块 1000 条、每条 10 条边估，
/// 上限约 20 MB。
const TF_BLOCK_CACHE_MAX: usize = 32;

/// TF 边缓存，按（块, 通道）。块内容不可变，所以每块只解析一次；超过上限时淘汰最久未用的。
#[derive(Default)]
struct TfBlockCache {
    blocks: std::collections::HashMap<(BlockKey, u16), Rc<CachedTfBlock>>,
    clock: u64,
}

impl TfBlockCache {
    fn get(&mut self, key: &(BlockKey, u16)) -> Option<Rc<CachedTfBlock>> {
        self.clock += 1;
        let hit = self.blocks.get(key)?.clone();
        hit.touch.set(self.clock);
        Some(hit)
    }

    fn insert(&mut self, key: (BlockKey, u16), block: Rc<CachedTfBlock>) -> Rc<CachedTfBlock> {
        self.clock += 1;
        block.touch.set(self.clock);
        self.blocks.insert(key, block.clone());
        while self.blocks.len() > TF_BLOCK_CACHE_MAX {
            match self
                .blocks
                .iter()
                .min_by_key(|(_, b)| b.touch.get())
                .map(|(k, _)| k.clone())
            {
                Some(oldest) => {
                    self.blocks.remove(&oldest);
                }
                None => break,
            }
        }
        block
    }
}

/// 已解压 cell 缓存预算（字节）。播放工作集约为每 tick 命中的 cell 总量（几 MB），
/// 128 MiB 足以容纳整包热点 cell，且远小于 pack 预算，不逼近 wasm32 上限。
const CELL_CACHE_BUDGET: usize = 128 * 1024 * 1024;

/// 稀疏页的滑动窗口：播放头之后保留的 GOP 数（= 预取窗口）与之前保留的回看 GOP 数。
/// 窗口内的页受保护，不参与回收。
const SPARSE_WINDOW_AHEAD: usize = 2;
const SPARSE_WINDOW_BEHIND: usize = 4;
/// 回收的低水位（预算的百分比）：留滞回，避免预算满时每写一页都回收一遍。
const SPARSE_LOW_WATER_PCT: usize = 75;
/// 稀疏页预算默认值与下限。默认 256 MiB：一小时的 9 路相机在 4 Mbps 下约 16 GB，远超任何
/// 浏览器标签页能承受的量——必须有界；调用方按设备覆盖（见 sparsePack.ts）。
const SPARSE_BUDGET_DEFAULT: usize = 256 * 1024 * 1024;
const SPARSE_BUDGET_MIN: usize = 1024 * 1024;
/// 探查链批量预取的块数 / 字节数（见 note_probe_faults；先到为准）。
const PROBE_BATCH_BLOCKS: usize = 16;
const PROBE_BATCH_BYTES: u64 = 4 * 1024 * 1024;
/// 曲线查询一批取回的缺块数上限（见 note_series_batch）：只是防极端小块的数量闸，真正的上限是字节。
const SERIES_BATCH_BLOCKS: usize = 64;

/// GOP → 首帧下标（全局）：每轨从 frame_first 起累加各 GOP 的帧数。O(GOP 数)，打开时算一次。
fn gop_layout(index: &xv_format::PackageIndex) -> Vec<u64> {
    let mut out = Vec::with_capacity(index.gops.len());
    for t in &index.tracks {
        let mut acc = t.frame_first;
        for g in &index.gops[t.gop_first as usize..(t.gop_first + t.gop_count) as usize] {
            out.push(acc);
            acc += g.frame_count;
        }
    }
    out
}

/// 升序列表中最后一个 log_time <= t 的条目；t 早于全部条目时钳制返回首条。
/// （与全扫描路径"取 <= t 的最新一条，否则钳制首条"语义一致。）
fn sec_lookup(list: &[SecEntry], t: u64) -> &SecEntry {
    debug_assert!(!list.is_empty());
    match list.binary_search_by_key(&t, |e| e.log_time_ns) {
        Ok(mut i) => {
            // 同刻多条取最后一条（与全扫描的"非严格更新"一致）
            while i + 1 < list.len() && list[i + 1].log_time_ns == t {
                i += 1;
            }
            &list[i]
        }
        Err(0) => &list[0],
        Err(i) => &list[i - 1],
    }
}

/// 二级索引里有没有某个通道的条目。条目是 6 个 varint（通道、时间偏移、cell、偏移、长度、标志），
/// 只读第一个、其余跳过，不建条目表。读不下去（数据损坏）按没有处理：随后的正式解析会报出错误。
fn secondary_has_channel(bytes: &[u8], channel_id: u16) -> bool {
    let mut r = xv_format::bytes::Reader::new(bytes);
    let want = channel_id as u64;
    while r.remaining() > 0 {
        let Ok(id) = r.uvarint() else { return false };
        for _ in 0..5 {
            if r.uvarint().is_err() {
                return false;
            }
        }
        if id == want {
            return true;
        }
    }
    false
}

/// 打开的 XVP 包（内存字节源）。
#[wasm_bindgen]
pub struct XvpPackage {
    index: xv_format::PackageIndex,
    /// pack 文件名 -> 字节（JS 按需注入；超出预算自动 LRU 淘汰）。
    packs: std::collections::HashMap<String, PackEntry>,
    /// LRU 访问时钟。
    use_clock: u64,
    /// pack 缓存当前总字节。
    pack_bytes: usize,
    /// pack 缓存预算（字节）。默认 2 GiB——wasm32 线性内存上限 4 GiB，
    /// 超预算自动淘汰最久未用的 pack，之后 JS 侧 has_pack=false 会重新拉取。
    pack_budget: usize,
    /// channel_id -> schema 名（可选，load_manifest 注入）。
    schema_names: std::collections::HashMap<u16, String>,
    /// channel_id -> json 数值字段路径（转换期预计算，load_manifest 注入）。
    schema_paths: std::collections::HashMap<u16, Vec<String>>,
    /// channel_id -> 数值摘要 JSON（转换期预计算：path/min/max/samples）。
    schema_summaries: std::collections::HashMap<u16, String>,
    /// channel_id -> (推荐面板, 场景包围盒 JSON)
    schema_recommend: std::collections::HashMap<u16, (String, String)>,
    /// 块二级索引缓存（读取热路径；RefCell 保持 &self 查询签名）。
    block_cache: RefCell<std::collections::HashMap<BlockKey, CachedBlock>>,
    /// TF 边缓存：每个块的 TF 通道只解析一次（见 TfBlockCache）。
    tf_blocks: RefCell<TfBlockCache>,
    // Context for point-in-time queries only. Never include carried samples
    // in counts, range scans or the package time range.
    mcap_prior: Option<mcap_window::Prior>,
    tf_history: Vec<(u16, tf::TfEdge)>,
    /// 每个 TF 通道「播放头之前最近的有消息的块」的记忆（见 latest_tf_block）。
    tf_anchors: RefCell<std::collections::HashMap<u16, TfAnchor>>,
    /// ROS 消息的类型注册表，按 schema_id 缓存：每份定义只解析一次。
    /// 值为 None 表示这份定义解不了（如 ros2idl）。
    ros_registry: RefCell<std::collections::HashMap<u16, Rc<Option<xv_rosmsg::TypeRegistry>>>>,
    /// cell 解压时钟（淘汰用）。
    cell_clock: Cell<u64>,
    /// GOP → 首帧下标（全局 GOP 下标；打开时由帧表累加一次，之后只读）。
    /// 帧所属 GOP 的查找靠它做二分——此前是「对每个 GOP 从头累加帧数再逐个比对」，GOP 数的平方级。
    gop_first_frames: Vec<u64>,
    /// 稀疏页总量（字节）与预算；超出预算时按滑动窗口回收（见 gc_sparse_pages）。
    sparse_bytes: usize,
    sparse_budget: usize,
    /// 各视频轨最近取页的帧下标（track_id → frame）：滑动窗口回收的锚点。
    playheads: RefCell<std::collections::HashMap<u32, usize>>,
    /// 累计回收的稀疏页字节数 / 页数（诊断）。
    sparse_evicted_bytes: u64,
    sparse_evicted_pages: u64,
    /// 稀疏页访问时钟：每次读写稀疏页推进一次（页的 last_access 取它的值）。
    access_clock: Cell<u64>,
    /// 缺页登记：read_pack_range 发现稀疏包里有页没装载，就记下 (pack, 偏移, 长度)。
    /// 调用方用 take_faults_json 取走、按页取回，再重跑查询（按块懒加载）。
    faults: RefCell<Vec<(String, u64, u64)>>,
    fault_seen: RefCell<std::collections::HashSet<(String, u64, u64)>>,
    /// 未声明的 pack 被读到时是否也登记缺页（稀疏模式开；稠密模式下打开初期读不到是常态，不必记）。
    faults_on: bool,
    /// 曲线查询的断点（见 numeric_series_inner）。
    series_cursor: RefCell<Option<SeriesCursor>>,
    /// 窗口查询的断点（见 query_messages_inner）。
    query_cursor: RefCell<Option<QueryCursor>>,
}

impl XvpPackage {
    pub fn add_pack(&mut self, path: &str, bytes: &[u8]) {
        self.add_pack_owned(path, bytes.to_vec());
    }
}

#[wasm_bindgen]
impl XvpPackage {
    /// 打开包：传入 index.bin 全量字节 + 各 pack 字节（键为包内相对路径）。
    /// JS 侧负责：manifest 检查 -> index.bin 下载 -> pack 按需下载后重新调用
    /// `add_pack` 或在此处全量提供。
    #[wasm_bindgen(constructor)]
    pub fn new(index_bytes: &[u8]) -> Result<XvpPackage, JsError> {
        let index = xv_format::PackageIndex::decode(index_bytes)
            .map_err(|e| JsError::new(&format!("index 解码失败：{e}")))?;
        let gop_first_frames = gop_layout(&index);
        Ok(Self {
            index,
            gop_first_frames,
            packs: std::collections::HashMap::new(),
            use_clock: 0,
            pack_bytes: 0,
            // 2 GiB：留出 index/查询中间结构与 JS 堆余量，避免逼近 wasm32 上限
            pack_budget: 2 * 1024 * 1024 * 1024,
            schema_names: std::collections::HashMap::new(),
            schema_paths: std::collections::HashMap::new(),
            schema_summaries: std::collections::HashMap::new(),
            schema_recommend: std::collections::HashMap::new(),
            block_cache: RefCell::new(std::collections::HashMap::new()),
            tf_blocks: RefCell::new(TfBlockCache::default()),
            tf_history: Vec::new(),
            mcap_prior: None,
            tf_anchors: RefCell::new(std::collections::HashMap::new()),
            ros_registry: RefCell::new(std::collections::HashMap::new()),
            cell_clock: Cell::new(0),
            sparse_bytes: 0,
            sparse_budget: SPARSE_BUDGET_DEFAULT,
            playheads: RefCell::new(std::collections::HashMap::new()),
            sparse_evicted_bytes: 0,
            sparse_evicted_pages: 0,
            access_clock: Cell::new(0),
            faults: RefCell::new(Vec::new()),
            fault_seen: RefCell::new(std::collections::HashSet::new()),
            faults_on: false,
            series_cursor: RefCell::new(None),
            query_cursor: RefCell::new(None),
        })
    }

    /// 解析 manifest.json（v2+ 格式）。容错：缺字段/旧 manifest 直接成功且注入为空。
    pub fn load_manifest(&mut self, manifest_bytes: &[u8]) {
        let v: serde_json::Value = match serde_json::from_slice(manifest_bytes) {
            Ok(v) => v,
            Err(_) => return,
        };
        let Some(arr) = v.get("channels").and_then(|x| x.as_array()) else {
            return;
        };
        for c in arr {
            let Some(id) = c
                .get("id")
                .and_then(|x| x.as_str())
                .and_then(|s| s.parse::<u16>().ok())
            else {
                continue;
            };
            let name = c
                .get("schema_name")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            if !name.is_empty() {
                self.schema_names.insert(id, name);
            }
            if let Some(paths) = c.get("paths").and_then(|x| x.as_array()) {
                let list: Vec<String> = paths
                    .iter()
                    .filter_map(|p| p.as_str().map(String::from))
                    .collect();
                if !list.is_empty() {
                    self.schema_paths.insert(id, list);
                }
            }
            if let Some(rec) = c.get("recommendedPanel").and_then(|x| x.as_str()) {
                if !rec.is_empty() {
                    let bounds = c
                        .get("sceneBounds")
                        .map(|b| b.to_string())
                        .unwrap_or_else(|| "null".to_string());
                    self.schema_recommend.insert(id, (rec.to_string(), bounds));
                }
            }
            if let Some(list) = c.get("summaries").and_then(|x| x.as_array()) {
                if !list.is_empty() {
                    self.schema_summaries.insert(
                        id,
                        serde_json::to_string(list).unwrap_or_else(|_| "[]".to_string()),
                    );
                }
            }
        }
    }

    /// 创建空包（流式实时读取用）；后续用 apply_index_delta + add_block 填充。
    pub fn new_live() -> XvpPackage {
        XvpPackage {
            index: xv_format::PackageIndex::default(),
            gop_first_frames: Vec::new(),
            packs: std::collections::HashMap::new(),
            use_clock: 0,
            pack_bytes: 0,
            pack_budget: 2 * 1024 * 1024 * 1024,
            schema_names: std::collections::HashMap::new(),
            schema_paths: std::collections::HashMap::new(),
            schema_summaries: std::collections::HashMap::new(),
            schema_recommend: std::collections::HashMap::new(),
            block_cache: RefCell::new(std::collections::HashMap::new()),
            tf_blocks: RefCell::new(TfBlockCache::default()),
            tf_history: Vec::new(),
            mcap_prior: None,
            tf_anchors: RefCell::new(std::collections::HashMap::new()),
            ros_registry: RefCell::new(std::collections::HashMap::new()),
            cell_clock: Cell::new(0),
            sparse_bytes: 0,
            sparse_budget: SPARSE_BUDGET_DEFAULT,
            playheads: RefCell::new(std::collections::HashMap::new()),
            sparse_evicted_bytes: 0,
            sparse_evicted_pages: 0,
            access_clock: Cell::new(0),
            faults: RefCell::new(Vec::new()),
            fault_seen: RefCell::new(std::collections::HashSet::new()),
            faults_on: false,
            series_cursor: RefCell::new(None),
            query_cursor: RefCell::new(None),
        }
    }

    /// 应用增量索引（XVIDXS001，规范 §7.2）：重放并合并到当前索引。
    /// 返回本次应用/跳过的记录数（流式截断容忍）。
    pub fn apply_index_delta(&mut self, bytes: &[u8]) -> Result<String, JsError> {
        let r = xv_format::stream_index::replay(bytes)
            .map_err(|e| JsError::new(&format!("增量索引重放失败：{e}")))?;
        // 合并（按 id 去重；块按 (track, pack_path, offset) 去重）
        for sch in &r.index.schemas {
            match self
                .index
                .schemas
                .iter_mut()
                .find(|s| s.schema_id == sch.schema_id)
            {
                Some(s) => s.clone_from(sch),
                None => self.index.schemas.push(sch.clone()),
            }
        }
        for ch in &r.index.channels {
            match self
                .index
                .channels
                .iter_mut()
                .find(|c| c.channel_id == ch.channel_id)
            {
                Some(c) => c.clone_from(ch),
                None => self.index.channels.push(ch.clone()),
            }
        }
        for t in &r.index.tracks {
            if !self.index.tracks.iter().any(|x| x.track_id == t.track_id) {
                self.index.tracks.push(t.clone());
            }
        }
        let mut new_blocks: Vec<(usize, &xv_format::BlockRecord)> = Vec::new();
        for b in &r.index.blocks {
            if !self.index.blocks.iter().any(|x| {
                x.track_id == b.track_id
                    && x.pack_path_id == b.pack_path_id
                    && x.pack_offset == b.pack_offset
            }) {
                let idx = self.index.blocks.len();
                self.index.blocks.push(b.clone());
                new_blocks.push((idx, b));
            }
        }
        // 流式合并（X4.2）：track_blocks 用「连续区间」（block_first..block_first+count）表达，
        // 离线索引由转换器写好，增量合并必须随新块扩张区间——否则所有查询「轨道无块」。
        // 块总是追加在数组尾部；多轨交错时区间向前/向后扩到能覆盖自己的新块（读端不会查别的轨的块）。
        for (idx, b) in &new_blocks {
            let idx = *idx;
            if let Some(t) = self
                .index
                .tracks
                .iter_mut()
                .find(|t| t.track_id == b.track_id)
            {
                let first = t.block_first as usize;
                let end = (first + t.block_count as usize).max(idx + 1);
                let first = first.min(idx);
                let end = end.max(idx + 1);
                t.block_first = first as u32;
                t.block_count = (end - first) as u32;
            } else {
                // 自动建轨（块先到、轨元数据后到）
                let mut t = xv_format::TrackRecord::new(b.track_id, xv_format::TrackKind::State);
                t.block_first = idx as u32;
                t.block_count = 1;
                self.index.tracks.push(t);
            }
        }
        for p in &r.index.file_paths {
            if !self.index.file_paths.contains(p) {
                self.index.file_paths.push(p.clone());
            }
        }
        self.index.start_time_ns = if self.index.start_time_ns == 0 {
            r.index.start_time_ns
        } else {
            self.index.start_time_ns.min(r.index.start_time_ns)
        };
        self.index.end_time_ns = self.index.end_time_ns.max(r.index.end_time_ns);
        Ok(format!(
            r#"{{"applied":{},"skipped":{},"blocks":{}}}"#,
            r.applied,
            r.skipped,
            self.index.blocks.len()
        ))
    }

    /// 写入一个实时块（BLOCK 消息载荷）：按 pack 内绝对偏移落到内存 pack。
    /// 偏移空洞用 0 填充（块按序到达时无空洞）。
    pub fn add_block(&mut self, pack_path: &str, offset: f64, bytes: &[u8]) {
        let offset = offset as u64;
        let end = offset as usize + bytes.len();
        let entry = self.packs.entry(pack_path.to_string()).or_insert_with(|| {
            PackEntry {
                data: Vec::new(),
                last_use: u64::MAX,
                sparse: None,
            } // 实时写入的 pack 不参与淘汰
        });
        if entry.data.len() < end {
            self.pack_bytes += end - entry.data.len();
            entry.data.resize(end, 0);
        }
        entry.data[offset as usize..end].copy_from_slice(bytes);
    }

    /// 裁剪缓冲：丢弃指定时间之前的块（内存上限控制）。
    /// 返回丢弃的块数。
    pub fn gc_blocks_before(&mut self, time_ns: f64) -> u32 {
        let t = time_ns as u64;
        let before = self.index.blocks.len();
        self.index.blocks.retain(|b| b.end_time_ns >= t);
        // 块从前面被移走，块下标整体前移：按块下标记的位置全部作废
        self.tf_anchors.borrow_mut().clear();
        (before - self.index.blocks.len()) as u32
    }

    /// 当前索引摘要（实时面板显示）。
    pub fn live_stats_json(&self) -> String {
        format!(
            r#"{{"channels":{},"tracks":{},"blocks":{},"startNs":{},"endNs":{},"packs":{}}}"#,
            self.index.channels.len(),
            self.index.tracks.len(),
            self.index.blocks.len(),
            self.index.start_time_ns,
            self.index.end_time_ns,
            self.packs.len()
        )
    }

    /// 按需补充 pack 字节（远程渐进加载）。超出预算时自动 LRU 淘汰。
    // wasm-bindgen has already copied the JS buffer into WASM. Move that
    // allocation into the pack instead of duplicating it on every handoff.
    #[wasm_bindgen(js_name = add_pack)]
    pub fn add_pack_owned(&mut self, path: &str, bytes: Vec<u8>) {
        self.use_clock += 1;
        let now = self.use_clock; // 插入序号（FIFO 淘汰依据）
        if let Some(old) = self.packs.get_mut(path) {
            // 稀疏 pack 收到整包字节（服务器不支持 Range 时的回退）：转成稠密，稀疏页的记账随之冲销。
            // 此前这里是直接丢弃——注释承诺的「整包回退」实际从未生效，稀疏模式下这种服务器什么都装不进来
            if let Some(sp) = old.sparse.take() {
                self.sparse_bytes = self.sparse_bytes.saturating_sub(sp.resident_bytes);
                self.pack_bytes += bytes.len();
            } else {
                self.pack_bytes = self.pack_bytes - old.data.len() + bytes.len();
            }
            old.data = bytes;
            old.last_use = now;
        } else {
            self.pack_bytes += bytes.len();
            self.packs.insert(
                path.to_string(),
                PackEntry {
                    data: bytes,
                    last_use: now,
                    sparse: None,
                },
            );
        }
        self.enforce_pack_budget(path);
    }

    /// 声明一个稀疏 pack（E1 原型）：总长与页大小已知，页数据随后按需装载。
    /// 已存在（稠密或稀疏）时不动。
    pub fn declare_pack(&mut self, path: &str, total_len: f64, page_size: f64) {
        if self.packs.contains_key(path) {
            return;
        }
        let page_size = (page_size as u32).max(4096);
        let total_len = total_len.max(0.0) as u64;
        self.packs.insert(
            path.to_string(),
            PackEntry {
                data: Vec::new(),
                last_use: self.use_clock,
                sparse: Some(SparsePack {
                    page_size,
                    total_len,
                    pages: std::collections::BTreeMap::new(),
                    resident_bytes: 0,
                }),
            },
        );
    }

    /// 装载稀疏 pack 的连续页：startPage 起、bytes 为这些页拼接的数据（末页可短）。
    /// 返回装载的字节数。写入后若稀疏页总量超出预算，按滑动窗口回收（本次写入的页受保护）。
    pub fn add_pack_pages(&mut self, path: &str, start_page: f64, bytes: &[u8]) -> f64 {
        let Some(entry) = self.packs.get_mut(path) else {
            return 0.0;
        };
        let Some(sp) = entry.sparse.as_mut() else {
            return 0.0;
        };
        let page_size = sp.page_size as usize;
        let start = start_page.max(0.0) as u32;
        let mut off = 0usize;
        let mut page = start;
        let mut loaded = 0usize;
        let mut added = 0usize;
        let mut last = start;
        while off < bytes.len() {
            let end = (off + page_size).min(bytes.len());
            let data = bytes[off..end].to_vec();
            loaded += data.len();
            let now = self.access_clock.get() + 1;
            if sp
                .pages
                .insert(
                    page,
                    SparsePage {
                        data,
                        last_access: std::cell::Cell::new(now),
                    },
                )
                .is_none()
            {
                // 只记新写入的页（重复写入同一页不重复计数）
                let n = page_size.min(end - off);
                sp.resident_bytes += n;
                added += n;
            }
            self.access_clock.set(now);
            last = page;
            page += 1;
            off = end;
        }
        entry.last_use = self.use_clock;
        // 记账只进稀疏总量，不再混进稠密 pack 的 pack_bytes
        self.sparse_bytes += added;
        if loaded > 0 {
            self.gc_sparse_pages(Some((path.to_string(), start, last)));
        }
        loaded as f64
    }

    /// [offset, offset+len) 里缺失的页号（JSON 数组）。稠密 pack 返回空数组。
    pub fn missing_pages(&self, path: &str, offset: f64, len: f64) -> String {
        let Some(entry) = self.packs.get(path) else {
            return "[]".into();
        };
        let Some(sp) = entry.sparse.as_ref() else {
            return "[]".into();
        };
        let pages = sp.missing_pages(offset.max(0.0) as u64, len.max(0.0) as u64);
        format!(
            "[{}]",
            pages
                .iter()
                .map(|p| p.to_string())
                .collect::<Vec<_>>()
                .join(",")
        )
    }

    /// 帧所属的 GOP（全局下标）；帧不在任何 GOP 里返回 None。O(log GOP 数)。
    fn locate_frame(&self, frame_index: usize) -> Option<usize> {
        let t = self.index.tracks.iter().find(|t| {
            frame_index as u64 >= t.frame_first
                && (frame_index as u64) < t.frame_first + t.frame_count
        })?;
        let (s, e) = (
            t.gop_first as usize,
            t.gop_first as usize + t.gop_count as usize,
        );
        // 轨内 GOP 首帧单调递增：最后一个「首帧 <= frame」的 GOP
        let firsts = self.gop_first_frames.get(s..e)?;
        let pos = firsts
            .partition_point(|&f| f <= frame_index as u64)
            .checked_sub(1)?;
        let g = s + pos;
        let start = self.gop_first_frames[g] as usize;
        let count = self.index.gops.get(g)?.frame_count as usize;
        (frame_index >= start && frame_index < start + count).then_some(g)
    }

    /// GOP 所在轨道在 tracks 里的下标（GOP 按轨连续存放）。
    fn track_of_gop(&self, g: usize) -> Option<usize> {
        self.index.tracks.iter().position(|t| {
            g >= t.gop_first as usize && g < t.gop_first as usize + t.gop_count as usize
        })
    }

    /// GOP 的帧条目范围（全局帧下标）。
    fn gop_frame_range(&self, g: usize) -> std::ops::Range<usize> {
        let start = self.gop_first_frames[g] as usize;
        start
            ..start
                + self
                    .index
                    .gops
                    .get(g)
                    .map(|g| g.frame_count as usize)
                    .unwrap_or(0)
    }

    /// 帧所属 GOP 的字节位置：(pack 路径, pack 内偏移, 字节长度)。
    fn gop_range_of(&self, frame_index: usize) -> Option<(String, u64, u64)> {
        let gop = self.index.gops.get(self.locate_frame(frame_index)?)?;
        Some((
            self.index
                .file_paths
                .get(gop.pack_path_id as usize)?
                .clone(),
            gop.pack_offset,
            gop.byte_length,
        ))
    }

    /// 登记播放头：某轨当前解码到的帧。滑动窗口回收以它为锚——取页路径在拉取**之前**登记，
    /// 这样 seek 到新位置时旧窗口立即失效，新位置附近（当前 GOP + 预取 + 回看）受保护。
    pub fn note_playhead(&self, frame_index: usize) {
        let Some(g) = self.locate_frame(frame_index) else {
            return;
        };
        let Some(t) = self.track_of_gop(g) else {
            return;
        };
        self.playheads
            .borrow_mut()
            .insert(self.index.tracks[t].track_id, frame_index);
    }

    /// 设置稀疏页预算（字节）；下限 SPARSE_BUDGET_MIN。设小了立即回收。
    pub fn set_sparse_budget(&mut self, bytes: f64) {
        self.sparse_budget = (bytes.max(0.0) as usize).max(SPARSE_BUDGET_MIN);
        self.gc_sparse_pages(None);
    }

    /// 稀疏页预算诊断：{"used","budget","evictedBytes","evictedPages"}。
    pub fn sparse_budget_stats(&self) -> String {
        format!(
            r#"{{"used":{},"budget":{},"evictedBytes":{},"evictedPages":{}}}"#,
            self.sparse_bytes,
            self.sparse_budget,
            self.sparse_evicted_bytes,
            self.sparse_evicted_pages
        )
    }

    fn page_size_of(&self, path: &str) -> Option<u64> {
        self.packs
            .get(path)
            .and_then(|e| e.sparse.as_ref())
            .map(|sp| sp.page_size as u64)
    }

    /// 稀疏页的滑动窗口回收。受保护的页：各轨播放头前 SPARSE_WINDOW_BEHIND、后 SPARSE_WINDOW_AHEAD
    /// 个 GOP 之内的页、本次刚写入的页、曲线查询等待续算的那一批块。其余的页在总量超出预算时
    /// 按最近访问时间回收（越久没读写越先回收）：视频页随播放头前进而变冷、停掉的轨不再被读，
    /// 都自然排到前面；普通消息轨刚读过的页留着。回收到预算的 SPARSE_LOW_WATER_PCT 为止。
    ///
    /// 受保护的页不动——即使它们本身已经超过预算（此时内存会超出预算，上限是各轨窗口之和；
    /// 预算应由调用方保证不小于它）。返回回收的字节数。
    fn gc_sparse_pages(&mut self, protect: Option<(String, u32, u32)>) -> usize {
        if self.sparse_bytes <= self.sparse_budget {
            return 0;
        }
        let target = self.sparse_budget * SPARSE_LOW_WATER_PCT / 100;
        // 1) 受保护区间（字节，含头不含尾），按 pack 分组
        let mut prot: std::collections::HashMap<String, Vec<(u64, u64)>> =
            std::collections::HashMap::new();
        if let Some((path, first, last)) = &protect {
            if let Some(ps) = self.page_size_of(path) {
                prot.entry(path.clone())
                    .or_default()
                    .push(((*first as u64) * ps, (*last as u64 + 1) * ps));
            }
        }
        // 曲线查询 / 窗口查询停在中途：它接下来要读的那一批块（断点所在块 + 已登记的批）受保护——
        // 否则预算比一批还小时，取回过程中最早装入的页先被回收，续算永远原地打转
        let series = self.series_cursor.borrow();
        let query = self.query_cursor.borrow();
        let cursors = [
            series
                .as_ref()
                .map(|c| (c.track_idx, c.next, c.pending_end)),
            query.as_ref().map(|c| (c.track_idx, c.next, c.pending_end)),
        ];
        for (track_idx, next, pending_end) in cursors.into_iter().flatten() {
            let first = self.index.tracks[track_idx].block_first as usize;
            for bi in next..pending_end {
                if let Some(b) = self.index.blocks.get(first + bi) {
                    if let Some(path) = self.index.file_paths.get(b.pack_path_id as usize) {
                        prot.entry(path.clone())
                            .or_default()
                            .push((b.pack_offset, b.pack_offset + b.block_length));
                    }
                }
            }
        }
        for (track_id, frame) in self.playheads.borrow().iter() {
            let Some(t) = self.index.tracks.iter().find(|t| t.track_id == *track_id) else {
                continue;
            };
            let Some(g) = self.locate_frame(*frame) else {
                continue;
            };
            let last_gop = t.gop_first as usize + t.gop_count as usize - 1;
            for gi in
                g.saturating_sub(SPARSE_WINDOW_BEHIND)..=(g + SPARSE_WINDOW_AHEAD).min(last_gop)
            {
                if let Some(gop) = self.index.gops.get(gi) {
                    if let Some(path) = self.index.file_paths.get(gop.pack_path_id as usize) {
                        prot.entry(path.clone())
                            .or_default()
                            .push((gop.pack_offset, gop.pack_offset + gop.byte_length));
                    }
                }
            }
        }
        // 2) 候选页：不在任何受保护区间内的页；排序键 = 最近访问序号（越久没读写越先回收）。
        //    视频页随播放头前进而变冷、停掉的轨不再被读，都自然排到前面；普通消息轨刚读过的页留着
        struct Cand {
            path: String,
            page: u32,
            len: usize,
            last_access: u64,
        }
        let mut cands: Vec<Cand> = Vec::new();
        for (path, entry) in &self.packs {
            let Some(sp) = entry.sparse.as_ref() else {
                continue;
            };
            let ps = sp.page_size as u64;
            let empty: Vec<(u64, u64)> = Vec::new();
            let ranges: &[(u64, u64)] = prot.get(path).map(|v| v.as_slice()).unwrap_or(&empty);
            for (page, pg) in &sp.pages {
                let a = *page as u64 * ps;
                let b = a + pg.data.len() as u64;
                if ranges.iter().any(|&(s0, e0)| a < e0 && s0 < b) {
                    continue;
                }
                cands.push(Cand {
                    path: path.clone(),
                    page: *page,
                    len: pg.data.len(),
                    last_access: pg.last_access.get(),
                });
            }
        }
        cands.sort_unstable_by(|x, y| {
            x.last_access
                .cmp(&y.last_access)
                .then(x.path.cmp(&y.path))
                .then(x.page.cmp(&y.page))
        });
        // 3) 回收到低水位
        let mut freed = 0usize;
        for c in cands {
            if self.sparse_bytes <= target {
                break;
            }
            if let Some(sp) = self.packs.get_mut(&c.path).and_then(|e| e.sparse.as_mut()) {
                if sp.pages.remove(&c.page).is_some() {
                    sp.resident_bytes -= c.len;
                    self.sparse_bytes -= c.len;
                    freed += c.len;
                    self.sparse_evicted_bytes += c.len as u64;
                    self.sparse_evicted_pages += 1;
                }
            }
        }
        freed
    }

    /// 一条视频轨已装载（GOP 字节齐全）的时间段，供缓冲前沿显示：[[起 ns, 止 ns], ...]，相邻段合并。
    /// 按 GOP 走。曾由 TS 侧对每一帧各查一次 GOP（当时那次查询还是平方级）：一小时的录制每轨两万多帧，
    /// 一次刷新要算几十秒，而请求每秒一个——worker 被占满，视频帧请求永远排不上队。
    pub fn covered_spans_json(&self, track_id: u32) -> String {
        let Some(t) = self.index.tracks.iter().find(|t| t.track_id == track_id) else {
            return "[]".into();
        };
        let (s, n) = (t.gop_first as usize, t.gop_count as usize);
        let mut spans: Vec<(u64, u64)> = Vec::new();
        for gi in s..s + n {
            let Some(gop) = self.index.gops.get(gi) else {
                continue;
            };
            let Some(path) = self.index.file_paths.get(gop.pack_path_id as usize) else {
                continue;
            };
            let Some(sp) = self.packs.get(path).and_then(|e| e.sparse.as_ref()) else {
                continue;
            };
            // GOP 的整段字节都要落在已装载的页里
            let end = gop.pack_offset + gop.byte_length;
            let mut cursor = gop.pack_offset;
            while cursor < end {
                let page = (cursor / sp.page_size as u64) as u32;
                match sp.pages.get(&page) {
                    Some(pg) if !pg.data.is_empty() => {
                        cursor = (page as u64 + 1) * sp.page_size as u64
                    }
                    _ => break,
                }
            }
            if cursor < end {
                continue;
            }
            let start_ns = gop.start_pts_ns;
            // 段尾 = 下一个 GOP 的起点；末个 GOP = 末帧 pts + 一帧间隔
            let end_ns = if gi + 1 < s + n {
                self.index.gops[gi + 1].start_pts_ns
            } else {
                let first = self.gop_first_frames[gi] as usize;
                let last = first + gop.frame_count as usize;
                let p_last = self
                    .index
                    .frames
                    .get(last.saturating_sub(1))
                    .map(|f| f.pts_ns)
                    .unwrap_or(start_ns);
                let p_prev = self
                    .index
                    .frames
                    .get(last.saturating_sub(2))
                    .map(|f| f.pts_ns)
                    .unwrap_or(start_ns);
                let interval = if last >= 2 && last - 2 >= first {
                    p_last.saturating_sub(p_prev)
                } else {
                    0
                };
                p_last + if interval > 0 { interval } else { 33_000_000 }
            };
            if let Some(prev) = spans.last_mut() {
                if prev.1 >= start_ns {
                    prev.1 = prev.1.max(end_ns);
                    continue;
                }
            }
            spans.push((start_ns, end_ns.max(start_ns)));
        }
        let body: Vec<String> = spans.iter().map(|(a, b)| format!("[{a},{b}]")).collect();
        format!("[{}]", body.join(","))
    }

    /// pack 已装载字节数（稀疏）；稠密 pack 返回整包大小。
    pub fn pack_resident_bytes(&self, path: &str) -> f64 {
        match self.packs.get(path) {
            Some(e) if e.sparse.is_some() => {
                e.sparse.as_ref().map(|s| s.resident_bytes).unwrap_or(0) as f64
            }
            Some(e) => e.data.len() as f64,
            None => 0.0,
        }
    }

    /// 稀疏 pack 的已装载字节区间（E6 缓冲前沿可视化）：合并相邻页成
    /// [[start,end],...]（字节区间，含头不含尾）。稠密/未声明的 pack 返回空数组。
    pub fn pack_coverage(&self, path: &str) -> String {
        let Some(entry) = self.packs.get(path) else {
            return "[]".into();
        };
        let Some(sp) = entry.sparse.as_ref() else {
            return "[]".into();
        };
        let ps = sp.page_size as u64;
        let mut ranges: Vec<(u64, u64)> = Vec::new();
        for (page, pg) in &sp.pages {
            let start = *page as u64 * ps;
            let end = start + pg.data.len() as u64;
            if let Some(last) = ranges.last_mut() {
                if last.1 >= start {
                    last.1 = last.1.max(end);
                    continue;
                }
            }
            ranges.push((start, end));
        }
        let body = ranges
            .iter()
            .map(|(a, b)| format!("[{},{}]", a, b))
            .collect::<Vec<_>>()
            .join(",");
        format!("[{}]", body)
    }

    /// 稀疏 pack 的总长与页大小（未声明返回 0）。
    pub fn sparse_pack_info(&self, path: &str) -> String {
        match self.packs.get(path) {
            Some(e) if e.sparse.is_some() => {
                let sp = e.sparse.as_ref().unwrap();
                format!(
                    r#"{{"totalLen":{},"pageSize":{}}}"#,
                    sp.total_len, sp.page_size
                )
            }
            _ => r#"{"totalLen":0,"pageSize":0}"#.into(),
        }
    }

    /// 包是否已有该 pack 数据。
    pub fn has_pack(&self, path: &str) -> bool {
        self.packs.contains_key(path)
    }

    /// 设置 pack 缓存预算（字节）。超预算自动淘汰最久未用的 pack。
    pub fn set_pack_budget(&mut self, bytes: f64) {
        self.pack_budget = (bytes.max(64.0 * 1024.0 * 1024.0)) as usize; // 下限 64 MiB
        self.enforce_pack_budget("");
    }

    /// 当前 pack 缓存占用（字节）与预算。
    pub fn pack_budget_stats(&self) -> String {
        format!(
            r#"{{"used":{},"budget":{},"packs":{}}}"#,
            self.pack_bytes,
            self.pack_budget,
            self.packs.len()
        )
    }

    /// 读 pack 数据。未加载返回 None。
    /// 注意 &self：读取路径不刷新时钟；淘汰顺序按插入序（FIFO），
    /// 回放/查询的 pack 下载 ≈ 时间序，最早下载的最早淘汰，语义近似 LRU。
    /// 淘汰：总量超预算时按插入序（seq 最小者先）丢弃到预算以内。
    fn enforce_pack_budget(&mut self, skip: &str) {
        if self.pack_bytes <= self.pack_budget {
            return;
        }
        let over = self.pack_bytes - self.pack_budget;
        let mut victims: Vec<(String, u64, usize)> = self
            .packs
            .iter()
            // 稀疏 pack 由 gc_sparse_pages 管：它的 data 为空，按 0 字节算会被「白淘汰」——页全丢、账面却没减
            .filter(|(k, e)| k.as_str() != skip && e.sparse.is_none())
            .map(|(k, e)| (k.clone(), e.last_use, e.data.len()))
            .collect();
        victims.sort_by_key(|(_, seq, _)| *seq);
        let mut freed = 0usize;
        for (path, _, size) in victims {
            if freed >= over {
                break;
            }
            if self.packs.remove(&path).is_some() {
                self.pack_bytes -= size;
                freed += size;
                // pack 字节已不在内存：其块/cell 缓存一并失效
                self.block_cache.borrow_mut().retain(|k, _| k.0 != path);
            }
        }
    }

    pub fn track_count(&self) -> usize {
        self.index.tracks.len()
    }

    pub fn channel_count(&self) -> usize {
        self.index.channels.len()
    }

    /// 数值 API 统一 f64：wasm-bindgen 对 u64 返回 BigInt，
    /// JS 侧与 Number 混算易出错；UI 用 f64（纳秒 > 2^53 的精度损失 ~0.1ns 可接受）。
    pub fn message_count(&self) -> f64 {
        self.index
            .blocks
            .iter()
            .map(|b| b.message_count)
            .sum::<u64>() as f64
    }

    pub fn start_time_ns(&self) -> f64 {
        self.index.start_time_ns as f64
    }

    pub fn end_time_ns(&self) -> f64 {
        self.index.end_time_ns as f64
    }

    /// 通道清单（JSON 数组：[{id,topic,encoding,trackId,kind,schemaName}]）。
    pub fn channels_json(&self) -> String {
        let mut items: Vec<String> = Vec::new();
        // 每条轨的消息总数（块级计数相加）：给前端 Topics 侧栏算频率用
        let mut track_counts: std::collections::HashMap<u32, u64> =
            std::collections::HashMap::new();
        for b in &self.index.blocks {
            *track_counts.entry(b.track_id).or_insert(0) += b.message_count;
        }
        for c in &self.index.channels {
            let kind = self
                .index
                .tracks
                .iter()
                .find(|t| t.track_id == c.track_id)
                .map(|t| t.kind.as_str())
                .unwrap_or("");
            let schema_name = self
                .schema_names
                .get(&c.channel_id)
                .map(String::as_str)
                .unwrap_or("");
            let paths = self
                .schema_paths
                .get(&c.channel_id)
                .map(|list| {
                    list.iter()
                        .map(|p| json_str(p))
                        .collect::<Vec<_>>()
                        .join(",")
                })
                .unwrap_or_default();
            let summaries = self
                .schema_summaries
                .get(&c.channel_id)
                .cloned()
                .unwrap_or_else(|| "[]".to_string());
            let (rec, bounds) = self
                .schema_recommend
                .get(&c.channel_id)
                .cloned()
                .unwrap_or_else(|| (String::new(), "null".to_string()));
            let count = track_counts.get(&c.track_id).copied().unwrap_or(0);
            items.push(format!(
                r#"{{"id":{},"topic":{},"encoding":{},"trackId":{},"kind":{},"schemaName":{},"count":{},"paths":[{}],"summaries":{},"recommendedPanel":{},"sceneBounds":{}}}"#,
                c.channel_id,
                json_str(&c.topic),
                json_str(&c.message_encoding),
                if c.track_id == xv_format::UNASSIGNED_TRACK {
                    -1
                } else {
                    c.track_id as i64
                },
                json_str(kind),
                json_str(schema_name),
                count,
                paths,
                summaries,
                json_str(&rec),
                bounds
            ));
        }
        format!("[{}]", items.join(","))
    }

    /// 轨道清单（JSON）。
    pub fn tracks_json(&self) -> String {
        let mut items: Vec<String> = Vec::new();
        for t in &self.index.tracks {
            items.push(format!(
                r#"{{"id":{},"kind":{},"codec":{},"blocks":{},"gops":{},"frames":{},"bitrate":{}}}"#,
                t.track_id,
                json_str(t.kind.as_str()),
                json_str(&t.codec),
                t.block_count,
                t.gop_count,
                t.frame_count,
                t.declared_bitrate
            ));
        }
        format!("[{}]", items.join(","))
    }

    /// Index only, one row per track in tracks_json order. Each row contains
    /// track ID, messages, block bytes, raw and stored payload bytes, first
    /// and last block times (ns). Empty tracks have no time range.
    pub fn track_totals(&self) -> Vec<u64> {
        let mut totals = Vec::with_capacity(self.index.tracks.len() * 7);
        for track in &self.index.tracks {
            let blocks = self.index.track_blocks(track);
            let mut row = [track.track_id as u64, 0, 0, 0, 0, 0, 0];
            for b in blocks {
                row[1] = row[1].saturating_add(b.message_count);
                row[2] = row[2].saturating_add(b.block_length);
                // An unknown payload size in even one block invalidates the
                // ratio. The UI rejects saturated (unsafe) integer totals.
                if b.message_count > 0 && (b.uncompressed_size == 0 || b.stored_size == 0) {
                    row[3] = u64::MAX;
                }
                row[3] = row[3].saturating_add(b.uncompressed_size);
                row[4] = row[4].saturating_add(b.stored_size);
            }
            if let (Some(first), Some(last)) = (blocks.first(), blocks.last()) {
                row[5] = first.start_time_ns;
                row[6] = last.end_time_ns;
            }
            totals.extend_from_slice(&row);
        }
        totals
    }

    /// 需要的 pack 文件名（用于 JS 侧预取决策）。
    pub fn pack_paths_json(&self) -> String {
        let items: Vec<String> = self.index.file_paths.iter().map(|p| json_str(p)).collect();
        format!("[{}]", items.join(","))
    }

    /// seek：返回视频帧命中（JSON: {trackId: frameIndex}）。
    /// 结构化消息快照经 `block_messages` 按需读取。
    pub fn seek_video(&self, time_ns: f64) -> String {
        let time_ns = time_ns as u64;
        let mut hits: Vec<String> = Vec::new();
        for track in &self.index.tracks {
            if track.kind != xv_format::TrackKind::Video
                && track.kind != xv_format::TrackKind::Image
            {
                continue;
            }
            if track.gop_count == 0 {
                continue;
            }
            let Ok(gop_idx) = self.index.find_gop_index(track, time_ns) else {
                continue;
            };
            let gop_global = track.gop_first as usize + gop_idx;
            let range = self.gop_frame_range(gop_global);
            // 与 XvpPlayer 一致：t 早于视频首帧时钳制到首帧（从头播放显示画面）
            let mut hit = range.start;
            for (i, f) in self.index.frames[range.clone()].iter().enumerate() {
                if f.pts_ns <= time_ns {
                    hit = range.start + i;
                } else {
                    break;
                }
            }
            hits.push(format!(r#""{}":{}"#, track.track_id, hit));
        }
        format!("{{{}}}", hits.join(","))
    }

    /// 读取一帧视频（长度前缀 NAL 字节），供 WebCodecs VideoDecoder。
    pub fn video_frame(&self, track_id: u32, frame_index: usize) -> Result<Vec<u8>, JsError> {
        let _ = track_id; // 帧归属已由 GOP 遍历确定；参数保留给 API 对称性
                          // 播放头：滑动窗口回收的锚点（取页路径 ensureGopForFrame 也会登记，这里是兜底）
        self.note_playhead(frame_index);
        let frame = {
            let f = self
                .index
                .frames
                .get(frame_index)
                .ok_or_else(|| JsError::new("frame_index 越界"))?;
            (f.byte_offset, f.byte_length)
        };
        // 定位帧所属 GOP：O(log GOP 数)。曾对全部 GOP 逐个「从头累加帧数」再比对——GOP 数的平方级，
        // 一小时的录制（每轨上千个 GOP）每帧要算上百万次。
        let gop = self
            .index
            .gops
            .get(
                self.locate_frame(frame_index)
                    .ok_or_else(|| JsError::new("帧不属于任何 GOP"))?,
            )
            .ok_or_else(|| JsError::new("GOP 越界"))?;
        // owned String：结束对 index 的借用，pack_data 需要 &mut self
        let path = self
            .index
            .file_paths
            .get(gop.pack_path_id as usize)
            .ok_or_else(|| JsError::new("pack 路径越界"))?
            .to_string();
        let gop_offset = gop.pack_offset;
        let gop_len = gop.byte_length;
        let payload = self
            .read_pack_range(&path, gop_offset, gop_len as usize)
            .ok_or_else(|| {
                JsError::new(&format!(
                    "pack 数据未装载：{path} [{gop_offset}..+{gop_len}]"
                ))
            })?;
        let f = payload
            .get(frame.0 as usize..(frame.0 + frame.1) as usize)
            .ok_or_else(|| JsError::new("帧数据越界"))?;
        Ok(f.to_vec())
    }

    /// 读 pack 的一段：稠密 pack 切片；稀疏 pack 从页里拼（有缺页返回 None）。
    fn read_pack_range(&self, path: &str, offset: u64, len: usize) -> Option<Vec<u8>> {
        self.pack_view(path, offset, len)
            .map(std::borrow::Cow::into_owned)
    }

    fn pack_view(&self, path: &str, offset: u64, len: usize) -> Option<std::borrow::Cow<'_, [u8]>> {
        match self.packs.get(path) {
            Some(e) if e.sparse.is_some() => {
                let sp = e.sparse.as_ref().unwrap();
                let now = self.access_clock.get() + 1;
                self.access_clock.set(now);
                let out = sp.read(Some(now), offset, len);
                // 缺页（不是越界）→ 登记，调用方按页取回后重跑
                if out.is_none()
                    && offset + len as u64 <= sp.total_len
                    && !sp.missing_pages(offset, len as u64).is_empty()
                {
                    self.note_fault(path, offset, len as u64);
                }
                out.map(std::borrow::Cow::Owned)
            }
            Some(e) => e
                .data
                .get(offset as usize..(offset as usize + len))
                .map(std::borrow::Cow::Borrowed),
            // 未声明的 pack：同样算缺页（调用方先声明、再按页取回）
            None => {
                if self.faults_on {
                    self.note_fault(path, offset, len as u64);
                }
                None
            }
        }
    }

    /// 一段 pack 数据当前读不到（未声明，或稀疏包缺页；越界不算）。
    fn range_missing(&self, path: &str, offset: u64, len: u64) -> bool {
        match self.packs.get(path) {
            None => self.faults_on,
            Some(e) => match &e.sparse {
                Some(sp) => {
                    offset + len <= sp.total_len && !sp.missing_pages(offset, len).is_empty()
                }
                None => false,
            },
        }
    }

    /// 按块懒加载开关：开启后，读不到的 pack 数据（未声明 / 稀疏缺页）会登记为缺页，
    /// 调用方用 take_faults_json 取走、按页取回、重跑查询。稀疏模式打开包时设置。
    pub fn set_block_lazy(&mut self, on: bool) {
        self.faults_on = on;
        if !on {
            self.faults.borrow_mut().clear();
            self.fault_seen.borrow_mut().clear();
            self.series_cursor.borrow_mut().take();
            self.query_cursor.borrow_mut().take();
        }
    }

    /// 按块懒加载是否开启（loader 据此决定 pack 是整包装载还是只声明）。
    #[wasm_bindgen(getter)]
    pub fn block_lazy(&self) -> bool {
        self.faults_on
    }

    /// 这个通道在时刻 time_ns 所在的数据块现在读不到（未声明 / 稀疏缺页）。只看索引，极轻——
    /// 预热前先问它：数据都在，就不必把面板的查询再重跑一遍。
    /// 通道不存在 / 未入轨 / 视频轨返回 false（查询自己会给出明确的错误）。
    pub fn channel_block_missing(&self, channel_id: u16, time_ns: f64) -> bool {
        match self.locate_channel_block_inner(channel_id, time_ns) {
            Ok((_, block, path)) => {
                self.range_missing(&path, block.pack_offset, block.block_length)
            }
            Err(_) => false,
        }
    }

    /// 预热：把这些通道在时刻 time_ns 所在的数据块登记为缺页（只登记；返回值与 take_faults_json 同形，
    /// 取走即清）。调用方按页取回后，面板对这些通道的点查询就不必先失败一次。只看索引，不读数据。
    pub fn prefetch_channel_blocks_json(&self, channel_ids: &[u16], time_ns: f64) -> String {
        for &id in channel_ids {
            // 通道不存在 / 未入轨 / 视频轨：跳过（点查询自己会给出明确的错误）
            if let Ok((_, block, path)) = self.locate_channel_block_inner(id, time_ns) {
                if self.range_missing(&path, block.pack_offset, block.block_length) {
                    self.note_fault(&path, block.pack_offset, block.block_length);
                }
            }
        }
        self.take_faults_json()
    }

    /// 登记一次缺页：稀疏包里 [offset, offset+len) 有页还没装载（同一区间只记一次）。
    fn note_fault(&self, path: &str, offset: u64, len: u64) {
        let key = (path.to_string(), offset, len);
        if self.fault_seen.borrow_mut().insert(key.clone()) {
            self.faults.borrow_mut().push(key);
        }
    }

    /// 取走自上次以来登记的全部缺页区间：[["pack 路径", 偏移, 长度], ...]（取走即清空）。
    /// 调用方按页取回，然后重跑查询。
    pub fn take_faults_json(&self) -> String {
        let list = std::mem::take(&mut *self.faults.borrow_mut());
        self.fault_seen.borrow_mut().clear();
        let body: Vec<String> = list
            .iter()
            .map(|(p, o, l)| format!("[{},{},{}]", json_str(p), o, l))
            .collect();
        format!("[{}]", body.join(","))
    }

    /// 探查链的批量登记：track_idx 轨的第 block_index 块缺数据时，把它前面最多
    /// PROBE_BATCH_BLOCKS 块一并登记。「往回找最近的有消息的块」是逐块探查，每缺一块就是一个
    /// 来回——一次把前面一段都取回，长录制下回看几百块也只需几十个来回。
    fn note_probe_faults(&self, track_idx: usize, block_index: usize) {
        let blocks = self.index.track_blocks(&self.index.tracks[track_idx]);
        let mut bytes = 0u64;
        for b in blocks[..block_index].iter().rev().take(PROBE_BATCH_BLOCKS) {
            if bytes >= PROBE_BATCH_BYTES {
                break;
            }
            bytes += b.block_length;
            if let Some(path) = self.index.file_paths.get(b.pack_path_id as usize) {
                self.note_fault(path, b.pack_offset, b.block_length);
            }
        }
    }

    /// 曲线查询一批取回的字节上限：稀疏页预算的一半。窗口装得下就尽量一次取完；窗口比预算还大时
    /// 靠断点续算一轮一轮推进——批不能大到装不进预算（批与待续算范围在回收时受保护）。
    fn series_batch_bytes(&self) -> u64 {
        (self.sparse_budget / 2) as u64
    }

    /// 曲线查询撞上缺块后的批量登记：从 candidates（轨内块下标，升序）里再找最多一批在 [t0, t1] 内
    /// 读不到的块（字节上限见 series_batch_bytes，块数上限 SERIES_BATCH_BLOCKS；至少含一块，保证推进），
    /// 让调用方一次取回一整批。返回 (登记的块数, 最后登记的块的下标 + 1)。
    fn note_series_batch<I>(
        &self,
        blocks: &[xv_format::index::BlockRecord],
        candidates: I,
        t0: u64,
        t1: u64,
    ) -> (usize, usize)
    where
        I: IntoIterator<Item = usize>,
    {
        let mut n = 0usize;
        let mut end = 0usize;
        let mut bytes = 0u64;
        for bi in candidates {
            let Some(b) = blocks.get(bi) else { break };
            if b.start_time_ns > t1 {
                break;
            }
            if b.end_time_ns < t0 {
                continue;
            }
            if n + 1 >= SERIES_BATCH_BLOCKS || bytes >= self.series_batch_bytes() {
                break;
            }
            bytes += b.block_length;
            let Some(path) = self.index.file_paths.get(b.pack_path_id as usize) else {
                continue;
            };
            if self.range_missing(path, b.pack_offset, b.block_length) {
                self.note_fault(path, b.pack_offset, b.block_length);
                n += 1;
                end = bi + 1;
            }
        }
        (n, end)
    }

    /// 轨内落在 [t0, t1] 里的块的下标（升序；块的时间范围覆盖块内全部消息）。
    fn window_blocks(blocks: &[xv_format::index::BlockRecord], t0: u64, t1: u64) -> Vec<usize> {
        blocks
            .iter()
            .enumerate()
            .filter(|(_, b)| !(b.end_time_ns < t0 || b.start_time_ns > t1))
            .map(|(bi, _)| bi)
            .collect()
    }

    /// 某通道所在轨在 [t0,t1] 内的数据量（只看索引，不读数据）：(块数, 字节数, 消息数)。
    /// 字节数与消息数按整块算——块里还有同轨的其它通道，读这条曲线就是把这些块整个读进来。
    /// 给调用方决定这个窗口的曲线要不要全量取——块又多又大时只抽一部分画概览。
    fn channel_window_stats(&self, channel_id: u16, t0: f64, t1: f64) -> Option<(usize, u64, u64)> {
        let channel = self
            .index
            .channels
            .iter()
            .find(|c| c.channel_id == channel_id)?;
        if channel.track_id == xv_format::UNASSIGNED_TRACK {
            return None;
        }
        let track_idx = self
            .index
            .tracks
            .iter()
            .position(|t| t.track_id == channel.track_id)?;
        let (t0, t1) = (t0 as u64, t1 as u64);
        let blocks = self.index.track_blocks(&self.index.tracks[track_idx]);
        let mut stats = (0usize, 0u64, 0u64);
        for &bi in &Self::window_blocks(blocks, t0, t1) {
            let b = &blocks[bi];
            stats.0 += 1;
            stats.1 += b.block_length;
            stats.2 += b.message_count;
        }
        Some(stats)
    }

    /// 帧所在 GOP 的 pack 区间（E1：TS 侧据此按页拉取）。
    pub fn gop_range_for_frame(&self, frame_index: usize) -> String {
        match self.gop_range_of(frame_index) {
            Some((path, offset, len)) => format!(
                r#"{{"path":{},"offset":{},"length":{}}}"#,
                json_str(&path),
                offset,
                len
            ),
            None => r#"{"path":"","offset":0,"length":0}"#.into(),
        }
    }

    /// 一帧自己的字节在 pack 里的区间：`{"path","offset","length"}`（GOP 起点 + 帧在 GOP 内的偏移）。
    /// N5：TS 侧据此只取这一帧所在的页，不等整个 GOP。
    pub fn frame_range_for_frame(&self, frame_index: usize) -> String {
        match self.frame_range_of(frame_index) {
            Some((path, offset, len)) => format!(
                r#"{{"path":{},"offset":{},"length":{}}}"#,
                json_str(&path),
                offset,
                len
            ),
            None => r#"{"path":"","offset":0,"length":0}"#.into(),
        }
    }

    /// 只读一帧自己的字节（长度前缀 NAL），不等整个 GOP 的页到位。
    /// 与 `video_frame` 的区别：`video_frame` 要先读出整个 GOP 负载（稀疏模式下 GOP 的页得全部装载），
    /// 这里只读这一帧所在的页。高倍速只出关键帧、暂停态 seek 先出关键帧用。缺页同样登记，调用方取回后重调。
    pub fn video_frame_alone(&self, frame_index: usize) -> Result<Vec<u8>, JsError> {
        self.note_playhead(frame_index);
        let (path, offset, len) = self
            .frame_range_of(frame_index)
            .ok_or_else(|| JsError::new("frame_index 越界"))?;
        self.read_pack_range(&path, offset, len as usize)
            .ok_or_else(|| JsError::new(&format!("pack 数据未装载：{path} [{offset}..+{len}]")))
    }

    /// Speculative access must not register a fault, move the eviction
    /// window, or promote speculative pages over a real playback read.
    pub fn peek_video_keyframe(&self, frame_index: usize) -> Option<Vec<u8>> {
        self.peek_video_packet(frame_index, true, 1024 * 1024)
    }

    /// Only copy a cached delta if it fits the remaining compressed packet budget.
    pub fn peek_video_delta(&self, frame_index: usize, remaining: u32) -> Option<Vec<u8>> {
        self.peek_video_packet(frame_index, false, remaining.min(1024 * 1024).into())
    }

    fn peek_video_packet(&self, frame_index: usize, key: bool, limit: u64) -> Option<Vec<u8>> {
        let frame = self.index.frames.get(frame_index)?;
        if frame.is_keyframe() != key || frame.byte_length == 0 || frame.byte_length > limit {
            return None;
        }
        let gop = self.index.gops.get(self.locate_frame(frame_index)?)?;
        if frame.byte_offset.checked_add(frame.byte_length)? > gop.byte_length {
            return None;
        }
        let path = self.index.file_paths.get(gop.pack_path_id as usize)?;
        let pages = self.packs.get(path)?.sparse.as_ref()?;
        pages.read(
            None,
            gop.pack_offset.checked_add(frame.byte_offset)?,
            frame.byte_length as usize,
        )
    }

    /// 帧自己的字节区间：(pack 路径, pack 内偏移, 长度)。
    fn frame_range_of(&self, frame_index: usize) -> Option<(String, u64, u64)> {
        let frame = self.index.frames.get(frame_index)?;
        let gop = self.index.gops.get(self.locate_frame(frame_index)?)?;
        Some((
            self.index
                .file_paths
                .get(gop.pack_path_id as usize)?
                .clone(),
            gop.pack_offset + frame.byte_offset,
            frame.byte_length,
        ))
    }

    /// 读取视频轨 extradata（参数集，长度前缀 NAL）。
    pub fn video_extradata(&self, track_id: u32) -> Vec<u8> {
        self.index
            .tracks
            .iter()
            .find(|t| t.track_id == track_id)
            .map(|t| t.extradata.clone())
            .unwrap_or_default()
    }

    /// 帧数。
    pub fn frame_count(&self, track_id: u32) -> usize {
        self.index
            .tracks
            .iter()
            .find(|t| t.track_id == track_id)
            .map(|t| t.frame_count as usize)
            .unwrap_or(0)
    }

    /// 视频轨在帧表里的起始下标（`frame_pts` / `frame_is_keyframe` 用的是全包统一的帧下标）。
    pub fn frame_first(&self, track_id: u32) -> usize {
        self.index
            .tracks
            .iter()
            .find(|t| t.track_id == track_id)
            .map(|t| t.frame_first as usize)
            .unwrap_or(0)
    }

    /// 帧 pts（纳秒）。
    pub fn frame_pts(&self, frame_index: usize) -> f64 {
        self.index
            .frames
            .get(frame_index)
            .map(|f| f.pts_ns as f64)
            .unwrap_or(0.0)
    }

    /// 帧所属 GOP 的首帧下标（即关键帧；解码起点）。
    pub fn gop_first_frame(&self, frame_index: usize) -> usize {
        match self.locate_frame(frame_index) {
            Some(g) => self.gop_first_frames[g] as usize,
            None => frame_index,
        }
    }

    /// 帧是否关键帧。
    pub fn frame_is_keyframe(&self, frame_index: usize) -> bool {
        self.index
            .frames
            .get(frame_index)
            .map(|f| f.is_keyframe())
            .unwrap_or(false)
    }

    /// 结构化轨某块的消息 JSON（调试/原始面板用；大消息建议走二进制接口）。
    pub fn block_messages_json(&self, block_index: usize) -> Result<String, JsError> {
        let block = self
            .index
            .blocks
            .get(block_index)
            .ok_or_else(|| JsError::new("block_index 越界"))?;
        let path = self
            .index
            .file_paths
            .get(block.pack_path_id as usize)
            .ok_or_else(|| JsError::new("pack 路径越界"))?
            .to_string();
        let b_off = block.pack_offset;
        let b_len = block.block_length;
        let bytes = self
            .read_pack_range(
                &path,
                b_off as usize as u64,
                ((b_off + b_len) as usize) - (b_off as usize),
            )
            .ok_or_else(|| JsError::new(&format!("pack 数据未装载：{path}")))?;
        let header =
            xv_format::BlockHeader::decode(&bytes).map_err(|e| JsError::new(&e.to_string()))?;
        if header.cell_table_length == 0 {
            return Err(JsError::new("视频块无消息"));
        }
        let cells = xv_format::decode_cell_table(
            &bytes[header.cell_table_offset as usize..][..header.cell_table_length as usize],
            header.start_time_ns,
        )
        .map_err(|e| JsError::new(&e.to_string()))?;
        let payload_start = (header.cell_table_offset + header.cell_table_length) as usize;
        let mut msgs: Vec<String> = Vec::new();
        for cell in &cells {
            let cb = &bytes[payload_start + cell.payload_offset as usize
                ..payload_start + cell.payload_offset as usize + cell.stored_size as usize];
            let data: Vec<u8> = match header.compression {
                xv_format::Compression::None => cb.to_vec(),
                xv_format::Compression::Zstd | xv_format::Compression::ZstdDict => {
                    xv_playback1::zstd_decompress(cb)
                        .map_err(|e| JsError::new(&format!("zstd：{e}")))?
                }
                _ => return Err(JsError::new("压缩方式不支持")),
            };
            for m in xv_format::decode_messages(&data).map_err(|e| JsError::new(&e.to_string()))? {
                msgs.push(format!(
                    r#"{{"channel":{},"seq":{},"t":{},"size":{}}}"#,
                    m.channel_id,
                    m.sequence,
                    m.log_time_ns,
                    m.data.len()
                ));
            }
        }
        Ok(format!("[{}]", msgs.join(",")))
    }
    /// 结构化通道在时刻 t 的最新消息（Raw 面板）：JSON 含 base64 数据。
    /// 数值序列提取（Plot 面板）：
    /// path = "__size" 为消息尺寸曲线（任何通道可用）；
    /// 其他 path 按 JSON 字段路径提取（a.b.0.c，数组用数字下标），仅 json 编码消息。
    ///
    /// 稀疏包缺页时把查询范围内缺的块一次登记完再报错（见 take_faults_json），
    /// 调用方按页取回后重跑，不必每缺一块一个来回。
    ///
    /// max_blocks > 0 且窗口内的块比它多时只读均匀抽取的这么多块（首尾都在），结果多出
    /// sampled / blocksRead / blocksTotal——概览曲线不必读完整条轨，传输量有界。
    pub fn numeric_series(
        &self,
        channel_id: u16,
        t0: f64,
        t1: f64,
        path: &str,
        filter: &str,
        max_blocks: u32,
    ) -> Result<String, JsError> {
        self.numeric_series_inner(channel_id, t0, t1, path, filter, max_blocks)
            .map_err(|e| JsError::new(&e))
    }

    /// numeric_series 的实现：错误用 String（原生单测可跑，不必构造 JsError）。
    #[allow(clippy::too_many_arguments)]
    fn numeric_series_inner(
        &self,
        channel_id: u16,
        t0: f64,
        t1: f64,
        path: &str,
        filter: &str,
        max_blocks: u32,
    ) -> Result<String, String> {
        let (t0, t1) = (t0 as u64, t1 as u64);
        let channel = self
            .index
            .channels
            .iter()
            .find(|c| c.channel_id == channel_id)
            .ok_or_else(|| "通道不存在".to_string())?;
        if channel.track_id == xv_format::UNASSIGNED_TRACK {
            return Err("通道未入轨".to_string());
        }
        let track_idx = self
            .index
            .tracks
            .iter()
            .position(|t| t.track_id == channel.track_id)
            .ok_or_else(|| "轨道不存在".to_string())?;
        let blocks = self.index.track_blocks(&self.index.tracks[track_idx]);
        if blocks.is_empty() {
            return Err("轨道无块".to_string());
        }
        let is_size = path == "__size";
        let is_publish = path == "__publish_ns";
        // 取值方式：JSON 通道直接在字节上按路径取（零解析）；ROS1/ROS2 消息先按定义
        // 解码成值再取（过滤表达式与取值共用解码结果）；只要 __size 且无过滤时不必解码。
        let is_json = channel.message_encoding.eq_ignore_ascii_case("json");
        // 借用 ros_reg 里的注册表；ros_reg 活到函数末尾
        let ros_reg = self.ros_channel(channel);
        let ros: Option<(&xv_format::SchemaRecord, &xv_rosmsg::TypeRegistry)> = ros_reg
            .as_ref()
            .and_then(|(schema, rc)| (**rc).as_ref().map(|reg| (*schema, reg)));
        if !is_size && !is_publish && !is_json && ros.is_none() {
            return Err("该通道的消息定义不是 .msg 文本（或缺失），暂时取不到数值字段".to_string());
        }
        // 要读的块：窗口内的全部；给了 max_blocks 且比它多时均匀抽这么多块（首尾都在）
        let all = Self::window_blocks(blocks, t0, t1);
        let blocks_total = all.len();
        let sampled = max_blocks > 0 && blocks_total > max_blocks as usize;
        let order = if sampled {
            Self::pick_evenly(&all, max_blocks as usize)
        } else {
            all
        };
        // 断点续算：同一查询上次因缺块中止，这次从停下的块继续，已累计的点保留。
        // 窗口比内存预算还大时只有这样才能推进——已处理的块被回收掉，再从头来只会原地打转。
        // 键里带抽块上限：同一窗口抽多少块是不同的查询。
        let key = (
            channel_id,
            t0,
            t1,
            path.to_string(),
            filter.to_string(),
            max_blocks,
        );
        let mut times: Vec<f64> = Vec::new();
        let mut values: Vec<f64> = Vec::new();
        let mut next = 0usize;
        if let Some(c) = self.series_cursor.borrow_mut().take() {
            if c.key == key {
                next = c.next;
                times = c.times;
                values = c.values;
            }
        }
        let start = order.partition_point(|&bi| bi < next);
        // 过滤表达式预解析（空 = 不过滤）；求值绑定：size + 消息 JSON
        let filter_expr = if filter.is_empty() {
            None
        } else {
            Some(xv_query::parse(filter).map_err(|e| e.to_string())?)
        };
        for (pos, &bi) in order.iter().enumerate().skip(start) {
            let block = &blocks[bi];
            let pack_path = self
                .index
                .file_paths
                .get(block.pack_path_id as usize)
                .ok_or_else(|| "pack 路径越界".to_string())?;
            // 闭包/迭代上下文无法 &mut touch：直接读（LRU 时钟由外层调用刷新）
            let Some(bytes) =
                self.read_pack_range(pack_path, block.pack_offset, block.block_length as usize)
            else {
                // 数据未装载：本块已由 read_pack_range 登记，再向前登记一批缺块（一次取回；
                // 抽块时只登记后面要读的块）；记下断点后报错——调用方取回后重跑同一查询，从本块继续
                let (n, end) =
                    self.note_series_batch(blocks, order[pos + 1..].iter().copied(), t0, t1);
                let pending_end = if n > 0 { end } else { bi + 1 };
                self.series_cursor.replace(Some(SeriesCursor {
                    key,
                    next: bi,
                    pending_end,
                    track_idx,
                    times,
                    values,
                }));
                return Err(format!("pack 数据未装载：{} 块", n + 1));
            };
            let header = xv_format::BlockHeader::decode(&bytes).map_err(|e| e.to_string())?;
            if header.cell_table_length == 0 {
                continue;
            }
            let cells = xv_format::decode_cell_table(
                &bytes[header.cell_table_offset as usize..][..header.cell_table_length as usize],
                header.start_time_ns,
            )
            .map_err(|e| e.to_string())?;
            let payload_start = (header.cell_table_offset + header.cell_table_length) as usize;
            for cell in &cells {
                if cell.channel_id != channel_id {
                    continue;
                }
                let cb = &bytes[payload_start + cell.payload_offset as usize
                    ..payload_start + cell.payload_offset as usize + cell.stored_size as usize];
                let data: Vec<u8> = match header.compression {
                    xv_format::Compression::None => cb.to_vec(),
                    xv_format::Compression::Zstd | xv_format::Compression::ZstdDict => {
                        xv_playback1::zstd_decompress(cb).map_err(|e| e.to_string())?
                    }
                    _ => continue,
                };
                for m in xv_format::decode_messages(&data).map_err(|e| e.to_string())? {
                    if m.channel_id != channel_id || m.log_time_ns < t0 || m.log_time_ns > t1 {
                        continue;
                    }
                    // ROS 消息整条解码成值；非 ROS 通道或解码失败时为 None
                    if (is_size || is_publish) && filter_expr.is_none() {
                        times.push(m.log_time_ns as f64);
                        values.push(if is_size {
                            m.data.len() as f64
                        } else {
                            m.publish_time_ns as f64
                        });
                        continue;
                    }
                    let decoded = match ros {
                        Some((s, reg)) => xv_rosmsg::decode_message(
                            &channel.message_encoding,
                            reg,
                            &s.name,
                            &m.data,
                        ),
                        None => None,
                    };
                    if let Some(expr) = &filter_expr {
                        let msg_json: Option<serde_json::Value> = if ros.is_some() {
                            decoded.as_ref().cloned()
                        } else {
                            std::str::from_utf8(&m.data)
                                .ok()
                                .and_then(|t| serde_json::from_str::<serde_json::Value>(t).ok())
                        };
                        if !xv_query::eval(expr, msg_json.as_ref(), m.data.len()).truthy() {
                            continue;
                        }
                    }
                    let value = if is_publish {
                        Some(m.publish_time_ns as f64)
                    } else if is_size {
                        Some(m.data.len() as f64)
                    } else if let Some(v) = &decoded {
                        xv_rosmsg::path_number(v, path)
                    } else {
                        xv_query::json_path_value(&m.data, path)
                    };
                    if let Some(v) = value {
                        times.push(m.log_time_ns as f64);
                        values.push(v);
                    }
                }
            }
        }
        // inf / nan 不是 JSON 数：值里写成 null（界面按「这一点没有值」画），最小值、最大值、均值只看有限值。
        // 一个有限值都没有时钳制为 0（与空集一致）
        let finite: Vec<f64> = values.iter().filter(|v| v.is_finite()).cloned().collect();
        let (min, max) = match (finite.first(), finite.last()) {
            (Some(&_), _) => (
                finite.iter().cloned().fold(f64::INFINITY, f64::min),
                finite.iter().cloned().fold(f64::NEG_INFINITY, f64::max),
            ),
            _ => (0.0, 0.0),
        };
        let mean = if finite.is_empty() {
            0.0
        } else {
            finite.iter().sum::<f64>() / finite.len() as f64
        };
        let values_json = values
            .iter()
            .map(|v| {
                if v.is_finite() {
                    format!("{v:?}")
                } else {
                    "null".to_string()
                }
            })
            .collect::<Vec<_>>()
            .join(",");
        let sampled_of = if sampled {
            format!(
                r#","sampled":true,"blocksRead":{},"blocksTotal":{}"#,
                order.len(),
                blocks_total
            )
        } else {
            String::new()
        };
        Ok(format!(
            r#"{{"times":{:?},"values":[{}],"min":{min},"max":{max},"mean":{mean},"count":{}{sampled_of}}}"#,
            times,
            values_json,
            values.len()
        ))
    }

    /// 某通道所在轨在 [t0,t1] 内的数据量：{"blocks","bytes","messages"}——字节数与消息数按整块算（含同轨的其它通道）。
    /// 通道不存在 / 未入轨返回全 0。
    pub fn channel_window_stats_json(&self, channel_id: u16, t0: f64, t1: f64) -> String {
        match self.channel_window_stats(channel_id, t0, t1) {
            Some((blocks, bytes, messages)) => {
                format!(r#"{{"blocks":{blocks},"bytes":{bytes},"messages":{messages}}}"#)
            }
            None => r#"{"blocks":0,"bytes":0,"messages":0}"#.into(),
        }
    }
    /// 从升序下标里均匀抽 k 个（首尾都在；要求 2 ≤ k ≤ 下标数）。
    fn pick_evenly(idx: &[usize], k: usize) -> Vec<usize> {
        let (n, step) = (idx.len(), k - 1);
        (0..k).map(|i| idx[(i * (n - 1)).div_ceil(step)]).collect()
    }

    /// base64 编码（纯 Rust 实现，无外部依赖）。
    fn b64_encode(data: &[u8]) -> String {
        const TABLE: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
        for chunk in data.chunks(3) {
            let b = [
                chunk[0],
                chunk.get(1).copied().unwrap_or(0),
                chunk.get(2).copied().unwrap_or(0),
            ];
            let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
            out.push(TABLE[(n >> 18) as usize & 63] as char);
            out.push(TABLE[(n >> 12) as usize & 63] as char);
            out.push(if chunk.len() > 1 {
                TABLE[(n >> 6) as usize & 63] as char
            } else {
                '='
            });
            out.push(if chunk.len() > 2 {
                TABLE[n as usize & 63] as char
            } else {
                '='
            });
        }
        out
    }

    /// 结构化通道在时刻 t 的最新消息（Raw 面板）。
    pub fn raw_message(&self, channel_id: u16, time_ns: f64) -> Result<String, JsError> {
        let (channel, seq, t, data) = self.find_latest_message(channel_id, time_ns)?;
        Ok(format!(
            r#"{{"channel":{},"topic":{},"seq":{},"t":{},"size":{},"base64":{}}}"#,
            channel_id,
            json_str(&channel.topic),
            seq,
            t,
            data.len(),
            json_str(&Self::b64_encode(&data))
        ))
    }

    /// 时刻 t 的最新消息 logTime（只查索引，极轻量；用于"消息没变就别重新解析"）。
    ///
    /// 快路径：块二级索引按通道二分，零解压、零消息解析（此前每次调用都会
    /// 解压该通道整块的全部 cell，是 3D 面板多通道播放掉帧的主因）。
    pub fn latest_log_time(&self, channel_id: u16, time_ns: f64) -> f64 {
        if self.mcap_prior.is_some() {
            return self
                .mcap_sample(channel_id, time_ns)
                .map_or(-1.0, |(t, _)| t as f64);
        }
        self.sample_at(channel_id, time_ns, false)
            .ok()
            .flatten()
            .map_or(-1.0, |hit| hit.stamp as f64)
    }

    /// 消息原始字节（不做 base64 包裹）。
    /// 场景面板高频解析用：省掉 base64 编解码与 JSON 外壳解析（大消息可达数 MB）。
    pub fn raw_message_bytes(&self, channel_id: u16, time_ns: f64) -> Result<Vec<u8>, JsError> {
        let (_channel, _seq, _t, data) = self.find_latest_message(channel_id, time_ns)?;
        Ok(data)
    }

    /// 点云通道在时刻 t 的最新消息：foxglove.PointCloud（protobuf）/
    /// sensor_msgs/PointCloud2（CDR）→ 小端 u32 头长度 + JSON 元数据 + 原始点字节。
    pub fn pointcloud_framed(&self, channel_id: u16, time_ns: f64) -> Result<Vec<u8>, JsError> {
        let (channel, t, data) = {
            let (channel, _seq, t, data) = self.find_latest_message(channel_id, time_ns)?;
            (channel, t, data)
        };
        let encoding = channel.message_encoding.as_str();
        let pc = match encoding {
            "protobuf" => pointcloud::parse_pointcloud_protobuf(&data),
            "cdr" => pointcloud::parse_pointcloud_cdr(&data),
            other => return Err(JsError::new(&format!("点云编码不支持：{other}"))),
        }
        .map_err(|e| JsError::new(&e))?;
        let fields: Vec<String> = pc
            .fields
            .iter()
            .map(|(name, offset, ty)| {
                format!(
                    r#"{{"name":{},"offset":{},"type":{}}}"#,
                    json_str(name),
                    offset,
                    ty
                )
            })
            .collect();
        let header = format!(
            r#"{{"channel":{},"topic":{},"t":{},"frameId":{},"pose":{{"position":{{"x":{},"y":{},"z":{}}},"orientation":{{"x":{},"y":{},"z":{},"w":{}}}}},"pointStride":{},"count":{},"fields":[{}]}}"#,
            channel_id,
            json_str(&channel.topic),
            t,
            json_str(&pc.frame_id),
            pc.position[0],
            pc.position[1],
            pc.position[2],
            pc.orientation[0],
            pc.orientation[1],
            pc.orientation[2],
            pc.orientation[3],
            pc.point_stride,
            pc.count(),
            fields.join(",")
        );
        let mut output = Vec::with_capacity(4 + header.len() + pc.data.len());
        output.extend_from_slice(&(header.len() as u32).to_le_bytes());
        output.extend_from_slice(header.as_bytes());
        output.extend_from_slice(&pc.data);
        Ok(output)
    }

    /// PointCloud2 二进制直通（P5 性能）：跳过 JSON/base64，直接返回
    /// 交错顶点缓冲 [x,y,z, r,g,b,a] × N（f32，28 字节/点）。
    /// 输出格式与 web 端 decodePointCloud 的 vertexData 完全一致，可直接喂渲染器。
    /// 返回：Uint8Array（首 4 字节为点数 u32 LE，随后为顶点数据）。
    pub fn ros_pointcloud2_vertices(
        &self,
        channel_id: u16,
        time_ns: f64,
    ) -> Result<Vec<u8>, JsError> {
        let (_channel, _seq, _t, data) = self.find_latest_message(channel_id, time_ns)?;
        xv_wasm_pointcloud2(&data, false).map_err(|e| JsError::new(&e))
    }

    /// Same vertex layout, followed by the ROS frame id in UTF-8.
    pub fn ros_pointcloud2_framed(
        &self,
        channel_id: u16,
        time_ns: f64,
    ) -> Result<Vec<u8>, JsError> {
        let (_, _, _, data) = self.find_latest_message(channel_id, time_ns)?;
        xv_wasm_pointcloud2(&data, true).map_err(|e| JsError::new(&e))
    }

    /// ROS 消息解码：按通道 schema 的 .msg 定义把 CDR 字节解成 JSON。
    /// 返回 JSON：{type, frameId?, value, schemaLines}
    /// schema 编码必须是 ros2msg/ros1msg（其它编码返回错误）。
    /// K3：独立 ROS 消息解码（实时流用）——schema 定义 + wire 编码 + 负载字节 → JSON 值。
    /// encoding: 消息编码（cdr/ros1）；schema_encoding: 定义编码（ros2msg/ros1msg）；
    /// schema_text: 消息定义全文；type_name: 类型名；data: 负载字节。
    pub fn decode_live_message(
        &self,
        encoding: String,
        schema_encoding: String,
        schema_text: String,
        type_name: String,
        data: Vec<u8>,
    ) -> Result<String, JsError> {
        let enc = encoding.to_ascii_lowercase();
        let wire = match enc.as_str() {
            "cdr" => xv_rosmsg::Wire::Cdr,
            "ros1" => xv_rosmsg::Wire::Ros1,
            other => return Err(JsError::new(&format!("实时解码不支持编码：{other}"))),
        };
        let schema_enc = schema_encoding.to_ascii_lowercase();
        if schema_enc != "ros2msg" && schema_enc != "ros1msg" {
            return Err(JsError::new(&format!(
                "schema 编码 {schema_enc} 不支持表驱动解码（需 ros2msg/ros1msg）"
            )));
        }
        // 与回放路径走同一套：嵌套类型（ROS1 的 MSG: 段）与 byte 的方言都在 Definition::registry 里处理
        let reg = xv_rosmsg::Definition {
            type_name: &type_name,
            encoding: &schema_enc,
            text: schema_text.as_bytes(),
        }
        .registry()
        .ok_or_else(|| JsError::new("实时解码：构建不了类型注册表"))?;
        let decoder = xv_rosmsg::Decoder::new(&reg);
        let value = decoder
            .decode(&type_name, &data, wire)
            .map_err(|e| JsError::new(&format!("ROS 解码失败：{e}")))?;
        Ok(format!(
            r#"{{"type":{},"value":{}}}"#,
            json_str(&type_name),
            value
        ))
    }

    pub fn ros_decode_message(&self, channel_id: u16, time_ns: f64) -> Result<String, JsError> {
        let (channel, _seq, t, data) = self.find_latest_message(channel_id, time_ns)?;
        let schema = self
            .index
            .schemas
            .iter()
            .find(|s| s.schema_id == channel.schema_id)
            .ok_or_else(|| JsError::new("通道无 schema（无法按 ROS 定义解码）"))?;
        let enc = schema.encoding.to_ascii_lowercase();
        if enc != "ros2msg" && enc != "ros1msg" {
            return Err(JsError::new(&format!(
                "schema 编码 {enc} 不支持表驱动解码（需 ros2msg/ros1msg）"
            )));
        }
        let cached = self.registry_for_schema(schema);
        let reg: &xv_rosmsg::TypeRegistry = match (*cached).as_ref() {
            Some(reg) => reg,
            None => return Err(JsError::new("消息定义无法解析")),
        };
        let decoder = xv_rosmsg::Decoder::new(reg);
        let wire = if enc == "ros2msg" {
            xv_rosmsg::Wire::Cdr
        } else {
            xv_rosmsg::Wire::Ros1
        };
        let value = decoder
            .decode(&schema.name, &data, wire)
            .map_err(|e| JsError::new(&format!("ROS 解码失败：{e}")))?;
        Ok(format!(
            r#"{{"type":{},"t":{},"size":{},"value":{}}}"#,
            json_str(&schema.name),
            t,
            data.len(),
            value
        ))
    }

    /// A bounded schema definition for decoding the exact bytes of a query row.
    /// The encoding and name precede the schema data, each terminated by NUL.
    pub fn target_schema(&self, channel_id: u16) -> Option<Vec<u8>> {
        let channel = self
            .index
            .channels
            .iter()
            .find(|c| c.channel_id == channel_id)?;
        let schema = self
            .index
            .schemas
            .iter()
            .find(|s| s.schema_id == channel.schema_id)?;
        if schema.data.is_empty()
            || schema.data.len() > 4 * 1024 * 1024
            || schema.encoding.len() > 32
            || schema.name.len() > 1024
            || schema.encoding.contains('\0')
            || schema.name.contains('\0')
        {
            return None;
        }
        Some(
            [
                schema.encoding.as_bytes(),
                b"\0",
                schema.name.as_bytes(),
                b"\0",
                schema.data.as_slice(),
            ]
            .concat(),
        )
    }

    /// 查询面板：在 [t0,t1] 内按 xv-query 表达式过滤某通道消息。
    /// 返回 JSON：{total, matched, messages:[{t,size,base64}]}（≤ limit 条，按时间升序）。
    pub fn query_messages(
        &self,
        channel_id: u16,
        t0: f64,
        t1: f64,
        filter: &str,
        limit: u32,
    ) -> Result<String, JsError> {
        self.query_messages_inner(channel_id, t0, t1, filter, limit)
            .map_err(|e| JsError::new(&e))
    }

    /// 按块取数下：窗口外的块不必读（读一块就要取一块）；撞上没装载的块时，窗口内后面的块
    /// 一并登记，调用方一次取回一整批，不必一块一个来回。
    fn query_messages_inner(
        &self,
        channel_id: u16,
        t0: f64,
        t1: f64,
        filter: &str,
        limit: u32,
    ) -> Result<String, String> {
        let channel = self
            .index
            .channels
            .iter()
            .find(|c| c.channel_id == channel_id)
            .ok_or_else(|| "通道不存在".to_string())?;
        if channel.track_id == xv_format::UNASSIGNED_TRACK {
            return Err("通道未入轨".to_string());
        }
        let track_idx = self
            .index
            .tracks
            .iter()
            .position(|t| t.track_id == channel.track_id)
            .ok_or_else(|| "轨道不存在".to_string())?;
        let track = &self.index.tracks[track_idx];
        if track.kind == xv_format::TrackKind::Video || track.kind == xv_format::TrackKind::Image {
            return Err("视频/图像轨不支持查询".to_string());
        }
        let blocks = self.index.track_blocks(track);
        let (t0, t1) = (t0 as u64, t1 as u64);
        let limit = limit.max(1);
        // 过滤表达式只解析一次（空 = 不过滤）
        let filter_expr = if filter.trim().is_empty() {
            None
        } else {
            Some(xv_query::parse(filter).map_err(|e| format!("表达式错误：{e}"))?)
        };
        // 断点续算：同一查询上次因缺块中止，这次从停下的块继续，已累计的结果保留。
        // 窗口比内存预算还大时只有这样才能推进——已处理的块被回收掉，再从头来只会原地打转。
        let key = (channel_id, t0, t1, filter.to_string(), limit);
        let mut total = 0u64;
        let mut matched: Vec<(u64, usize, Vec<u8>)> = Vec::new();
        let mut start = 0usize;
        if let Some(c) = self.query_cursor.borrow_mut().take() {
            if c.key == key {
                start = c.next;
                total = c.total;
                matched = c.matched;
            }
        }
        'outer: for (bi, block) in blocks.iter().enumerate().skip(start) {
            // 块的时间范围覆盖块内全部消息：整块都在窗口外就不必读
            if block.end_time_ns < t0 || block.start_time_ns > t1 {
                continue;
            }
            let (path, off, len) = self.block_range(track_idx, bi)?;
            let Some(bytes) = self.read_pack_range(path, off, len) else {
                // 数据未装载：本块已由 read_pack_range 登记，再向前登记一批缺块（一次取回）；
                // 记下断点后报错——调用方取回后重跑同一查询，从本块继续
                let (n, end) = self.note_series_batch(blocks, bi + 1..blocks.len(), t0, t1);
                let pending_end = if n > 0 { end } else { bi + 1 };
                self.query_cursor.replace(Some(QueryCursor {
                    key,
                    next: bi,
                    pending_end,
                    track_idx,
                    total,
                    matched,
                }));
                return Err(format!("pack 数据未装载：{path}"));
            };
            for (t, data) in Self::decode_block_messages(&bytes, channel_id)? {
                if t < t0 || t > t1 {
                    continue;
                }
                total += 1;
                if let Some(expr) = &filter_expr {
                    let v: Option<serde_json::Value> = serde_json::from_slice(&data).ok();
                    if !xv_query::eval(expr, v.as_ref(), data.len()).truthy() {
                        continue;
                    }
                }
                matched.push((t, data.len(), data));
                if matched.len() >= limit as usize {
                    break 'outer;
                }
            }
        }
        let msgs: Vec<String> = matched
            .iter()
            .map(|(t, size, data)| {
                format!(
                    r#"{{"t":{},"size":{},"base64":{}}}"#,
                    t,
                    size,
                    json_str(&Self::b64_encode(data))
                )
            })
            .collect();
        Ok(format!(
            r#"{{"total":{},"matched":{},"messages":[{}]}}"#,
            total,
            matched.len(),
            msgs.join(",")
        ))
    }

    /// 按需加载：给定通道 id 列表，返回这些通道所在轨道需要的 pack 文件路径（JSON 数组）。
    /// 前端据当前布局绑定的面板通道调用，只下载用得到的 pack。
    pub fn pack_paths_for_channels(&self, channel_ids: &[u16]) -> String {
        let mut out: Vec<String> = Vec::new();
        let mut seen = std::collections::BTreeSet::new();
        for cid in channel_ids {
            let Some(ch) = self.index.channels.iter().find(|c| c.channel_id == *cid) else {
                continue;
            };
            if ch.track_id == xv_format::UNASSIGNED_TRACK {
                continue;
            }
            let Some(track) = self.index.tracks.iter().find(|t| t.track_id == ch.track_id) else {
                continue;
            };
            for block in self.index.track_blocks(track) {
                if let Some(path) = self.index.file_paths.get(block.pack_path_id as usize) {
                    if seen.insert(path.clone()) {
                        out.push(path.clone());
                    }
                }
            }
        }
        format!(
            "[{}]",
            out.iter()
                .map(|p| json_str(p))
                .collect::<Vec<_>>()
                .join(",")
        )
    }

    /// 日志面板：回扫当前块（含前 1 块）收集通道消息文本。
    /// 返回 JSON：{messages:[{t,text,size,level}], scanned:N}；level（debug/info/warn/error/fatal）
    /// 只在认出消息形状时给（见 logs.rs），前端没有它就按正文猜。
    pub fn log_messages(&self, channel_id: u16, time_ns: f64, max: u32) -> Result<String, JsError> {
        let channel = self
            .index
            .channels
            .iter()
            .find(|c| c.channel_id == channel_id)
            .ok_or_else(|| JsError::new("通道不存在"))?;
        if channel.track_id == xv_format::UNASSIGNED_TRACK {
            return Err(JsError::new("通道未入轨"));
        }
        let track_idx = self
            .index
            .tracks
            .iter()
            .position(|t| t.track_id == channel.track_id)
            .ok_or_else(|| JsError::new("轨道不存在"))?;
        let track = &self.index.tracks[track_idx];
        if track.kind == xv_format::TrackKind::Video || track.kind == xv_format::TrackKind::Image {
            return Err(JsError::new("视频/图像轨无日志消息"));
        }
        let blocks = self.index.track_blocks(track);
        if blocks.is_empty() {
            return Err(JsError::new("轨道无块"));
        }
        let idx = self
            .index
            .find_block_index(track, time_ns as u64)
            .map_err(|e| JsError::new(&e.to_string()))?;
        let first = idx.saturating_sub(1);
        let mut out: Vec<String> = Vec::new();
        let mut scanned = 0usize;
        'outer: for bi in (first..=idx).rev() {
            scanned += 1;
            for (t, data) in self.read_channel_messages(track_idx, bi, channel_id)? {
                let line = self.log_line_of(channel, &data);
                let level = match line.level {
                    Some(level) => format!(r#","level":{}"#, json_str(level)),
                    None => String::new(),
                };
                out.push(format!(
                    r#"{{"t":{},"size":{},"text":{}{}}}"#,
                    t,
                    data.len(),
                    json_str(&line.text),
                    level
                ));
                if out.len() >= max.max(1) as usize {
                    break 'outer;
                }
            }
        }
        Ok(format!(
            r#"{{"scanned":{},"messages":[{}]}}"#,
            scanned,
            out.join(",")
        ))
    }

    /// 日志面板的一行：按消息的形状取级别与正文（JSON 字段、ROS 的 Log、foxglove.Log，见 logs.rs）；
    /// 认不出的消息原样给——正文是可见字符，级别留空。
    fn log_line_of(&self, channel: &xv_format::ChannelRecord, data: &[u8]) -> logs::LogLine {
        let fallback = |level| logs::LogLine {
            level,
            text: logs::visible_text(data),
        };
        if channel.message_encoding.eq_ignore_ascii_case("json") {
            return logs::json_line(data).unwrap_or_else(|| fallback(None));
        }
        let schema = self
            .index
            .schemas
            .iter()
            .find(|s| s.schema_id == channel.schema_id);
        let Some(schema) = schema else {
            return fallback(None);
        };
        let enc = schema.encoding.to_ascii_lowercase();
        if (enc == "ros2msg" || enc == "ros1msg")
            && logs::ROS_LOG_TYPES.contains(&schema.name.as_str())
        {
            if let Some(reg) = (*self.registry_for_schema(schema)).as_ref() {
                let wire = if enc == "ros2msg" {
                    xv_rosmsg::Wire::Cdr
                } else {
                    xv_rosmsg::Wire::Ros1
                };
                let decoded = xv_rosmsg::Decoder::new(reg)
                    .decode(&schema.name, data, wire)
                    .ok();
                if let Some(line) = decoded.as_ref().and_then(logs::ros_log_line) {
                    return line;
                }
            }
        } else if channel.message_encoding.eq_ignore_ascii_case("protobuf")
            && schema.name == logs::FOXGLOVE_LOG
        {
            if let Some(line) = logs::foxglove_log_line(data) {
                return line;
            }
        }
        fallback(None)
    }

    /// 图像通道在时刻 t 的最新消息 → JSON {frameId, format, size, base64, width, height, pixelEncoding}，
    /// 前端把 base64 解成 Blob 直接喂 <img>。大图走 [`XvpPackage::image_message_bytes`]：那条不过 base64。
    pub fn image_message(&self, channel_id: u16, time_ns: f64) -> Result<String, JsError> {
        let (header, bytes) = self.image_parts(channel_id, time_ns)?;
        Ok(format!(
            "{},\"base64\":{}}}",
            header,
            json_str(&Self::b64_encode(&bytes))
        ))
    }

    /// 图像通道在时刻 t 的最新消息，字节直通：
    /// `[u32 小端：JSON 头的长度][JSON 头][图像字节]`。JSON 头同 image_message，只是没有 base64。
    /// wasm-bindgen 把 `Vec<u8>` 交成 Uint8Array（一次拷贝），前端把图像那一段做成 Blob——
    /// 原先一帧原始图像要 base64（体积 ×1.33）再裹进 JSON，1080p 一帧 8 MB 的字符串。
    pub fn image_message_bytes(&self, channel_id: u16, time_ns: f64) -> Result<Vec<u8>, JsError> {
        Self::pack_image(self.image_parts(channel_id, time_ns)?)
    }

    pub fn decode_live_pointcloud2(&self, data: &[u8]) -> Result<Vec<u8>, JsError> {
        xv_wasm_pointcloud2(data, true).map_err(|e| JsError::new(&e))
    }

    pub fn decode_live_image(
        &self,
        channel_id: u16,
        topic: &str,
        t: f64,
        encoding: &str,
        schema: &str,
        data: &[u8],
    ) -> Result<Vec<u8>, JsError> {
        Self::pack_image(Self::decode_image(
            channel_id, topic, t, encoding, schema, data,
        )?)
    }

    fn pack_image((header, bytes): (String, Vec<u8>)) -> Result<Vec<u8>, JsError> {
        let header = format!("{header}}}");
        let mut out = Vec::with_capacity(4 + header.len() + bytes.len());
        out.extend_from_slice(&(header.len() as u32).to_le_bytes());
        out.extend_from_slice(header.as_bytes());
        out.extend_from_slice(&bytes);
        Ok(out)
    }

    /// 取图的公共部分：返回 (没有收尾大括号的 JSON 头, 图像字节)。
    ///
    /// - foxglove.CompressedImage（protobuf）：压缩图字节原样给出，format 是 "jpeg"/"png"；
    /// - sensor_msgs/CompressedImage（ROS1 / ROS2）：同上；
    /// - sensor_msgs/Image（ROS1 / ROS2）：原始像素在 wasm 里写成 BMP（format 为 "bmp"，不压缩，
    ///   浏览器原生支持），pixelEncoding 是原来的像素编码（如 "bgr8"、"16UC1"）。
    fn image_parts(&self, channel_id: u16, time_ns: f64) -> Result<(String, Vec<u8>), JsError> {
        let (channel, t, data) = {
            let (channel, _seq, t, data) = self.find_latest_message(channel_id, time_ns)?;
            (channel, t, data)
        };
        Self::decode_image(
            channel_id,
            &channel.topic,
            t as f64,
            &channel.message_encoding,
            &self.schema_name_of(channel).unwrap_or_default(),
            &data,
        )
    }

    fn decode_image(
        channel_id: u16,
        topic: &str,
        t: f64,
        encoding: &str,
        schema: &str,
        data: &[u8],
    ) -> Result<(String, Vec<u8>), JsError> {
        let wire = match encoding.to_ascii_lowercase().as_str() {
            "cdr" => Some(image_ros::Wire::Cdr),
            "ros1" => Some(image_ros::Wire::Ros1),
            "protobuf" => None,
            other => return Err(JsError::new(&format!("图像编码不支持：{other}"))),
        };
        let (frame_id, format, bytes, geometry) = match wire {
            // ROS：像素直接在消息缓冲上切片，不经过 JSON 值
            Some(wire) => Self::ros_image(schema, data, wire)?,
            None if schema.ends_with(".RawImage") => {
                let mut storage = Vec::new();
                let img =
                    images::parse_raw_image(data, &mut storage).map_err(|e| JsError::new(&e))?;
                Self::render_image(img)?
            }
            None => {
                let img = images::parse_compressed_image(data).map_err(|e| JsError::new(&e))?;
                (img.frame_id, img.format, img.data, String::new())
            }
        };
        let header = format!(
            r#"{{"channel":{},"topic":{},"t":{},"frameId":{},"format":{},"size":{}{}"#,
            channel_id,
            json_str(topic),
            t,
            json_str(&frame_id),
            json_str(&format),
            bytes.len(),
            geometry
        );
        Ok((header, bytes))
    }

    /// ROS 的 sensor_msgs/Image（转成 BMP）或 CompressedImage（原样）。
    /// 返回 (frame_id, 交给浏览器的格式, 字节, JSON 附加字段)。
    fn ros_image(
        schema: &str,
        data: &[u8],
        wire: image_ros::Wire,
    ) -> Result<(String, String, Vec<u8>, String), JsError> {
        let schema = schema.to_ascii_lowercase();
        let short = schema.rsplit('/').next().unwrap_or("");
        let is_compressed = match short {
            "compressedimage" => true,
            "image" => false,
            _ => {
                let shown = if schema.is_empty() {
                    "（无 schema）".to_string()
                } else {
                    schema
                };
                return Err(JsError::new(&format!(
                    "不是图像消息 sensor_msgs/Image 或 CompressedImage：{shown}"
                )));
            }
        };
        Self::render_image(
            image_ros::parse_ros_image(data, wire, is_compressed).map_err(|e| JsError::new(&e))?,
        )
    }

    fn render_image(
        image: image_ros::RosImage<'_>,
    ) -> Result<(String, String, Vec<u8>, String), JsError> {
        use image_ros::RosImage;
        match image {
            RosImage::Compressed {
                frame_id,
                format,
                data,
            } => Ok((
                frame_id,
                format
                    .split_once(';')
                    .map_or(format.as_str(), |(_, tail)| tail)
                    .split_whitespace()
                    .next()
                    .unwrap_or_default()
                    .to_ascii_lowercase(),
                data.to_vec(),
                r#","width":null,"height":null,"pixelEncoding":null"#.to_string(),
            )),
            RosImage::Raw {
                frame_id,
                width,
                height,
                encoding,
                is_bigendian,
                step,
                data,
            } => {
                let pixels =
                    image_ros::pixels_of(width, height, &encoding, is_bigendian, step, data)
                        .map_err(|e| JsError::new(&e))?;
                let bmp = image_ros::encode_bmp(width, height, &pixels);
                Ok((
                    frame_id,
                    "bmp".to_string(),
                    bmp,
                    format!(
                        r#","width":{},"height":{},"pixelEncoding":{}"#,
                        width,
                        height,
                        json_str(&encoding)
                    ),
                ))
            }
        }
    }

    /// 通道的消息类型名（如 sensor_msgs/msg/Image）：优先用 manifest 注入的，其次查索引里的 schema。
    fn schema_name_of(&self, channel: &xv_format::ChannelRecord) -> Option<String> {
        if let Some(name) = self.schema_names.get(&channel.channel_id) {
            return Some(name.clone());
        }
        self.index
            .schemas
            .iter()
            .find(|s| s.schema_id == channel.schema_id)
            .map(|s| s.name.clone())
    }

    /// Supply an authentic, timestamped transform from before the current MCAP window.
    pub fn add_tf_history(&mut self, channel_id: u16, log_time_ns: u64, data: &[u8]) {
        let Some(channel) = self
            .index
            .channels
            .iter()
            .find(|c| c.channel_id == channel_id)
        else {
            return;
        };
        let Some(v) = self.message_json(channel, data) else {
            return;
        };
        let mut edges = Vec::new();
        tf::parse_frame_transforms(&v, log_time_ns, &mut edges);
        self.tf_history
            .extend(edges.into_iter().map(|edge| (channel_id, edge)));
    }

    /// TF 快照（单个通道）。见 tf_snapshot_multi。
    pub fn tf_snapshot(
        &self,
        channel_id: u16,
        time_ns: f64,
        fixed_frame: &str,
        max_blocks: u32,
    ) -> Result<String, JsError> {
        self.tf_snapshot_multi(&[channel_id], time_ns, fixed_frame, max_blocks)
    }

    /// TF 快照：把多个 TF 通道（如 ROS 的 /tf 与 /tf_static）的变换合并成一张树，
    /// 求值全部帧相对 fixed_frame（空串 = 自动根）的列主序 mat4。
    ///
    /// 每个通道各取「播放头之前最近的有消息的块」（见 latest_tf_block），再往前回扫至多
    /// max_blocks-1 个块；按整块算，块内的消息不再按播放头筛。所以 /tf_static 这类只在录制
    /// 开头发了一条的通道，在任何播放头位置都能取到；播放头之后才出现的变换取不到。
    /// 同一个 child 在多个通道里都出现时，保留 logTime 最新的一条。
    /// JSON 通道直接解析；ROS1 / ROS2 的 tf2_msgs/TFMessage 按定义解码。
    ///
    /// 返回 JSON：{fixed, scanBlocks, messages, warnings, frames:{name:{parent,ageNs,mat4}}}
    pub fn tf_snapshot_multi(
        &self,
        channel_ids: &[u16],
        time_ns: f64,
        fixed_frame: &str,
        max_blocks: u32,
    ) -> Result<String, JsError> {
        let max_blocks = max_blocks.clamp(1, 16) as usize;
        let mut tree = tf::TfTree::new();
        let mut msg_count = 0usize;
        let mut scanned = 0usize;
        let mut seen: Vec<u16> = Vec::new();
        for &channel_id in channel_ids {
            if seen.contains(&channel_id) {
                continue;
            }
            seen.push(channel_id);
            let channel = self
                .index
                .channels
                .iter()
                .find(|c| c.channel_id == channel_id)
                .ok_or_else(|| JsError::new("通道不存在"))?;
            for (id, edge) in &self.tf_history {
                if *id == channel_id && edge.log_time_ns as f64 <= time_ns {
                    tree.insert_ref(
                        &edge.parent,
                        &edge.child,
                        edge.translation,
                        edge.rotation,
                        edge.log_time_ns,
                    );
                    msg_count += 1;
                }
            }
            // The summary lists channels even when they have no samples in
            // this window. One idle TF stream must not mask the other ones.
            if channel.track_id == xv_format::UNASSIGNED_TRACK {
                continue;
            }
            let track_idx = self
                .index
                .tracks
                .iter()
                .position(|t| t.track_id == channel.track_id)
                .ok_or_else(|| JsError::new("轨道不存在"))?;
            let track = &self.index.tracks[track_idx];
            if track.kind == xv_format::TrackKind::Video
                || track.kind == xv_format::TrackKind::Image
            {
                return Err(JsError::new("视频/图像轨无 TF 消息"));
            }
            if self.index.track_blocks(track).is_empty() {
                continue;
            }
            let idx = self
                .index
                .find_block_index(track, time_ns as u64)
                .map_err(|e| JsError::new(&e.to_string()))?;
            let Some(end) = self
                .latest_tf_block(channel.channel_id, track_idx, idx)
                .map_err(|e| JsError::new(&e))?
            else {
                continue;
            };
            let first = end.saturating_sub(max_blocks - 1);
            // 从新到旧逐块合并缓存的边；同 child 只留最新一条（insert_ref 不会为被盖掉的边克隆帧名）
            for bi in (first..=end).rev() {
                scanned += 1;
                let block = self.tf_edges_of_block(channel, track_idx, bi)?;
                msg_count += block.edges.len();
                for e in &block.edges {
                    // Compare in the same f64 domain as the JS playhead (epoch ns exceed 2^53).
                    if e.log_time_ns as f64 > time_ns
                        && channel.topic.rsplit('/').next() != Some("tf_static")
                    {
                        continue;
                    }
                    tree.insert_ref(
                        &block.names[e.parent as usize],
                        &block.names[e.child as usize],
                        e.translation,
                        e.rotation,
                        e.log_time_ns,
                    );
                }
            }
        }
        if tree.is_empty() {
            return Err(JsError::new("回扫窗口内无 TF 消息"));
        }
        let (fixed, frames, warnings) = tree.evaluate(fixed_frame).map_err(|e| JsError::new(&e))?;
        let frames_json: serde_json::Map<String, serde_json::Value> = frames
            .into_iter()
            .map(|(name, m)| {
                let parent = tree.parent_of(&name).unwrap_or("").to_string();
                let age = tree
                    .stamp_of(&name)
                    .map(|t| (time_ns as u64).saturating_sub(t))
                    .unwrap_or(0);
                (
                    name,
                    serde_json::json!({
                        "parent": parent,
                        "ageNs": age,
                        "mat4": m,
                    }),
                )
            })
            .collect();
        Ok(serde_json::json!({
            "fixed": fixed,
            "scanBlocks": scanned,
            "messages": msg_count,
            "warnings": warnings,
            "frames": frames_json,
        })
        .to_string())
    }

    /// 播放头所在的块（数组下标 idx）及其之前，最近的一个含有该通道消息的块；没有则为 None。
    ///
    /// /tf_static 这类只在录制开头发了一条的通道，由此在任何播放头位置都能取到。
    /// 找过的位置会记住（TfAnchor）：播放中每次只多探新进入的块，拖回播放头时才往回找。
    /// 探块出错（比如 pack 没加载）原样返回、不记位置——下一次调用会重新找。
    fn latest_tf_block(
        &self,
        channel_id: u16,
        track_idx: usize,
        idx: usize,
    ) -> Result<Option<usize>, String> {
        let block_count = self.index.track_blocks(&self.index.tracks[track_idx]).len();
        let idx = idx.min(block_count.saturating_sub(1));
        let Some(a) = self.tf_anchors.borrow().get(&channel_id).copied() else {
            let found = self.scan_tf_back(channel_id, track_idx, idx)?;
            self.save_tf_anchor(channel_id, found, idx);
            return Ok(found);
        };
        if idx > a.scanned_to {
            // 向后：从播放头所在块往回探到上次找过的位置之后，找到即停；都没有就沿用已知的最近块
            let mut found = None;
            let mut b = idx;
            while b > a.scanned_to {
                if self.block_has_message(channel_id, track_idx, b)? {
                    found = Some(b);
                    break;
                }
                b -= 1;
            }
            let latest = found.or(a.has_latest.then_some(a.latest));
            self.save_tf_anchor(channel_id, latest, idx);
            return Ok(latest);
        }
        if !a.has_latest {
            return Ok(None); // [0, scanned_to] 都找过，没有这个通道的消息
        }
        if idx >= a.latest {
            return Ok(Some(a.latest)); // (latest, scanned_to] 之间没有消息，idx 就落在这个范围里
        }
        // 拖回了播放头，且早于已知的最近块：从 idx 往回找
        self.scan_tf_back(channel_id, track_idx, idx)
    }

    fn save_tf_anchor(&self, channel_id: u16, latest: Option<usize>, scanned_to: usize) {
        self.tf_anchors.borrow_mut().insert(
            channel_id,
            TfAnchor {
                latest: latest.unwrap_or(0),
                scanned_to,
                has_latest: latest.is_some(),
            },
        );
    }

    /// 从 idx 逐块往回找最近的有消息的块。
    fn scan_tf_back(
        &self,
        channel_id: u16,
        track_idx: usize,
        idx: usize,
    ) -> Result<Option<usize>, String> {
        let mut b = idx;
        loop {
            if self.block_has_message(channel_id, track_idx, b)? {
                return Ok(Some(b));
            }
            if b == 0 {
                return Ok(None);
            }
            b -= 1;
        }
    }

    /// 这个块里有没有该通道的消息。已进块缓存的直接查；否则只读一遍二级索引、不建条目表
    /// 也不入缓存——往回找时可能要看成百上千个块，不能把它们的索引都留下来。
    /// 没有二级索引的老块退回到解压判断。
    fn block_has_message(
        &self,
        channel_id: u16,
        track_idx: usize,
        block_index: usize,
    ) -> Result<bool, String> {
        let block = self
            .index
            .track_blocks(&self.index.tracks[track_idx])
            .get(block_index)
            .ok_or_else(|| "块下标越界".to_string())?;
        let path = self
            .index
            .file_paths
            .get(block.pack_path_id as usize)
            .ok_or_else(|| "pack 路径越界".to_string())?
            .to_string();
        {
            let cache = self.block_cache.borrow();
            if let Some(cb) = cache.get(&Self::block_key(&path, block)) {
                return Ok(cb
                    .by_channel
                    .get(&channel_id)
                    .is_some_and(|l| !l.is_empty()));
            }
        }
        let Some(bytes) = self.pack_view(
            &path,
            block.pack_offset as usize as u64,
            ((block.pack_offset + block.block_length) as usize) - (block.pack_offset as usize),
        ) else {
            // 本块的缺页已由 pack_view 登记；再把同轨前面一段一并登记（见 note_probe_faults）
            self.note_probe_faults(track_idx, block_index);
            return Err(format!("pack 数据未装载：{path}"));
        };
        let header = xv_format::BlockHeader::decode(&bytes).map_err(|e| e.to_string())?;
        if header.secondary_index_length == 0 {
            return Ok(!Self::decode_block_messages(&bytes, channel_id)?.is_empty());
        }
        Ok(secondary_has_channel(
            &bytes[header.secondary_index_offset as usize..]
                [..header.secondary_index_length as usize],
            channel_id,
        ))
    }

    /// 解压块内指定通道的全部消息，返回 (log_time, data)。
    fn read_channel_messages(
        &self,
        track_idx: usize,
        block_index: usize,
        channel_id: u16,
    ) -> Result<Vec<(u64, Vec<u8>)>, JsError> {
        let (path, off, len) = self
            .block_range(track_idx, block_index)
            .map_err(|e| JsError::new(&e))?;
        let bytes = self
            .read_pack_range(path, off, len)
            .ok_or_else(|| JsError::new(&format!("pack 数据未装载：{path}")))?;
        Self::decode_block_messages(&bytes, channel_id).map_err(|e| JsError::new(&e))
    }

    /// 轨内第 block_index 块在哪个 pack 的哪一段：(pack 路径, 偏移, 长度)。下标 / 路径越界报错。
    fn block_range(
        &self,
        track_idx: usize,
        block_index: usize,
    ) -> Result<(&str, u64, usize), String> {
        let track = &self.index.tracks[track_idx];
        let block = self
            .index
            .track_blocks(track)
            .get(block_index)
            .ok_or_else(|| "块下标越界".to_string())?;
        let path = self
            .index
            .file_paths
            .get(block.pack_path_id as usize)
            .ok_or_else(|| "pack 路径越界".to_string())?;
        Ok((path, block.pack_offset, block.block_length as usize))
    }

    /// 解出一个块里属于 channel_id 的消息：(log_time, data)。
    fn decode_block_messages(bytes: &[u8], channel_id: u16) -> Result<Vec<(u64, Vec<u8>)>, String> {
        let header = xv_format::BlockHeader::decode(bytes).map_err(|e| e.to_string())?;
        let cells = xv_format::decode_cell_table(
            &bytes[header.cell_table_offset as usize..][..header.cell_table_length as usize],
            header.start_time_ns,
        )
        .map_err(|e| e.to_string())?;
        let payload_start = (header.cell_table_offset + header.cell_table_length) as usize;
        let mut out = Vec::new();
        for cell in &cells {
            if cell.channel_id != channel_id {
                continue;
            }
            let cb = &bytes[payload_start + cell.payload_offset as usize
                ..payload_start + cell.payload_offset as usize + cell.stored_size as usize];
            let data: Vec<u8> = match header.compression {
                xv_format::Compression::None => cb.to_vec(),
                xv_format::Compression::Zstd | xv_format::Compression::ZstdDict => {
                    xv_playback1::zstd_decompress(cb).map_err(|e| e.to_string())?
                }
                _ => return Err("压缩方式不支持".to_string()),
            };
            for m in xv_format::decode_messages(&data).map_err(|e| e.to_string())? {
                if m.channel_id == channel_id {
                    out.push((m.log_time_ns, m.data));
                }
            }
        }
        Ok(out)
    }

    /// 取某份定义对应的 ROS 类型注册表（缓存）；None 表示这份定义解不了。
    fn registry_for_schema(
        &self,
        schema: &xv_format::SchemaRecord,
    ) -> Rc<Option<xv_rosmsg::TypeRegistry>> {
        if let Some(hit) = self.ros_registry.borrow().get(&schema.schema_id) {
            return hit.clone();
        }
        let def = xv_rosmsg::Definition {
            type_name: &schema.name,
            encoding: &schema.encoding,
            text: &schema.data,
        };
        let built = Rc::new(def.registry());
        self.ros_registry
            .borrow_mut()
            .insert(schema.schema_id, built.clone());
        built
    }

    /// 共轨的各通道采样相位不同。只有在已确认之前没有消息时，原始取数 API
    /// 才能沿用首条钳制。时间查询则严格返回 <= 播放头的消息，缺页由 pack_view
    /// 登记并中止本次查询，不能把未装载的前块误判为空块。
    fn sample_at(
        &self,
        channel_id: u16,
        time_ns: f64,
        clamp_first: bool,
    ) -> Result<Option<SampleBlock<'_>>, String> {
        let (channel, track_idx, mut idx) = self.channel_position(channel_id, time_ns)?;
        let blocks = self.index.track_blocks(&self.index.tracks[track_idx]);
        let target = time_ns as u64;
        let mut first = None;
        loop {
            let block = &blocks[idx];
            let (path, off, len) = self.block_range(track_idx, idx)?;
            let key = Self::block_key(path, block);
            let hit = if self.ensure_block_cache(path, block)? {
                let cache = self.block_cache.borrow();
                cache
                    .get(&key)
                    .and_then(|cb| cb.by_channel.get(&channel_id))
                    .filter(|list| !list.is_empty())
                    .map(|list| {
                        let e = sec_lookup(list, target);
                        SampleBlock {
                            channel,
                            key,
                            stamp: e.log_time_ns,
                            entry: Some(e.clone()),
                        }
                    })
            } else {
                let bytes = self
                    .pack_view(path, off, len)
                    .ok_or_else(|| format!("pack 数据未装载：{path}"))?;
                let messages = Self::decode_block_messages(&bytes, channel_id)?;
                messages
                    .iter()
                    .map(|(t, _)| *t)
                    .filter(|t| *t <= target)
                    .max()
                    .or_else(|| messages.first().map(|(t, _)| *t))
                    .map(|stamp| SampleBlock {
                        channel,
                        key,
                        stamp,
                        entry: None,
                    })
            };
            if let Some(hit) = hit {
                if hit.stamp <= target {
                    return Ok(Some(hit));
                }
                if clamp_first {
                    first = Some(hit);
                }
            }
            if idx == 0 {
                break;
            }
            // 复用 TF 的稀疏通道探查与锚点，避免缓存所有空块的索引。
            let Some(prev) = self.latest_tf_block(channel_id, track_idx, idx - 1)? else {
                break;
            };
            idx = prev;
        }
        Ok(first)
    }

    fn locate_channel_block_inner(
        &self,
        channel_id: u16,
        time_ns: f64,
    ) -> Result<(&xv_format::ChannelRecord, &xv_format::BlockRecord, String), String> {
        let (channel, track_idx, idx) = self.channel_position(channel_id, time_ns)?;
        let block = &self.index.track_blocks(&self.index.tracks[track_idx])[idx];
        let (path, _, _) = self.block_range(track_idx, idx)?;
        Ok((channel, block, path.to_string()))
    }

    fn channel_position(
        &self,
        channel_id: u16,
        time_ns: f64,
    ) -> Result<(&xv_format::ChannelRecord, usize, usize), String> {
        let time_ns = time_ns as u64;
        let channel_id_u = channel_id;
        let channel = self
            .index
            .channels
            .iter()
            .find(|c| c.channel_id == channel_id_u)
            .ok_or_else(|| "通道不存在".to_string())?;
        if channel.track_id == xv_format::UNASSIGNED_TRACK {
            return Err("通道未入轨".to_string());
        }
        let track_idx = self
            .index
            .tracks
            .iter()
            .position(|t| t.track_id == channel.track_id)
            .ok_or_else(|| "轨道不存在".to_string())?;
        let track = &self.index.tracks[track_idx];
        if track.kind == xv_format::TrackKind::Video || track.kind == xv_format::TrackKind::Image {
            return Err("视频轨消息经 video_frame 读取".to_string());
        }
        let blocks = self.index.track_blocks(track);
        if blocks.is_empty() {
            return Err("轨道无块".to_string());
        }
        let idx = self
            .index
            .find_block_index(track, time_ns)
            .map_err(|e| e.to_string())?;
        Ok((channel, track_idx, idx))
    }

    #[inline]
    fn block_key(path: &str, block: &xv_format::BlockRecord) -> BlockKey {
        (
            path.to_string(),
            block.pack_offset,
            block.block_length,
            block.crc32,
        )
    }

    /// 通道的 ROS 解码上下文：schema 与它的类型注册表。通道没有 schema 时为 None；
    /// 注册表为 None 表示定义不是 .msg 文本、或无法解析。
    fn ros_channel(
        &self,
        channel: &xv_format::ChannelRecord,
    ) -> Option<(
        &xv_format::SchemaRecord,
        Rc<Option<xv_rosmsg::TypeRegistry>>,
    )> {
        let schema = self
            .index
            .schemas
            .iter()
            .find(|s| s.schema_id == channel.schema_id)?;
        Some((schema, self.registry_for_schema(schema)))
    }

    /// 把通道的一条消息解成 JSON 值（TF 快照用）。
    /// JSON 通道直接解析；ROS1 / ROS2 消息按定义解码——tf.rs 认的就是 TFMessage 解码后的形状。
    /// 其它编码维持原有行为（按 JSON 试一次）。解不出时为 None。
    fn message_json(
        &self,
        channel: &xv_format::ChannelRecord,
        data: &[u8],
    ) -> Option<serde_json::Value> {
        if channel.message_encoding.eq_ignore_ascii_case("json") {
            return serde_json::from_slice(data).ok();
        }
        match self.ros_channel(channel) {
            Some((schema, reg)) => (*reg).as_ref().and_then(|reg| {
                xv_rosmsg::decode_message(&channel.message_encoding, reg, &schema.name, data)
            }),
            None => serde_json::from_slice(data).ok(),
        }
    }

    /// 取一个块里 TF 通道解析好的边（带缓存）。块内容不可变，所以每块只解析一次：
    /// 播放头每跨过一条 TF 消息就要重算快照，而 ROS 的 /tf 常见 100Hz，等于每秒重算几十次；
    /// 每次都把回扫窗口里的消息重新解码一遍，开销可观（本机实测 4 块 × 1000 条消息：13 ms，
    /// 命中缓存后 0.2 ms）。
    fn tf_edges_of_block(
        &self,
        channel: &xv_format::ChannelRecord,
        track_idx: usize,
        block_index: usize,
    ) -> Result<Rc<CachedTfBlock>, JsError> {
        let block = self
            .index
            .track_blocks(&self.index.tracks[track_idx])
            .get(block_index)
            .ok_or_else(|| JsError::new("块下标越界"))?;
        let path = self
            .index
            .file_paths
            .get(block.pack_path_id as usize)
            .ok_or_else(|| JsError::new("pack 路径越界"))?
            .to_string();
        let key = (Self::block_key(&path, block), channel.channel_id);
        if let Some(hit) = self.tf_blocks.borrow_mut().get(&key) {
            return Ok(hit);
        }
        let mut names: Vec<String> = Vec::new();
        let mut edges: Vec<TfEdgeRef> = Vec::new();
        let mut parsed: Vec<tf::TfEdge> = Vec::new();
        for (t, data) in self.read_channel_messages(track_idx, block_index, channel.channel_id)? {
            let Some(v) = self.message_json(channel, &data) else {
                continue;
            };
            parsed.clear();
            tf::parse_frame_transforms(&v, t, &mut parsed);
            for e in parsed.drain(..) {
                // 帧名去重后入表，边上存下标。帧名总数很少，线性查找足够
                let intern =
                    |names: &mut Vec<String>, s: &str| match names.iter().position(|n| n == s) {
                        Some(i) => i as u32,
                        None => {
                            names.push(s.to_string());
                            (names.len() - 1) as u32
                        }
                    };
                let parent = intern(&mut names, &e.parent);
                let child = intern(&mut names, &e.child);
                edges.push(TfEdgeRef {
                    parent,
                    child,
                    translation: e.translation,
                    rotation: e.rotation,
                    log_time_ns: e.log_time_ns,
                });
            }
        }
        Ok(self.tf_blocks.borrow_mut().insert(
            key,
            Rc::new(CachedTfBlock {
                names,
                edges,
                touch: Cell::new(0),
            }),
        ))
    }

    /// 确保块的二级索引已解析并缓存。返回是否可走快路径（无二级索引的老块返回 false）。
    fn ensure_block_cache(
        &self,
        path: &str,
        block: &xv_format::BlockRecord,
    ) -> Result<bool, String> {
        let key = Self::block_key(path, block);
        if self.block_cache.borrow().contains_key(&key) {
            return Ok(true);
        }
        // pack 只读借用作用域内完成全部解析，产出 owned 数据后再入缓存
        let built: Option<ParsedBlockIndex> = {
            let bytes = self
                .pack_view(
                    path,
                    block.pack_offset as usize as u64,
                    ((block.pack_offset + block.block_length) as usize)
                        - (block.pack_offset as usize),
                )
                .ok_or_else(|| format!("pack 数据未装载：{path}"))?;
            let header = xv_format::BlockHeader::decode(&bytes).map_err(|e| e.to_string())?;
            if header.secondary_index_length == 0 {
                None
            } else {
                let cells = xv_format::decode_cell_table(
                    &bytes[header.cell_table_offset as usize..]
                        [..header.cell_table_length as usize],
                    header.start_time_ns,
                )
                .map_err(|e| e.to_string())?;
                let sec = xv_format::decode_secondary(
                    &bytes[header.secondary_index_offset as usize..]
                        [..header.secondary_index_length as usize],
                    header.start_time_ns,
                )
                .map_err(|e| e.to_string())?;
                // 写入序即时间升序；稳定排序保持同刻消息的文件序
                let mut by_channel: std::collections::HashMap<u16, Vec<SecEntry>> =
                    std::collections::HashMap::new();
                for e in sec {
                    by_channel.entry(e.channel_id).or_default().push(SecEntry {
                        log_time_ns: e.log_time_ns,
                        cell_id: e.cell_id as u32,
                        offset_in_cell: e.offset_in_cell as usize,
                        message_length: e.message_length as usize,
                    });
                }
                for list in by_channel.values_mut() {
                    list.sort_by_key(|e| e.log_time_ns);
                }
                Some((
                    cells,
                    (header.cell_table_offset + header.cell_table_length) as usize,
                    header.compression,
                    by_channel,
                ))
            }
        };
        match built {
            None => Ok(false),
            Some((cells, payload_start, compression, by_channel)) => {
                self.block_cache.borrow_mut().insert(
                    key,
                    CachedBlock {
                        cells,
                        payload_start,
                        compression,
                        by_channel,
                        cells_decoded: std::collections::HashMap::new(),
                        cells_bytes: 0,
                        touch: 0,
                    },
                );
                Ok(true)
            }
        }
    }

    /// 取某 cell 的解压字节（带缓存；播放工作集内几乎恒命中）。
    fn cached_cell(&self, key: &BlockKey, cell_idx: usize) -> Result<Rc<Vec<u8>>, JsError> {
        if let Some(rc) = self
            .block_cache
            .borrow()
            .get(key)
            .and_then(|cb| cb.cells_decoded.get(&(cell_idx as u32)))
        {
            return Ok(rc.clone());
        }
        let (path, payload_start, compression, cell) = {
            let cache = self.block_cache.borrow();
            let cb = cache.get(key).ok_or_else(|| JsError::new("块缓存缺失"))?;
            let cell = cb
                .cells
                .get(cell_idx)
                .ok_or_else(|| JsError::new("cell 越界"))?
                .clone();
            (key.0.clone(), cb.payload_start, cb.compression, cell)
        };
        let data: Vec<u8> = {
            // cell 表内的偏移相对块起点；读区间要加块自身的 pack_offset（key.1）
            let start = key.1 + payload_start as u64 + cell.payload_offset;
            let cb = self
                .read_pack_range(&path, start, cell.stored_size as usize)
                .ok_or_else(|| JsError::new("cell 数据越界"))?;
            match compression {
                xv_format::types::Compression::None => cb,
                xv_format::types::Compression::Zstd | xv_format::types::Compression::ZstdDict => {
                    xv_playback1::zstd_decompress(&cb).map_err(|e| JsError::new(&e.to_string()))?
                }
                _ => return Err(JsError::new("压缩方式不支持")),
            }
        };
        self.cell_clock.set(self.cell_clock.get() + 1);
        let clock = self.cell_clock.get();
        let rc = Rc::new(data);
        {
            let mut cache = self.block_cache.borrow_mut();
            if let Some(cb) = cache.get_mut(key) {
                cb.cells_bytes += rc.len();
                cb.touch = clock;
                cb.cells_decoded.insert(cell_idx as u32, rc.clone());
            }
        }
        self.enforce_cell_budget();
        Ok(rc)
    }

    /// 已解压 cell 总量超预算时，清掉最久未访问块的 cell 缓存。
    fn enforce_cell_budget(&self) {
        self.enforce_cell_budget_at(CELL_CACHE_BUDGET);
    }

    fn enforce_cell_budget_at(&self, budget: usize) {
        let mut cache = self.block_cache.borrow_mut();
        let total: usize = cache.values().map(|b| b.cells_bytes).sum();
        if total <= budget {
            return;
        }
        let mut over = total - budget;
        let mut by_age: Vec<(u64, BlockKey)> = cache
            .iter()
            .filter(|(_, b)| b.cells_bytes > 0)
            .map(|(k, b)| (b.touch, k.clone()))
            .collect();
        by_age.sort_by_key(|(t, _)| *t);
        for (_, k) in by_age {
            if over == 0 {
                break;
            }
            if let Some(cb) = cache.get_mut(&k) {
                if cb.cells_bytes == 0 {
                    continue;
                }
                over = over.saturating_sub(cb.cells_bytes);
                cb.cells_decoded.clear();
                cb.cells_bytes = 0;
            }
        }
    }

    /// 找通道在 time <= t 的最新消息（限当前块；块内无则钳制返回块内首条）。
    /// 返回 (channel 引用, sequence, log_time, data)。
    ///
    /// 快路径走块二级索引（每消息一条：时间/cell/偏移），零全块解压：
    /// latest_log_time 纯索引回答；取数只解压命中的那一个 cell（带缓存）。
    fn find_latest_message(
        &self,
        channel_id: u16,
        time_ns: f64,
    ) -> Result<(&xv_format::ChannelRecord, u32, u64, Vec<u8>), JsError> {
        if self.mcap_prior.is_some() {
            let (stamp, bytes) = self
                .mcap_sample(channel_id, time_ns)
                .ok_or_else(|| JsError::new("该时刻之前无消息"))?;
            let msg = xv_format::decode_message(bytes, &mut 0)
                .map_err(|e| JsError::new(&e.to_string()))?;
            let channel = self
                .index
                .channels
                .iter()
                .find(|c| c.channel_id == channel_id)
                .filter(|_| msg.channel_id == channel_id && msg.log_time_ns == stamp)
                .ok_or_else(|| JsError::new("消息与索引不一致"))?;
            return Ok((channel, msg.sequence, stamp, msg.data));
        }
        let SampleBlock {
            channel,
            key,
            entry,
            ..
        } = self
            .sample_at(channel_id, time_ns, true)
            .map_err(|e| JsError::new(&e))?
            .ok_or_else(|| JsError::new("该时刻之前无消息"))?;
        let time_ns_u = time_ns as u64;
        if let Some(e) = entry {
            // 单条解析（并校验索引与数据一致；不符则回退全扫描）
            if let Ok(rc) = self.cached_cell(&key, e.cell_id as usize) {
                let mut pos = 0usize;
                if let Ok(m) = xv_format::decode_message(&rc[e.offset_in_cell..], &mut pos) {
                    if m.channel_id == channel_id
                        && m.log_time_ns == e.log_time_ns
                        && m.data.len() == e.message_length
                    {
                        return Ok((channel, m.sequence, m.log_time_ns, m.data));
                    }
                }
            }
        }
        // 回退：逐 cell 全解压扫描（老格式块 / 校验不符）
        let (path, b_off, b_len, _) = key;
        let bytes = self
            .read_pack_range(
                &path,
                b_off as usize as u64,
                ((b_off + b_len) as usize) - (b_off as usize),
            )
            .ok_or_else(|| JsError::new(&format!("pack 数据未装载：{path}")))?;
        let header =
            xv_format::BlockHeader::decode(&bytes).map_err(|e| JsError::new(&e.to_string()))?;
        let cells = xv_format::decode_cell_table(
            &bytes[header.cell_table_offset as usize..][..header.cell_table_length as usize],
            header.start_time_ns,
        )
        .map_err(|e| JsError::new(&e.to_string()))?;
        let payload_start = (header.cell_table_offset + header.cell_table_length) as usize;

        let mut best: Option<(u32, u64, Vec<u8>)> = None;
        for cell in &cells {
            if cell.channel_id != channel_id {
                continue;
            }
            let cb = &bytes[payload_start + cell.payload_offset as usize
                ..payload_start + cell.payload_offset as usize + cell.stored_size as usize];
            let data: Vec<u8> = match header.compression {
                xv_format::Compression::None => cb.to_vec(),
                xv_format::Compression::Zstd | xv_format::Compression::ZstdDict => {
                    xv_playback1::zstd_decompress(cb).map_err(|e| JsError::new(&e.to_string()))?
                }
                _ => return Err(JsError::new("压缩方式不支持")),
            };
            for m in xv_format::decode_messages(&data).map_err(|e| JsError::new(&e.to_string()))? {
                if m.channel_id == channel_id && m.log_time_ns <= time_ns_u {
                    match &best {
                        Some((_, t0, _)) if m.log_time_ns < *t0 => {}
                        _ => best = Some((m.sequence, m.log_time_ns, m.data.clone())),
                    }
                }
            }
        }
        match best {
            Some((seq, t, data)) => Ok((channel, seq, t, data)),
            // t 早于该通道首条消息：钳制返回首块内该通道第一条（与视频首帧钳制一致）
            None => {
                let cell = cells
                    .iter()
                    .find(|c| c.channel_id == channel_id)
                    .ok_or_else(|| JsError::new("该块内无此通道消息"))?;
                let cb = &bytes[payload_start + cell.payload_offset as usize
                    ..payload_start + cell.payload_offset as usize + cell.stored_size as usize];
                let data: Vec<u8> = match header.compression {
                    xv_format::Compression::None => cb.to_vec(),
                    xv_format::Compression::Zstd | xv_format::Compression::ZstdDict => {
                        xv_playback1::zstd_decompress(cb)
                            .map_err(|e| JsError::new(&e.to_string()))?
                    }
                    _ => return Err(JsError::new("压缩方式不支持")),
                };
                let first = xv_format::decode_messages(&data)
                    .map_err(|e| JsError::new(&e.to_string()))?
                    .into_iter()
                    .find(|m| m.channel_id == channel_id)
                    .ok_or_else(|| JsError::new("cell 内无此通道消息"))?;
                Ok((channel, first.sequence, first.log_time_ns, first.data))
            }
        }
    }
}

/// E5：解析 .xvp bundle（ZIP，store）尾部的中央目录。
/// 输入为文件尾部的字节（须包含完整中央目录并以文件尾结尾）；
/// 输出 JSON [{name, offset, len}]，offset/len 为文件内绝对偏移（数据起始/长度）。
/// 中央目录没完整落在输入里时报 `central directory not in tail`——调用方加大尾部窗口再取。
#[wasm_bindgen]
pub fn bundle_dir(tail_bytes: &[u8]) -> Result<String, JsError> {
    let entries =
        xv_bundle::parse_central_dir_tail(tail_bytes).map_err(|e| JsError::new(&e.to_string()))?;
    let body = entries
        .iter()
        .map(|e| {
            format!(
                r#"{{"name":{},"offset":{},"len":{}}}"#,
                json_str(&e.name),
                e.data_offset,
                e.size
            )
        })
        .collect::<Vec<_>>()
        .join(",");
    Ok(format!("[{}]", body))
}

fn json_str(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

// 测试说明：wasm-bindgen 方法仅 wasm32 目标可调用；
// 原生（x86_64）下走 xv-io::XvpPlayer 的测试（crates/xv-io/tests/player.rs），
// 浏览器侧 API 行为由 apps/web 的 e2e 覆盖。

/// 原生可跑：Plot 取序列（numeric_series）对 ROS1 / ROS2 消息按数值路径取值；
/// TF 快照（tf_snapshot）对二进制 tf2_msgs/TFMessage 解码。
#[cfg(test)]
mod ros_series_tests {
    use super::*;
    use xv_format::index::*;
    use xv_format::types::*;
    use xv_format::{BlockBuilder, MessageRecord, PackWriter};

    use serde_json::Value;

    const T0: u64 = 1_700_000_000_000_000_000;
    /// 首尾各放宽，避免 f64 在 1e18 量级的精度损失把边界消息排除
    const T_LO: f64 = (T0 - 1_000_000) as f64;
    const T_HI: f64 = (T0 + 10_000_000_000) as f64;

    /// 建一个只含一条 ROS 消息通道（id 7）的包；每条消息间隔 100ms，全部放进一个块。
    fn ros_package(
        schema_name: &str,
        schema_encoding: &str,
        schema_text: &str,
        message_encoding: &str,
        messages: &[Vec<u8>],
    ) -> XvpPackage {
        ros_package_in_blocks(
            schema_name,
            schema_encoding,
            schema_text,
            message_encoding,
            messages,
            usize::MAX,
        )
    }

    /// 同上，但每 `per_block` 条消息一个块（块的起止时间按消息时间算，首尾相接）。
    fn ros_package_in_blocks(
        schema_name: &str,
        schema_encoding: &str,
        schema_text: &str,
        message_encoding: &str,
        messages: &[Vec<u8>],
        per_block: usize,
    ) -> XvpPackage {
        let blocks: Vec<Vec<(u16, Vec<u8>)>> = messages
            .chunks(per_block)
            .map(|chunk| chunk.iter().map(|data| (7, data.clone())).collect())
            .collect();
        package_with_blocks(
            schema_name,
            schema_encoding,
            schema_text,
            message_encoding,
            &blocks,
        )
    }

    /// 建一个包：`blocks` 的每一项是一个块里的消息，元素是 (通道 id, 数据)。
    /// 所有通道共用 schema 1，消息按给出的顺序每条间隔 100ms；
    /// 块的起止时间按里面首尾消息的时间算，首尾相接。
    fn package_with_blocks(
        schema_name: &str,
        schema_encoding: &str,
        schema_text: &str,
        message_encoding: &str,
        blocks: &[Vec<(u16, Vec<u8>)>],
    ) -> XvpPackage {
        const STEP_NS: u64 = 100_000_000;
        let message_count: usize = blocks.iter().map(|b| b.len()).sum();
        let mut idx = PackageIndex {
            start_time_ns: T0,
            end_time_ns: T0 + message_count as u64 * STEP_NS,
            ..Default::default()
        };
        let mut pack = PackWriter::new();
        let mut next_i = 0usize;
        let mut channel_ids: Vec<u16> = Vec::new();
        for msgs in blocks {
            let mut builder = BlockBuilder::new(1);
            let first_i = next_i;
            for (channel_id, data) in msgs {
                builder
                    .push(MessageRecord {
                        channel_id: *channel_id,
                        sequence: next_i as u32,
                        log_time_ns: T0 + next_i as u64 * STEP_NS,
                        publish_time_ns: T0 + next_i as u64 * STEP_NS,
                        data: data.clone(),
                    })
                    .unwrap();
                if !channel_ids.contains(channel_id) {
                    channel_ids.push(*channel_id);
                }
                next_i += 1;
            }
            let block = builder.finish(Compression::None, |_| None).unwrap();
            let offset = pack.append_block(&block);
            idx.blocks.push(BlockRecord {
                track_id: 1,
                pack_path_id: 0,
                pack_offset: offset,
                block_length: block.len() as u64,
                start_time_ns: T0 + first_i as u64 * STEP_NS,
                end_time_ns: T0 + next_i as u64 * STEP_NS,
                message_count: msgs.len() as u64,
                uncompressed_size: block.len() as u64 - BLOCK_HEADER_LENGTH as u64,
                stored_size: block.len() as u64 - BLOCK_HEADER_LENGTH as u64,
                compression: Compression::None,
                flags: FLAG_HAS_CELL_TABLE,
                crc32: 0,
            });
        }
        idx.schemas.push(SchemaRecord {
            schema_id: 1,
            name: schema_name.to_string(),
            encoding: schema_encoding.to_string(),
            data: schema_text.as_bytes().to_vec(),
        });
        // 通道按第一次出现的顺序编号登记；话题名用通道 id，测试里只按 id 取
        for &id in &channel_ids {
            idx.channels.push(ChannelRecord {
                channel_id: id,
                topic: format!("/ch{id}"),
                schema_id: 1,
                message_encoding: message_encoding.to_string(),
                track_id: 1,
            });
        }
        let mut track = TrackRecord::new(1, TrackKind::State);
        track.channel_ids = channel_ids;
        track.block_first = 0;
        track.block_count = idx.blocks.len() as u32;
        idx.tracks = vec![track];
        idx.file_paths = vec!["tracks/track-001-pack-00000.bin".to_string()];

        let path = idx.file_paths[0].clone();
        let mut pkg = XvpPackage::new(&idx.encode().unwrap()).unwrap();
        pkg.add_pack(&path, &pack.into_bytes());
        pkg
    }

    #[test]
    fn latest_log_time_crosses_empty_blocks_without_showing_future_samples() {
        let pkg = package_with_blocks(
            "test",
            "jsonschema",
            "{}",
            "json",
            &[
                vec![(7, b"older".to_vec())],
                vec![(8, vec![2])],
                vec![(8, vec![3]), (7, b"later".to_vec())],
            ],
        );
        for offset in [150_000_000, 250_000_000, 200_000_000, 0] {
            let at = (T0 + offset) as f64;
            assert_eq!(pkg.latest_log_time(7, at), T0 as f64);
            assert_eq!(pkg.raw_message_bytes(7, at).unwrap(), b"older");
        }
        let at = (T0 + 300_000_000) as f64;
        assert_eq!(pkg.latest_log_time(7, at), at);
        assert_eq!(pkg.raw_message_bytes(7, at).unwrap(), b"later");
    }

    #[test]
    fn latest_log_time_waits_for_the_previous_sparse_page() {
        const PAGE: usize = 4096;
        let source = package_with_blocks(
            "test",
            "jsonschema",
            "{}",
            "json",
            &[
                vec![(7, vec![9; 5000])],
                vec![(8, vec![3]), (7, b"later".to_vec())],
            ],
        );
        let path = &source.index.file_paths[0];
        let bytes = &source.packs[path].data;
        let mut pkg = XvpPackage::new(&source.index.encode().unwrap()).unwrap();
        pkg.set_block_lazy(true);
        pkg.declare_pack(path, bytes.len() as f64, PAGE as f64);
        pkg.add_pack_pages(path, 1., &bytes[PAGE..]);
        let at = (T0 + 150_000_000) as f64;
        assert_eq!(pkg.latest_log_time(7, at), -1.);
        let first = &source.index.blocks[0];
        let faults: Value = serde_json::from_str(&pkg.take_faults_json()).unwrap();
        assert_eq!(
            faults,
            serde_json::json!([[path, first.pack_offset, first.block_length]])
        );
        pkg.add_pack_pages(path, 0., &bytes[..PAGE]);
        assert_eq!(pkg.latest_log_time(7, at), T0 as f64);
        assert_eq!(pkg.raw_message_bytes(7, at).unwrap(), vec![9; 5000]);
        assert_eq!(pkg.take_faults_json(), "[]");
    }

    fn series(pkg: &XvpPackage, path: &str, filter: &str) -> (Vec<f64>, Vec<f64>) {
        let raw = pkg.numeric_series(7, T_LO, T_HI, path, filter, 0).unwrap();
        let v: Value = serde_json::from_str(&raw).unwrap();
        let nums = |k: &str| {
            v[k].as_array()
                .unwrap()
                .iter()
                .map(|x| x.as_f64().unwrap())
                .collect()
        };
        (nums("times"), nums("values"))
    }

    fn unhex(s: &str) -> Vec<u8> {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }

    /// 参考向量里某个类型的定义链：[(类型名如 geometry_msgs/Pose, 定义文本)]，第一项是它自己。
    fn definitions(doc: &Value, type_name: &str) -> Vec<(String, String)> {
        let msg = doc["cdr_le"]["messages"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["type"] == type_name)
            .unwrap();
        msg["definitions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|d| {
                (
                    d[0].as_str().unwrap().replace("/msg/", "/"),
                    d[1].as_str().unwrap().to_string(),
                )
            })
            .collect()
    }

    /// 复合定义文本：根类型一段，其后的 (类型, 定义) 各经 `MSG:` 引入。
    fn compound(root: &str, nested: impl Iterator<Item = (String, String)>) -> String {
        let sep = "=".repeat(80);
        std::iter::once(root.trim_end().to_string())
            .chain(nested.map(|(t, d)| format!("MSG: {t}\n{}", d.trim_end())))
            .collect::<Vec<_>>()
            .join(&format!("\n{sep}\n"))
    }

    /// 从参考向量里取一条消息的字节、它的复合定义文本，以及参考实现的解码结果
    fn vector(type_name: &str, label: &str) -> (String, Vec<u8>, Value) {
        let doc: Value = serde_json::from_str(include_str!(
            "../../xv-rosmsg/tests/fixtures/decode_vectors.json"
        ))
        .unwrap();
        // 定义链的第一段就是根类型，不再经 MSG: 引入
        let defs = definitions(&doc, type_name);
        let text = compound(&defs[0].1, defs[1..].iter().cloned());
        let msg = doc["cdr_le"]["messages"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["type"] == type_name)
            .unwrap();
        let case = msg["cases"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["label"] == label)
            .unwrap();
        (
            text,
            unhex(case["hex"].as_str().unwrap()),
            case["expect"].clone(),
        )
    }

    #[test]
    fn ros2_message_nested_numeric_path() {
        let (text, bytes, expect) = vector("geometry_msgs/msg/PoseStamped", "full");
        let pkg = ros_package(
            "geometry_msgs/msg/PoseStamped",
            "ros2msg",
            &text,
            "cdr",
            &[bytes.clone(), bytes.clone(), bytes],
        );
        // 嵌套路径、数组之外的各类型字段都能取，数值与参考实现一致
        for path in [
            "pose.position.x",
            "pose.position.z",
            "pose.orientation.w",
            "header.stamp.sec",
            "header.stamp.nanosec",
        ] {
            let expected = xv_rosmsg::path_number(&expect, path).unwrap();
            let (times, values) = series(&pkg, path, "");
            assert_eq!(values, vec![expected; 3], "路径 {path}");
            assert_eq!(times.len(), 3, "路径 {path}");
        }
        // 过滤表达式对解码后的值求值
        let x = xv_rosmsg::path_number(&expect, "pose.position.x").unwrap();
        let (_, all_or_none) = series(&pkg, "pose.position.x", &format!("pose.position.x >= {x}"));
        assert_eq!(all_or_none.len(), 3);
        let (_, none) = series(&pkg, "pose.position.x", &format!("pose.position.x < {x}"));
        assert!(none.is_empty());
    }

    #[test]
    fn ros1_messages_with_filter_expression() {
        let msgs: Vec<Vec<u8>> = [10i32, 20, 30]
            .iter()
            .map(|v| v.to_le_bytes().to_vec())
            .collect();
        let pkg = ros_package("std_msgs/Int32", "ros1msg", "int32 data\n", "ros1", &msgs);
        let (times, values) = series(&pkg, "data", "");
        assert_eq!(values, vec![10.0, 20.0, 30.0]);
        assert_eq!(times.len(), 3);
        // 过滤表达式对解码后的值求值
        let (_, filtered) = series(&pkg, "data", "data > 15");
        assert_eq!(filtered, vec![20.0, 30.0]);
        // 不存在的路径：不报错，只是没有点
        let (_, none) = series(&pkg, "missing.field", "");
        assert!(none.is_empty());
    }

    /// `__size` 不依赖消息定义：定义解不了（如 ros2idl）的通道仍然能画消息大小。
    /// 「取字段但定义解不了 → 报错说明原因」这条错误路径构造的是 wasm 专用错误类型，
    /// 原生测试环境里构造不出来，由浏览器 e2e 覆盖。
    #[test]
    fn size_path_needs_no_definition() {
        let msgs: Vec<Vec<u8>> = vec![vec![1, 2, 3, 4], vec![1, 2], vec![9; 17]];
        let pkg = ros_package(
            "geometry_msgs/msg/Pose",
            "ros2idl",
            "module geometry_msgs { };",
            "cdr",
            &msgs,
        );
        let (_, sizes) = series(&pkg, "__size", "");
        assert_eq!(sizes, vec![4.0, 2.0, 17.0]);
        let (log, publish) = series(&pkg, "__publish_ns", "");
        assert_eq!(log, publish);
    }

    /// CDR（小端）写入器：对齐相对封装头之后的负载起点，与 rclcpp 的序列化一致。
    struct Cdr(Vec<u8>);
    impl Cdr {
        fn new() -> Self {
            Cdr(vec![0x00, 0x01, 0x00, 0x00])
        }
        fn align(&mut self, n: usize) {
            while !(self.0.len() - 4).is_multiple_of(n) {
                self.0.push(0);
            }
        }
        fn u32(&mut self, v: u32) {
            self.align(4);
            self.0.extend_from_slice(&v.to_le_bytes());
        }
        fn f64(&mut self, v: f64) {
            self.align(8);
            self.0.extend_from_slice(&v.to_le_bytes());
        }
        fn raw(&mut self, b: &[u8]) {
            self.0.extend_from_slice(b);
        }
        fn string(&mut self, s: &str) {
            self.u32(s.len() as u32 + 1);
            self.0.extend_from_slice(s.as_bytes());
            self.0.push(0);
        }
    }

    /// ROS1 序列化写入器：无封装头、无对齐。
    struct Ros1(Vec<u8>);
    impl Ros1 {
        fn new() -> Self {
            Ros1(Vec::new())
        }
        fn u32(&mut self, v: u32) {
            self.0.extend_from_slice(&v.to_le_bytes());
        }
        fn f64(&mut self, v: f64) {
            self.0.extend_from_slice(&v.to_le_bytes());
        }
        fn string(&mut self, s: &str) {
            self.u32(s.len() as u32 + 1);
            self.0.extend_from_slice(s.as_bytes());
            self.0.push(0);
        }
    }

    /// TF 树：map → base（平移 x,2,3）；base → laser（平移 0.5,0,0.2，绕 z 转 90°）。
    /// 每项是 (父, 子, 平移, 四元数 xyzw)；边的语义是 p_父 = 旋转·p_子 + 平移。
    fn tf_edges(x: f64) -> [(&'static str, &'static str, [f64; 3], [f64; 4]); 2] {
        [
            ("map", "base", [x, 2.0, 3.0], [0.0, 0.0, 0.0, 1.0]),
            (
                "base",
                "laser",
                [0.5, 0.0, 0.2],
                [
                    0.0,
                    0.0,
                    std::f64::consts::FRAC_1_SQRT_2,
                    std::f64::consts::FRAC_1_SQRT_2,
                ],
            ),
        ]
    }

    /// 一条 tf2_msgs/TFMessage（ROS2 线格式）：TransformStamped 的 Header 是 stamp + frame_id。
    fn tf_message_cdr(x: f64) -> Vec<u8> {
        tf_message_cdr_edges(&tf_edges(x))
    }

    /// 一条 tf2_msgs/TFMessage（ROS2 线格式），内容是给定的这组边。
    fn tf_message_cdr_edges(edges: &[(&str, &str, [f64; 3], [f64; 4])]) -> Vec<u8> {
        let mut w = Cdr::new();
        w.u32(edges.len() as u32);
        for (parent, child, t, q) in edges {
            w.u32(12); // header.stamp.sec
            w.u32(345); // header.stamp.nanosec
            w.string(parent);
            w.string(child);
            for v in t.iter().chain(q) {
                w.f64(*v);
            }
        }
        w.0
    }

    /// 一条 tf2_msgs/TFMessage（ROS1 线格式）：Header 多一个 seq。
    fn tf_message_ros1(x: f64) -> Vec<u8> {
        let mut w = Ros1::new();
        w.u32(2);
        for (parent, child, t, q) in tf_edges(x) {
            w.u32(7); // header.seq
            w.u32(12);
            w.u32(345);
            w.string(parent);
            w.string(child);
            for v in t.iter().chain(&q) {
                w.f64(*v);
            }
        }
        w.0
    }

    /// TF 快照对二进制 tf2_msgs/TFMessage（ROS1、ROS2 两种线格式）解出 TF 树，
    /// fixed frame 换算正确；JSON 通道的 FrameTransform 行为不变。
    #[test]
    fn tf_snapshot_decodes_ros_tf_message() {
        let doc: Value = serde_json::from_str(include_str!(
            "../../xv-rosmsg/tests/fixtures/decode_vectors.json"
        ))
        .unwrap();
        let sep = "=".repeat(80);
        // ROS1 的定义按 bag 里的写法：嵌套类型用 MSG: 引入，Header 由注册表补全
        let ros1_def = [
            "geometry_msgs/TransformStamped[] transforms",
            "MSG: geometry_msgs/TransformStamped\nstd_msgs/Header header\nstring child_frame_id\ngeometry_msgs/Transform transform",
            "MSG: geometry_msgs/Transform\ngeometry_msgs/Vector3 translation\ngeometry_msgs/Quaternion rotation",
            "MSG: geometry_msgs/Vector3\nfloat64 x\nfloat64 y\nfloat64 z",
            "MSG: geometry_msgs/Quaternion\nfloat64 x\nfloat64 y\nfloat64 z\nfloat64 w",
        ]
        .join(&format!("\n{sep}\n"));
        // ROS2 的嵌套定义取自参考向量：TransformStamped 的整条定义链（含它自己）
        let ros2_def = compound(
            "geometry_msgs/TransformStamped[] transforms",
            definitions(&doc, "geometry_msgs/msg/TransformStamped").into_iter(),
        );
        let cases: Vec<(&str, &str, String, &str, Vec<u8>)> = vec![
            (
                "tf2_msgs/msg/TFMessage",
                "ros2msg",
                ros2_def,
                "cdr",
                tf_message_cdr(1.0),
            ),
            (
                "tf2_msgs/TFMessage",
                "ros1msg",
                ros1_def,
                "ros1",
                tf_message_ros1(1.0),
            ),
        ];
        for (name, schema_encoding, text, encoding, bytes) in &cases {
            let pkg = ros_package(
                name,
                schema_encoding,
                text,
                encoding,
                std::slice::from_ref(bytes),
            );
            // 手写的这条消息按定义解出来就是预期的两条边：编码器与解码器互相印证
            let decoded: Value =
                serde_json::from_str(&pkg.ros_decode_message(7, T_HI).unwrap()).unwrap();
            let transforms = decoded["value"]["transforms"].as_array().unwrap();
            assert_eq!(transforms.len(), 2, "{encoding}");
            for (i, (parent, child, t, q)) in tf_edges(1.0).iter().enumerate() {
                let tr = &transforms[i]["transform"];
                assert_eq!(
                    (
                        transforms[i]["header"]["frame_id"].as_str(),
                        transforms[i]["child_frame_id"].as_str()
                    ),
                    (Some(*parent), Some(*child)),
                    "{encoding}"
                );
                for (k, v) in ["x", "y", "z"].iter().zip(t) {
                    assert_eq!(
                        tr["translation"][k].as_f64(),
                        Some(*v),
                        "{encoding} translation.{k}"
                    );
                }
                for (k, v) in ["x", "y", "z", "w"].iter().zip(q) {
                    assert_eq!(
                        tr["rotation"][k].as_f64(),
                        Some(*v),
                        "{encoding} rotation.{k}"
                    );
                }
            }

            let snap = |fixed: &str| -> Value {
                serde_json::from_str(&pkg.tf_snapshot(7, T_HI, fixed, 4).unwrap()).unwrap()
            };
            // 列主序 mat4 作用在一点上：p' = R·p + t
            let apply = |v: &Value, frame: &str, p: [f64; 3]| -> [f64; 3] {
                let m = &v["frames"][frame]["mat4"];
                let e = |i: usize| m[i].as_f64().unwrap();
                [0, 1, 2].map(|r| e(r) * p[0] + e(4 + r) * p[1] + e(8 + r) * p[2] + e(12 + r))
            };
            let near =
                |a: [f64; 3], b: [f64; 3]| a.iter().zip(b).all(|(x, y)| (x - y).abs() < 1e-9);
            // 以 map 为固定帧：base 的原点平移到 (1,2,3)；laser 的原点是它那条边的平移，再叠加 base 的
            let m = snap("map");
            assert_eq!(m["fixed"], "map");
            assert!(
                near(apply(&m, "base", [0.0, 0.0, 0.0]), [1.0, 2.0, 3.0]),
                "{encoding}"
            );
            assert!(
                near(apply(&m, "laser", [0.0, 0.0, 0.0]), [1.5, 2.0, 3.2]),
                "{encoding}"
            );
            // 旋转是叠加的：laser 里 x 轴方向 1m 处的点，先被 laser 自己的边绕 z 转 90° 成为 base 里的 (0.5,1,0.2)，再平移到 map
            assert!(
                near(apply(&m, "laser", [1.0, 0.0, 0.0]), [1.5, 3.0, 3.2]),
                "{encoding}"
            );
            // 以 base 为固定帧：map 取逆，laser 就是它自己那条边
            let b = snap("base");
            assert!(
                near(apply(&b, "map", [0.0, 0.0, 0.0]), [-1.0, -2.0, -3.0]),
                "{encoding}"
            );
            assert!(
                near(apply(&b, "laser", [0.0, 0.0, 0.0]), [0.5, 0.0, 0.2]),
                "{encoding}"
            );
            assert!(
                near(apply(&b, "laser", [1.0, 0.0, 0.0]), [0.5, 1.0, 0.2]),
                "{encoding}"
            );
            // 不指定固定帧 → 自动取根
            assert_eq!(snap("")["fixed"], "map");
        }

        // JSON 通道的 FrameTransform 照旧
        let json = br#"{"transforms":[{"header":{"frame_id":"map"},"child_frame_id":"base","transform":{"translation":{"x":1,"y":2,"z":3},"rotation":{"x":0,"y":0,"z":0,"w":1}}}]}"#.to_vec();
        let pkg = ros_package("xv/TF", "json", "", "json", std::slice::from_ref(&json));
        let s: Value = serde_json::from_str(&pkg.tf_snapshot(7, T_HI, "map", 4).unwrap()).unwrap();
        assert_eq!(s["frames"]["base"]["parent"], "map");
        assert_eq!(s["frames"]["base"]["mat4"][12], 1.0);
    }

    #[test]
    fn mcap_handoff_keeps_only_the_last_eligible_message() {
        let first = package_with_blocks(
            "state",
            "",
            "",
            "json",
            &[
                vec![(7, b"1".to_vec()), (7, b"2".to_vec())],
                vec![(8, b"3".to_vec())],
            ],
        );
        let at = (T0 + 100_000_000) as f64;
        let mut gap = package_with_blocks("state", "", "", "json", &[vec![(8, b"4".to_vec())]]);
        let mut absent = first.index.channels[0].clone();
        absent.track_id = xv_format::UNASSIGNED_TRACK;
        gap.index.channels.push(absent);
        gap.continue_mcap(&first, at);
        assert_eq!(gap.latest_log_time(7, at - 10_000.), -1.);
        assert_eq!(gap.latest_log_time(7, at), at);
        assert_eq!(gap.raw_message_bytes(7, at).unwrap(), b"2");
        assert_eq!(gap.message_count(), 1.);
        let mut next = package_with_blocks(
            "state",
            "",
            "",
            "json",
            &[
                vec![(8, b"5".to_vec()), (8, b"6".to_vec()), (7, b"7".to_vec())],
                vec![(8, b"8".to_vec())],
            ],
        );
        next.continue_mcap(&gap, at);
        drop(first);
        drop(gap);
        assert_eq!(next.latest_log_time(7, at), at);
        let raw: serde_json::Value =
            serde_json::from_str(&next.raw_message(7, at).unwrap()).unwrap();
        assert_eq!(raw["seq"], 1);
        assert_eq!(next.raw_message_bytes(7, at).unwrap(), b"2");
        assert_eq!(next.raw_message_bytes(7, at + 100_000_000.).unwrap(), b"7");
        assert_eq!(
            next.latest_log_time(7, at + 250_000_000.),
            at + 100_000_000.
        );
        assert_eq!(next.latest_log_time(77, at), -1.);
        assert_eq!(next.message_count(), 4.);
    }

    #[test]
    fn tf_history_respects_the_playhead_and_does_not_change_recording_stats() {
        let msg = |child: &str, x: i32| {
            serde_json::to_vec(&serde_json::json!({
                "parent_frame_id":"map", "child_frame_id":child,
                "translation":{"x":x,"y":0,"z":0},"rotation":{"x":0,"y":0,"z":0,"w":1}
            }))
            .unwrap()
        };
        let mut pkg = ros_package("xv/TF", "json", "", "json", &[msg("car", 8)]);
        let before = (pkg.start_time_ns(), pkg.message_count());
        pkg.add_tf_history(7, T0 - 3_000_000, &msg("car", 2));
        pkg.add_tf_history(7, T0 - 2_000_000, &msg("sensor", 3));
        pkg.add_tf_history(7, T0 - 500_000, &msg("late", 4));
        pkg.add_tf_history(99, T0 - 4_000_000, &msg("unknown", 1));
        pkg.add_tf_history(7, T0 - 4_000_000, b"bad");
        let frames = |time| {
            serde_json::from_str::<Value>(&pkg.tf_snapshot(7, time, "map", 4).unwrap()).unwrap()
                ["frames"]
                .clone()
        };
        let early = frames(T_LO);
        assert_eq!(early["car"]["mat4"][12], 2.0);
        assert_eq!(early["sensor"]["mat4"][12], 3.0);
        assert!(early.get("late").is_none() && early.get("unknown").is_none());
        assert_eq!(frames(T_HI)["car"]["mat4"][12], 8.0);
        assert_eq!(before, (pkg.start_time_ns(), pkg.message_count()));
    }

    /// TF 边按块缓存：同一 child 跨块也取最新一条；走缓存的重复快照与首次完全相同；
    /// 缓存块数有上限，被淘汰的块重新解析后结果不变。
    #[test]
    fn tf_snapshot_caches_edges_per_block() {
        let doc: Value = serde_json::from_str(include_str!(
            "../../xv-rosmsg/tests/fixtures/decode_vectors.json"
        ))
        .unwrap();
        let ros2_def = compound(
            "geometry_msgs/TransformStamped[] transforms",
            definitions(&doc, "geometry_msgs/msg/TransformStamped").into_iter(),
        );
        const STEP_NS: u64 = 100_000_000;
        let at = |i: u64| (T0 + i * STEP_NS) as f64;

        // 3 块、每块 1 条：map → base 的平移 x 依次是 1、2、3
        let msgs: Vec<Vec<u8>> = [1.0, 2.0, 3.0].iter().map(|x| tf_message_cdr(*x)).collect();
        let pkg = ros_package_in_blocks(
            "tf2_msgs/msg/TFMessage",
            "ros2msg",
            &ros2_def,
            "cdr",
            &msgs,
            1,
        );
        let first = pkg.tf_snapshot(7, at(2), "map", 4).unwrap();
        let again = pkg.tf_snapshot(7, at(2), "map", 4).unwrap();
        assert_eq!(first, again, "第二次取走缓存，结果应与首次完全相同");
        let v: Value = serde_json::from_str(&first).unwrap();
        assert_eq!(
            (v["scanBlocks"].as_u64(), v["messages"].as_u64()),
            (Some(3), Some(6))
        );
        assert_eq!(
            v["frames"]["base"]["mat4"][12], 3.0,
            "同一个 child 取最新一条"
        );
        assert_eq!(pkg.tf_blocks.borrow().blocks.len(), 3);

        // 40 块逐个访问（每块 1 条）：缓存只留最近的 TF_BLOCK_CACHE_MAX 块，结果始终对
        let msgs: Vec<Vec<u8>> = (0..40).map(|i| tf_message_cdr(i as f64)).collect();
        let pkg = ros_package_in_blocks(
            "tf2_msgs/msg/TFMessage",
            "ros2msg",
            &ros2_def,
            "cdr",
            &msgs,
            1,
        );
        for i in (0..40u64).rev() {
            let v: Value =
                serde_json::from_str(&pkg.tf_snapshot(7, at(i), "map", 1).unwrap()).unwrap();
            assert_eq!(v["frames"]["base"]["mat4"][12], i as f64, "块 {i}");
            assert_eq!(v["scanBlocks"], 1);
        }
        assert_eq!(pkg.tf_blocks.borrow().blocks.len(), TF_BLOCK_CACHE_MAX);
        // 最早的那几块已被淘汰：再访问会重新解析，结果不变
        let v: Value = serde_json::from_str(&pkg.tf_snapshot(7, at(0), "map", 1).unwrap()).unwrap();
        assert_eq!(v["frames"]["base"]["mat4"][12], 0.0);
        assert_eq!(pkg.tf_blocks.borrow().blocks.len(), TF_BLOCK_CACHE_MAX);
    }

    /// 多个 TF 通道合并成一张树，每个通道各取「播放头之前最近的有消息的块」：
    /// /tf_static 这类只在录制开头发了一条的通道，播放头离得多远、回扫窗口多窄都在；
    /// 动态通道停发之后，播放头越过它仍然用最后一组变换；拖回播放头结果照样对；
    /// 块被回收后按块下标记的位置作废重来。
    #[test]
    fn tf_snapshot_merges_channels_and_finds_latest_block() {
        let doc: Value = serde_json::from_str(include_str!(
            "../../xv-rosmsg/tests/fixtures/decode_vectors.json"
        ))
        .unwrap();
        let ros2_def = compound(
            "geometry_msgs/TransformStamped[] transforms",
            definitions(&doc, "geometry_msgs/msg/TransformStamped").into_iter(),
        );
        // 一条不旋转的边
        fn edge(
            parent: &'static str,
            child: &'static str,
            t: [f64; 3],
        ) -> (&'static str, &'static str, [f64; 3], [f64; 4]) {
            (parent, child, t, [0.0, 0.0, 0.0, 1.0])
        }

        // 通道 7（相当于 /tf）：块 0..=dynamic_until 每块一条，map → base，平移 x = 块下标。
        // 通道 8（相当于 /tf_static）只有块 0 的一条：base → laser。
        // 通道 9 与 TF 无关，只是让每个块都不为空（空块建不出来）。
        let static_msg = tf_message_cdr_edges(&[edge("base", "laser", [0.5, 0.0, 0.2])]);
        let build = |dynamic_until: usize| {
            let blocks: Vec<Vec<(u16, Vec<u8>)>> = (0..10)
                .map(|b| {
                    let mut msgs = Vec::new();
                    if b == 0 {
                        msgs.push((8, static_msg.clone()));
                    }
                    if b <= dynamic_until {
                        msgs.push((
                            7,
                            tf_message_cdr_edges(&[edge("map", "base", [b as f64, 2.0, 3.0])]),
                        ));
                    }
                    msgs.push((
                        9,
                        tf_message_cdr_edges(&[edge("other", "frame", [0.0, 0.0, 0.0])]),
                    ));
                    msgs
                })
                .collect();
            package_with_blocks(
                "tf2_msgs/msg/TFMessage",
                "ros2msg",
                &ros2_def,
                "cdr",
                &blocks,
            )
        };
        // 播放头放在块 b 的起点
        let at = |pkg: &XvpPackage, b: usize| pkg.index.blocks[b].start_time_ns as f64;
        let snap = |pkg: &XvpPackage, b: usize, max_blocks: u32| -> Value {
            serde_json::from_str(
                &pkg.tf_snapshot_multi(&[7, 8], at(pkg, b), "map", max_blocks)
                    .unwrap(),
            )
            .unwrap()
        };
        let position = |v: &Value, frame: &str| -> Option<[f64; 3]> {
            let m = &v["frames"][frame]["mat4"];
            m.is_array()
                .then(|| [12, 13, 14].map(|i| m[i].as_f64().unwrap()))
        };

        let pkg = build(9);
        // 播放头在块 9、窗口 4 块：两个通道的帧都在同一张树里
        let v = snap(&pkg, 9, 4);
        assert_eq!(position(&v, "base"), Some([9.0, 2.0, 3.0]));
        assert_eq!(
            position(&v, "laser"),
            Some([9.5, 2.0, 3.2]),
            "静态变换叠加在动态变换之上"
        );
        assert_eq!(v["frames"]["laser"]["parent"], "base");
        // 窗口只有 1 块时，块 0 的静态变换照样取得到（它不在窗口里）
        let v = snap(&pkg, 9, 1);
        assert_eq!(position(&v, "laser"), Some([9.5, 2.0, 3.2]));
        assert_eq!(v["scanBlocks"], 2, "动态通道 1 块 + 静态通道定位到的块 0");
        // 找过的位置记住了：动态通道的最近块是 9，静态通道是 0，都已经找到播放头所在的块
        let anchors = pkg.tf_anchors.borrow();
        assert_eq!(
            (
                anchors[&7].latest,
                anchors[&7].scanned_to,
                anchors[&7].has_latest
            ),
            (9, 9, true)
        );
        assert_eq!(
            (
                anchors[&8].latest,
                anchors[&8].scanned_to,
                anchors[&8].has_latest
            ),
            (0, 9, true)
        );
        drop(anchors);
        // 拖回播放头：取到那个位置的最新变换，静态变换仍然在
        let v = snap(&pkg, 2, 4);
        assert_eq!(position(&v, "base"), Some([2.0, 2.0, 3.0]));
        assert_eq!(position(&v, "laser"), Some([2.5, 2.0, 3.2]));
        // 再往后放：从记下的位置接着找，不多探
        let v = snap(&pkg, 9, 4);
        assert_eq!(position(&v, "base"), Some([9.0, 2.0, 3.0]));

        // 动态通道在块 3 之后停发：播放头到了块 9，仍然用块 3 的那一组，而不是报「无 TF 消息」
        let pkg = build(3);
        let v = snap(&pkg, 9, 4);
        assert_eq!(position(&v, "base"), Some([3.0, 2.0, 3.0]));
        assert_eq!(position(&v, "laser"), Some([3.5, 2.0, 3.2]));
        assert_eq!(pkg.tf_anchors.borrow()[&7].latest, 3);

        // 实时模式回收了前面的块：块下标整体前移，按块下标记的位置作废后重新找，结果照样对；
        // 静态变换所在的块 0 已被回收，于是树里没有 laser
        let mut pkg = build(9);
        let from_block5 = at(&pkg, 5);
        pkg.gc_blocks_before(from_block5);
        pkg.index.tracks[0].block_count = pkg.index.blocks.len() as u32;
        assert!(pkg.tf_anchors.borrow().is_empty());
        let last = pkg.index.blocks.len() - 1;
        let v = snap(&pkg, last, 4);
        assert_eq!(
            position(&v, "base"),
            Some([9.0, 2.0, 3.0]),
            "块下标变了，取到的仍是最后一组变换"
        );
        assert_eq!(position(&v, "laser"), None);
        assert!(!pkg.tf_anchors.borrow()[&8].has_latest);
    }

    /// R10-12：字节直通的图像入口与 base64 版本给的是同一张图——头部长度、头部字段、图像字节逐一核对。
    #[test]
    fn image_message_bytes_matches_the_base64_form() {
        let rgb: [u8; 12] = [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255];
        let mut w = Cdr::new();
        w.u32(12);
        w.u32(345);
        w.string("cam");
        w.u32(2);
        w.u32(2);
        w.string("rgb8");
        w.raw(&[0]);
        w.u32(6);
        w.u32(rgb.len() as u32);
        w.raw(&rgb);
        let pkg = package_with_blocks(
            "sensor_msgs/msg/Image",
            "ros2msg",
            "uint32 height\nuint32 width\nstring encoding\nuint8 is_bigendian\nuint32 step\nuint8[] data\n",
            "cdr",
            &[vec![(7, w.0)]],
        );
        let packed = pkg.image_message_bytes(7, T_HI).unwrap();
        let header_len = u32::from_le_bytes(packed[..4].try_into().unwrap()) as usize;
        let header: Value = serde_json::from_slice(&packed[4..4 + header_len]).unwrap();
        let bytes = &packed[4 + header_len..];
        let json: Value = serde_json::from_str(&pkg.image_message(7, T_HI).unwrap()).unwrap();
        let (Some(h), Some(j)) = (header.as_object(), json.as_object()) else {
            panic!("两边的头部都应是对象");
        };
        assert_eq!(j.len(), h.len() + 1, "直通版只少 base64 这一个字段");
        for (k, v) in h {
            assert_eq!(json[k], *v, "字段 {k}");
        }
        assert_eq!(h["size"].as_u64(), Some(bytes.len() as u64));
        assert_eq!(
            json["base64"],
            XvpPackage::b64_encode(bytes),
            "图像字节逐字节相同"
        );
        assert_eq!(&bytes[..2], b"BM");
    }

    /// 图像通道走完整入口：ROS 的 sensor_msgs/Image 转成 BMP（base64），CompressedImage 原样给出。
    #[test]
    fn image_message_decodes_ros_images() {
        // 2×2 的 rgb8：红、绿、蓝、白
        let rgb: [u8; 12] = [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255];
        let mut w = Cdr::new();
        w.u32(12); // header.stamp.sec
        w.u32(345); // header.stamp.nanosec
        w.string("cam");
        w.u32(2); // height
        w.u32(2); // width
        w.string("rgb8");
        w.raw(&[0]); // is_bigendian
        w.u32(6); // step
        w.u32(rgb.len() as u32);
        w.raw(&rgb);
        let pkg = package_with_blocks(
            "sensor_msgs/msg/Image",
            "ros2msg",
            "uint32 height\nuint32 width\nstring encoding\nuint8 is_bigendian\nuint32 step\nuint8[] data\n",
            "cdr",
            &[vec![(7, w.0)]],
        );
        let raw: Value = serde_json::from_str(&pkg.image_message(7, T_HI).unwrap()).unwrap();
        assert_eq!(raw["frameId"], "cam");
        assert_eq!(
            (
                raw["format"].as_str(),
                raw["width"].as_u64(),
                raw["height"].as_u64(),
                raw["pixelEncoding"].as_str()
            ),
            (Some("bmp"), Some(2), Some(2), Some("rgb8"))
        );
        // 期望的 BMP：两个头共 54 字节，之后每行 6 字节像素补齐到 8；行序从下往上、每像素 BGR
        let mut expected = Vec::new();
        expected.extend_from_slice(b"BM");
        expected.extend_from_slice(&70u32.to_le_bytes()); // 文件大小
        expected.extend_from_slice(&0u32.to_le_bytes());
        expected.extend_from_slice(&54u32.to_le_bytes()); // 像素起点
        expected.extend_from_slice(&40u32.to_le_bytes()); // 信息头大小
        expected.extend_from_slice(&2i32.to_le_bytes()); // 宽
        expected.extend_from_slice(&2i32.to_le_bytes()); // 高
        expected.extend_from_slice(&1u16.to_le_bytes()); // planes
        expected.extend_from_slice(&24u16.to_le_bytes()); // 每像素位数
        expected.extend_from_slice(&0u32.to_le_bytes()); // 不压缩
        expected.extend_from_slice(&0u32.to_le_bytes()); // 图像大小
        expected.extend_from_slice(&2835u32.to_le_bytes()); // 72 dpi
        expected.extend_from_slice(&2835u32.to_le_bytes());
        expected.extend_from_slice(&0u32.to_le_bytes());
        expected.extend_from_slice(&0u32.to_le_bytes());
        expected.extend_from_slice(&[255, 0, 0, 255, 255, 255, 0, 0]); // 图像的底行：蓝、白
        expected.extend_from_slice(&[0, 0, 255, 0, 255, 0, 0, 0]); // 图像的顶行：红、绿
        assert_eq!(raw["size"].as_u64(), Some(70));
        assert_eq!(raw["base64"], XvpPackage::b64_encode(&expected));

        // CompressedImage（ROS1 线格式）：压缩图字节原样给出，format 小写
        let png = [0x89, 0x50, 0x4e, 0x47, 1, 2, 3];
        let mut w = Ros1::new();
        w.u32(7); // header.seq
        w.u32(12);
        w.u32(345);
        w.string("cam");
        w.string("PNG");
        w.u32(png.len() as u32);
        w.0.extend_from_slice(&png);
        let pkg = package_with_blocks(
            "sensor_msgs/msg/CompressedImage",
            "ros1msg",
            "string format\nuint8[] data\n",
            "ros1",
            &[vec![(7, w.0)]],
        );
        let comp: Value = serde_json::from_str(&pkg.image_message(7, T_HI).unwrap()).unwrap();
        assert_eq!(
            (comp["format"].as_str(), comp["pixelEncoding"].as_str()),
            (Some("png"), None)
        );
        assert_eq!(comp["base64"], XvpPackage::b64_encode(&png));
        assert_eq!(comp["size"].as_u64(), Some(png.len() as u64));
    }
}

/// 原生可跑：块二级索引快路径与全扫描回退的语义一致性。
/// golden 包的 state 块走 BlockBuilder 构建（含二级索引），Compression::None。
#[cfg(test)]
mod sec_index_tests {
    use super::*;
    use xv_format::fixtures::golden_package;

    const T0: u64 = 1_700_000_000_000_000_000;

    fn open_golden() -> XvpPackage {
        let g = golden_package();
        let mut pkg = XvpPackage::new(&g.index_bytes).unwrap();
        for (name, data) in &g.files {
            pkg.add_pack(name, data);
        }
        pkg
    }

    #[test]
    fn latest_log_time_matches_scan_semantics() {
        let pkg = open_golden();
        // 通道 12（state 轨）：块1 内 T0+80ms；块2 内 T0+2s/2.04s/2.08s
        // 精确命中
        assert_eq!(
            pkg.latest_log_time(12, (T0 + 80_000_000) as f64),
            (T0 + 80_000_000) as f64
        );
        // 早于全通道首条时，时间查询不可报未来帧，但原始消息保留首条钳制。
        for at in [T0 + 50_000_000, T0 - 1] {
            assert_eq!(pkg.latest_log_time(12, at as f64), -1.);
            assert_eq!(
                pkg.raw_message_bytes(12, at as f64).unwrap(),
                vec![0xA5; 24]
            );
        }
        // 跨块：落在块2 之前的时刻 → 块1 的最后一条（find_block_index 取包含或下一块）
        assert_eq!(
            pkg.latest_log_time(12, (T0 + 1_000_000_000) as f64),
            (T0 + 80_000_000) as f64
        );
        // 块2 中点
        assert_eq!(
            pkg.latest_log_time(12, (T0 + 2_060_000_000) as f64),
            (T0 + 2_040_000_000) as f64
        );
        // t 超出全部消息 → 最后一条
        assert_eq!(
            pkg.latest_log_time(12, (T0 + 9_000_000_000) as f64),
            (T0 + 2_080_000_000) as f64
        );
        assert_eq!(pkg.latest_log_time(12, (T0 + 50_000_000) as f64), -1.);
        assert_eq!(pkg.latest_log_time(65_535, T0 as f64), -1.);
    }

    #[test]
    fn raw_message_bytes_matches_scan() {
        let mut pkg = open_golden();
        // 快路径取数
        let fast = pkg.raw_message_bytes(12, (T0 + 90_000_000) as f64).unwrap();
        assert_eq!(fast, vec![0xA5; 24]);
        // 同 cell 二次查询（cell 缓存命中）
        let again = pkg.raw_message_bytes(12, (T0 + 85_000_000) as f64).unwrap();
        assert_eq!(again, fast);
        // 与 raw_message（base64 包裹路径）一致
        let m = pkg.raw_message(12, (T0 + 90_000_000) as f64).unwrap();
        assert!(m.contains(&format!("\"size\":{}", fast.len())), "{m}");
        // 跨块：块2 的消息（不同长度 0x5A×16）
        let b2 = pkg
            .raw_message_bytes(12, (T0 + 2_050_000_000) as f64)
            .unwrap();
        assert_eq!(b2, vec![0x5A; 16]);
        // cell 缓存确实生效：清空 pack 后已解压的 cell 仍可从缓存取
        pkg.packs.clear();
        let cached = pkg.raw_message_bytes(12, (T0 + 85_000_000) as f64);
        assert!(cached.is_ok(), "已解压 cell 应从缓存返回");
        // 注：错误路径（视频轨/pack 未加载 → JsError）仅 wasm32 可跑。
    }

    #[test]
    fn cell_cache_budget_evicts() {
        // 直接操纵内部状态验证淘汰逻辑（避免构造超大包）
        let pkg = open_golden();
        let key = ("p".to_string(), 0, 0, 0);
        let mut data = std::collections::HashMap::new();
        data.insert(0u32, Rc::new(vec![0u8; 10]));
        data.insert(1u32, Rc::new(vec![0u8; 20]));
        pkg.block_cache.borrow_mut().insert(
            key.clone(),
            CachedBlock {
                cells: vec![],
                payload_start: 0,
                compression: xv_format::types::Compression::None,
                by_channel: std::collections::HashMap::new(),
                cells_decoded: data,
                cells_bytes: 30,
                touch: 7,
            },
        );
        // 预算内：不清空
        pkg.enforce_cell_budget_at(30);
        let (n, bytes) = {
            let cache = pkg.block_cache.borrow();
            let cb = cache.get(&key).expect("块仍在");
            (cb.cells_decoded.len(), cb.cells_bytes)
        };
        assert_eq!((n, bytes), (2, 30));
        // 超预算：整块清空
        pkg.enforce_cell_budget_at(10);
        let (n, bytes) = {
            let cache = pkg.block_cache.borrow();
            let cb = cache.get(&key).expect("块仍在");
            (cb.cells_decoded.len(), cb.cells_bytes)
        };
        assert_eq!((n, bytes), (0, 0));
    }
}

#[cfg(all(test, target_arch = "wasm32"))]
mod tests {
    use super::*;
    use wasm_bindgen_test::*;

    #[wasm_bindgen_test]
    fn golden_package_api() {
        let g = xv_format::fixtures::golden_package();
        let mut pkg = XvpPackage::new(&g.index_bytes).unwrap();
        assert!(pkg.track_count() >= 2);
        assert!(pkg.channel_count() >= 3);
        for (name, data) in &g.files {
            pkg.add_pack(name, data);
        }
        assert!(pkg.has_pack("tracks/track-000-pack-00000.bin"));
        let channels = pkg.channels_json();
        assert!(channels.contains("/camera/front/raw"));
        // 每个通道带消息总数（B4 Topics 侧栏的频率数据）：golden 包所有块都在一个轨上，
        // 总消息数 == 各通道计数里能对上的那份
        let parsed: Vec<serde_json::Value> = serde_json::from_str(&channels).unwrap();
        assert!(parsed.iter().all(|c| c.get("count").is_some()));
        let total: u64 = parsed
            .iter()
            .map(|c| c["count"].as_u64().unwrap_or(0))
            .sum();
        assert_eq!(total, pkg.message_count() as u64);
    }

    #[wasm_bindgen_test]
    fn missing_pack_errors() {
        let g = xv_format::fixtures::golden_package();
        let pkg = XvpPackage::new(&g.index_bytes).unwrap();
        assert!(pkg.video_frame(0, 0).is_err()); // pack 未加载
    }
}

/// PointCloud2（CDR）→ 交错顶点缓冲（f32 xyz + f32 rgba），首 4 字节为点数。
/// 只做最小必要解析：找到 x/y/z 与 rgb/rgba/intensity 字段，跳过其它。
fn xv_wasm_pointcloud2(data: &[u8], framed: bool) -> Result<Vec<u8>, String> {
    if data.len() < 8 {
        return Err("PointCloud2 过短".to_string());
    }
    // CDR 封装头 4 字节 + 对齐
    let le = matches!(data[1], 0x01 | 0x03);
    let mut pos = 4usize;
    let align = |p: &mut usize, n: usize| {
        let r = *p % n;
        if r != 0 {
            *p += n - r;
        }
    };
    let rd_u32 = |b: &[u8], p: &mut usize| -> Result<u32, String> {
        let s = b.get(*p..*p + 4).ok_or_else(|| "越界".to_string())?;
        *p += 4;
        Ok(if le {
            u32::from_le_bytes(s.try_into().unwrap())
        } else {
            u32::from_be_bytes(s.try_into().unwrap())
        })
    };
    // ROS 2 Header has no sequence field.
    let _sec = rd_u32(data, &mut pos)?;
    let _nsec = rd_u32(data, &mut pos)?;
    align(&mut pos, 4);
    let flen = rd_u32(data, &mut pos)? as usize;
    let frame = data
        .get(pos..pos.saturating_add(flen))
        .and_then(|b| b.strip_suffix(&[0]))
        .ok_or("invalid frame id")?;
    pos += flen;
    align(&mut pos, 4);
    let height = rd_u32(data, &mut pos)? as usize;
    let width = rd_u32(data, &mut pos)? as usize;
    // fields
    align(&mut pos, 4);
    let nfields = rd_u32(data, &mut pos)? as usize;
    if nfields > 64 {
        return Err("字段数异常".to_string());
    }
    let mut fx: Option<(usize, u8)> = None;
    let mut fy: Option<(usize, u8)> = None;
    let mut fz: Option<(usize, u8)> = None;
    let mut frgb: Option<(usize, u8, bool)> = None;
    for _ in 0..nfields {
        align(&mut pos, 4);
        let nlen = rd_u32(data, &mut pos)? as usize;
        let name_bytes = data
            .get(pos..pos.saturating_add(nlen))
            .ok_or_else(|| "字段名越界".to_string())?;
        pos += nlen;
        let name = String::from_utf8_lossy(name_bytes)
            .trim_end_matches('\0')
            .to_string();
        align(&mut pos, 4);
        let off = rd_u32(data, &mut pos)? as usize;
        let datatype = *data.get(pos).ok_or_else(|| "越界".to_string())?;
        pos += 1;
        align(&mut pos, 4);
        let _count = rd_u32(data, &mut pos)?;
        match name.as_str() {
            "x" => fx = Some((off, datatype)),
            "y" => fy = Some((off, datatype)),
            "z" => fz = Some((off, datatype)),
            "rgb" | "rgba" => frgb = Some((off, datatype, name == "rgba")),
            _ => {}
        }
    }
    let big = *data.get(pos).ok_or("missing is_bigendian")? != 0;
    pos += 1;
    align(&mut pos, 4);
    let point_step = rd_u32(data, &mut pos)? as usize;
    let row_step = rd_u32(data, &mut pos)? as usize;
    let data_len = rd_u32(data, &mut pos)? as usize;
    let blob = data
        .get(pos..pos.saturating_add(data_len))
        .ok_or_else(|| "点数据越界".to_string())?;
    let (Some((ox, tx)), Some((oy, ty)), Some((oz, tz))) = (fx, fy, fz) else {
        return Err("PointCloud2 缺少 x/y/z 字段".to_string());
    };
    if point_step == 0
        || width.checked_mul(point_step).is_none_or(|n| n > row_step)
        || height.checked_mul(row_step) != Some(blob.len())
    {
        return Err("invalid PointCloud2 dimensions".into());
    }
    for (offset, ty) in [(ox, tx), (oy, ty), (oz, tz)] {
        let len = match ty {
            1 | 2 => 1,
            3 | 4 => 2,
            5..=7 => 4,
            8 => 8,
            _ => return Err("invalid coordinate datatype".into()),
        };
        if offset.checked_add(len).is_none_or(|n| n > point_step) {
            return Err("invalid coordinate offset".into());
        }
    }
    let count = height * width;
    let samples = count.min(2_000_000);
    let read_f = |b: &[u8], off: usize, ty: u8| -> f32 {
        macro_rules! read {
            ($ty:ty) => {{
                let a = b[off..off + std::mem::size_of::<$ty>()].try_into().unwrap();
                if big {
                    <$ty>::from_be_bytes(a)
                } else {
                    <$ty>::from_le_bytes(a)
                }
            }};
        }
        match ty {
            1 => b[off] as i8 as f32,
            2 => b[off] as f32,
            3 => read!(i16) as f32,
            4 => read!(u16) as f32,
            5 => read!(i32) as f32,
            6 => read!(u32) as f32,
            7 => read!(f32),
            8 => read!(f64) as f32,
            _ => unreachable!(),
        }
    };
    let mut out = Vec::with_capacity(4 + samples * 28 + if framed { frame.len() } else { 0 });
    out.extend([0u8; 4]);
    for sample in 0..samples {
        let i = (sample as u64 * count as u64 / samples as u64) as usize;
        let off = (i / width) * row_step + (i % width) * point_step;
        let b = &blob[off..off + point_step];
        let x = read_f(b, ox, tx);
        let y = read_f(b, oy, ty);
        let z = read_f(b, oz, tz);
        if !x.is_finite() || !y.is_finite() || !z.is_finite() {
            continue;
        }
        let (r, g, bl, a) = match frgb {
            Some((o, 5..=7, alpha)) if o.checked_add(4).is_some_and(|n| n <= point_step) => {
                let mut v: [u8; 4] = b[o..o + 4].try_into().unwrap();
                if big {
                    v.reverse()
                }
                (
                    v[2] as f32 / 255.,
                    v[1] as f32 / 255.,
                    v[0] as f32 / 255.,
                    if alpha { v[3] as f32 / 255. } else { 1. },
                )
            }
            _ => (0.4, 0.7, 1., 1.),
        };
        for v in [x, y, z, r, g, bl, a] {
            out.extend(v.to_le_bytes());
        }
    }
    let valid = ((out.len() - 4) / 28) as u32;
    out[..4].copy_from_slice(&valid.to_le_bytes());
    if framed {
        out.extend(frame)
    }
    Ok(out)
}

#[cfg(test)]
mod pc2_tests {
    use super::xv_wasm_pointcloud2;

    /// 按 CDR 对齐规则构造 PointCloud2 消息。
    struct W {
        buf: Vec<u8>,
    }
    impl W {
        fn new() -> Self {
            Self {
                buf: vec![0x00, 0x01, 0x00, 0x00],
            }
        }
        fn align(&mut self, n: usize) {
            while !self.buf.len().is_multiple_of(n) {
                self.buf.push(0);
            }
        }
        fn u32(&mut self, v: u32) {
            self.align(4);
            self.buf.extend(v.to_le_bytes());
        }
        fn u8(&mut self, v: u8) {
            self.buf.push(v);
        }
        fn string(&mut self, s: &str) {
            self.u32((s.len() + 1) as u32);
            self.buf.extend(s.as_bytes());
            self.buf.push(0);
        }
    }

    #[test]
    fn pointcloud2_binary_passthrough() {
        let n = 3usize;
        let step = 16usize;
        // 点数据：x,y,z (f32) + rgb (u32, 字节序 b,g,r,a)
        let pts: [(f32, f32, f32, [u8; 4]); 3] = [
            (1.0, 2.0, 3.0, [0, 0, 255, 255]),
            (4.0, 5.0, 6.0, [0, 255, 0, 255]),
            (7.0, 8.0, 9.0, [255, 0, 0, 255]),
        ];
        let mut blob = Vec::new();
        for (x, y, z, rgb) in pts {
            blob.extend(x.to_le_bytes());
            blob.extend(y.to_le_bytes());
            blob.extend(z.to_le_bytes());
            blob.extend(rgb);
        }

        let mut w = W::new();
        w.u32(0); // sec
        w.u32(0); // nsec
        w.string("lidar");
        w.u32(1); // height
        w.u32(n as u32); // width
        w.align(4);
        w.u32(4); // nfields
        for (name, off, ty) in [("x", 0u32, 7u8), ("y", 4, 7), ("z", 8, 7), ("rgb", 12, 6)] {
            w.align(4);
            w.string(name);
            w.u32(off);
            w.u8(ty);
            w.u32(1); // count
        }
        w.u8(0);
        w.u32(step as u32);
        w.u32((step * n) as u32);
        w.u32(blob.len() as u32);
        w.buf.extend(&blob);

        let out = xv_wasm_pointcloud2(&w.buf, false).expect("应解析成功");
        let count = u32::from_le_bytes(out[0..4].try_into().unwrap()) as usize;
        assert_eq!(count, n);
        assert!(xv_wasm_pointcloud2(&w.buf, true)
            .unwrap()
            .ends_with(b"lidar"));
        assert_eq!(out.len(), 4 + n * 28);

        // 校验第 0 点：位置 + 颜色（字节序 b,g,r,a → 蓝=1,红=0）
        let f = |i: usize| f32::from_le_bytes(out[4 + i * 4..8 + i * 4].try_into().unwrap());
        assert_eq!((f(0), f(1), f(2)), (1.0, 2.0, 3.0));
        assert!((f(3) - 1.0).abs() < 1e-6, "r 应为 1（字节序 b,g,r,a）");
        assert!((f(4) - 0.0).abs() < 1e-6, "g 应为 0");
        assert!((f(5) - 0.0).abs() < 1e-6, "b 应为 0");
        assert!((f(6) - 1.0).abs() < 1e-6, "a 应为 1");

        // 第 2 点（每点 7 个 f32）
        let o = 2 * 7;
        assert_eq!((f(o), f(o + 1), f(o + 2)), (7.0, 8.0, 9.0));
    }

    #[test]
    fn missing_xyz_errors() {
        let mut w = W::new();
        w.u32(0);
        w.u32(0);
        w.string("f");
        w.u32(1);
        w.u32(1);
        w.align(4);
        w.u32(1); // 只有 1 个字段（x）
        w.align(4);
        w.string("x");
        w.u32(0);
        w.u8(7);
        w.u32(1);
        w.u8(0);
        w.u32(4);
        w.u32(4);
        w.u32(4);
        w.buf.extend([0u8; 4]);
        assert!(xv_wasm_pointcloud2(&w.buf, false).is_err());
    }

    #[test]
    fn truncated_never_panics() {
        let mut w = W::new();
        w.u32(0);
        w.u32(0);
        w.string("f");
        w.u32(1);
        w.u32(1);
        w.align(4);
        w.u32(3);
        for (name, off) in [("x", 0u32), ("y", 4), ("z", 8)] {
            w.align(4);
            w.string(name);
            w.u32(off);
            w.u8(7);
            w.u32(1);
        }
        w.u8(0);
        w.u32(12);
        w.u32(12);
        w.u32(12);
        w.buf.extend([0u8; 12]);
        assert_eq!(xv_wasm_pointcloud2(&w.buf, false).unwrap().len(), 32);
        for cut in 0..w.buf.len() {
            let _ = xv_wasm_pointcloud2(&w.buf[..cut], false);
        }
    }
}

#[cfg(test)]
mod live_tests {
    use super::*;
    use xv_format::index::BlockRecord;
    use xv_format::stream_index::{IndexDelta, StreamIndexWriter};
    use xv_format::types::Compression;

    fn blk(track: u32, off: u64) -> BlockRecord {
        BlockRecord {
            track_id: track,
            pack_path_id: 0,
            pack_offset: off,
            block_length: 96,
            start_time_ns: off * 10,
            end_time_ns: off * 10 + 100,
            message_count: 1,
            uncompressed_size: 100,
            stored_size: 96,
            compression: Compression::None,
            flags: 0,
            crc32: 0,
        }
    }

    #[test]
    fn live_apply_delta_and_block() {
        let mut pkg = XvpPackage::new_live();
        assert_eq!(pkg.channel_count(), 0);

        let mut w = StreamIndexWriter::new();
        w.append(&IndexDelta::Schema {
            schema_id: 1,
            name: "test/Msg".into(),
            encoding: "json".into(),
            data: b"{}".to_vec(),
        });
        w.append(&IndexDelta::Channel {
            channel_id: 7,
            topic: "/live".into(),
            message_encoding: "json".into(),
            schema_id: 1,
            track_id: 0,
        });
        w.append(&IndexDelta::Track {
            track_id: 0,
            kind: xv_format::TrackKind::State,
        });
        w.append(&IndexDelta::File {
            path: "tracks/t0.bin".into(),
        });
        w.append(&IndexDelta::Block(blk(0, 0)));
        w.append(&IndexDelta::Time {
            start_ns: 0,
            end_ns: 100,
        });

        let r = pkg.apply_index_delta(w.as_bytes()).unwrap();
        assert!(r.contains("\"applied\":6"), "{r}");
        assert_eq!(pkg.channel_count(), 1);
        assert_eq!(pkg.track_count(), 1);
        assert!(pkg.live_stats_json().contains("\"blocks\":1"));

        // 重复应用同一批 delta：不应重复插入块
        pkg.apply_index_delta(w.as_bytes()).unwrap();
        assert!(pkg.live_stats_json().contains("\"blocks\":1"));

        // 写入块字节
        pkg.add_block("tracks/t0.bin", 0.0, &[1u8; 96]);
        assert!(pkg.has_pack("tracks/t0.bin"));

        // GC：丢弃 end_time < 150 的块（块 end=100）
        let dropped = pkg.gc_blocks_before(150.0);
        assert_eq!(dropped, 1);
        assert!(pkg.live_stats_json().contains("\"blocks\":0"));
    }

    #[cfg(target_arch = "wasm32")]
    #[test]
    fn live_bad_index_errors() {
        let mut pkg = XvpPackage::new_live();
        assert!(pkg.apply_index_delta(b"garbage").is_err());
    }

    #[test]
    fn add_block_with_gap_fills_zeros() {
        let mut pkg = XvpPackage::new_live();
        pkg.add_block("p", 10.0, &[7u8; 4]);
        assert!(pkg.has_pack("p"));
        pkg.add_block("p", 0.0, &[1u8; 10]);
        assert!(pkg.has_pack("p"));
    }
}
#[cfg(test)]
mod sparse_pack_tests {
    use super::*;

    #[test]
    fn sparse_pack_reads_gop_after_page_load() {
        let g = xv_format::fixtures::golden_package();
        let mut pkg = XvpPackage::new(&g.index_bytes).unwrap();
        for (name, data) in &g.files {
            pkg.add_pack(name, data);
        }
        // 先用稠密读出第 0 帧作为基准
        let baseline = pkg.video_frame(0, 0).expect("稠密读帧");
        let loc: serde_json::Value = serde_json::from_str(&pkg.gop_range_for_frame(0)).unwrap();
        let path = loc["path"].as_str().unwrap().to_string();
        let offset = loc["offset"].as_u64().unwrap();
        let length = loc["length"].as_u64().unwrap();

        // 转稀疏：先移除稠密数据（构造一个全新的稀疏实例来对照）
        let mut sparse = XvpPackage::new(&g.index_bytes).unwrap();
        let page_size = 4096.0;
        sparse.declare_pack(&path, 1_000_000.0, page_size);
        // 未装载页：missing_pages 列出覆盖区间；video_frame 报"未装载"
        let missing = sparse.missing_pages(&path, offset as f64, length as f64);
        assert!(!missing.is_empty());
        // 缺页时读不到（不能走 video_frame 的 Err 路径——JsError::new 在原生目标会 panic）
        assert!(sparse
            .read_pack_range(&path, offset, length as usize)
            .is_none());

        // 用整包数据切片装载覆盖页 → 读取与稠密一致
        let full = g
            .files
            .iter()
            .find(|(k, _)| k == &path)
            .map(|(_, v)| v)
            .expect("fixture pack data");
        let first: Vec<u32> = serde_json::from_str(&missing).unwrap();
        let first_page = *first.first().unwrap() as usize;
        let last_page = *first.last().unwrap() as usize;
        let from = first_page * 4096;
        let to = ((last_page + 1) * 4096).min(full.len());
        let _ = sparse.add_pack_pages(&path, first_page as f64, &full[from..to]);
        assert!(sparse
            .read_pack_range(&path, offset, length as usize)
            .is_some());
        let got = sparse.video_frame(0, 0).expect("稀疏读帧");
        assert_eq!(got, baseline);
        // 常驻内存只记页（远小于整包）
        let resident = sparse.pack_resident_bytes(&path);
        assert!(resident > 0.0 && resident < full.len() as f64 + 4096.0);
    }
}

#[cfg(test)]
mod bundle_dir_tests {
    use super::*;

    #[test]
    fn bundle_dir_lists_entries() {
        let mut w = xv_bundle::BundleWriter::new();
        w.add("index.bin", &[1, 2, 3, 4]).unwrap();
        w.add("tracks/a.bin", &[5, 6]).unwrap();
        let bytes = w.finish().unwrap();
        let dir = bundle_dir(&bytes).unwrap();
        assert!(
            dir.contains("\"name\":\"index.bin\"") && dir.contains("\"len\":4"),
            "{}",
            dir
        );
        assert!(dir.contains("\"name\":\"tracks/a.bin\""), "{}", dir);
    }

    /// 远程打开的真实口径：只取文件末尾 64KiB，条目数据远比它大。回归：解析器曾把 EOCD 里的
    /// 绝对偏移当成切片下标，超过首个尾部窗口的单文件包一律「central directory exceeds EOCD position」。
    #[test]
    fn bundle_dir_parses_a_tail_slice() {
        let mut w = xv_bundle::BundleWriter::new();
        w.add("index.bin", &[1, 2, 3, 4]).unwrap();
        w.add("tracks/a.bin", &vec![0x5a; 300 * 1024]).unwrap();
        w.add("manifest.json", br#"{"format_version":2}"#).unwrap();
        let bytes = w.finish().unwrap();
        let tail = &bytes[bytes.len() - 64 * 1024..];
        assert_eq!(tail.len(), 64 * 1024, "样本要大到尾部切片确实只是尾部");
        let dir = bundle_dir(tail).unwrap();
        // 偏移是文件内的绝对值：前一个条目的本地头 + 数据，再加本条目的本地头与名字
        assert!(
            dir.contains(r#"{"name":"index.bin","offset":39,"len":4}"#),
            "{}",
            dir
        );
        assert!(
            dir.contains(r#"{"name":"tracks/a.bin","offset":85,"len":307200}"#),
            "{}",
            dir
        );
        assert!(
            dir.contains(r#"{"name":"manifest.json","offset":307328,"len":20}"#),
            "{}",
            dir
        );
        // 与整文件传入的结果一致
        assert_eq!(dir, bundle_dir(&bytes).unwrap());
        // 尾部装不下中央目录：明确报错，调用方据此加大窗口
        //（负路径走底层解析器：JsError 在原生目标上既不能格式化也不能构造）
        let err = xv_bundle::parse_central_dir_tail(&bytes[bytes.len() - 40..]).unwrap_err();
        assert!(
            err.to_string().contains("central directory not in tail"),
            "{err}"
        );
    }
}

/// 稀疏页滑动窗口回收 + GOP 对数级查找。回归背景：1 小时的录制（每轨上千个 GOP、两万多帧）上
/// 视频完全出不来——GOP 查找是平方级、缓冲覆盖条对每一帧各查一次（worker 被占满）、稀疏页只增不减。
#[cfg(test)]
mod sliding_window_tests {
    use super::*;
    use xv_format::index::{BlockRecord, FrameRecord, GopRecord, PackageIndex, TrackRecord};
    use xv_format::{Compression, TrackKind, FRAME_FLAG_KEYFRAME};

    const PAGE: u64 = 4096;
    const GOP_NS: u64 = 2_000_000_000;
    const FRAME_NS: u64 = 100_000_000;
    const FRAMES_PER_GOP: usize = 2;
    const T0: u64 = 1_000_000_000;

    /// 合成索引：n_tracks 条视频轨，各自一个 pack "t{track_id}.bin"；每轨 gops 个 GOP、每 GOP 2 帧；
    /// 第 g 个 GOP 位于 pack 的 g*PAGE 处、长 PAGE-96（正好一页）。
    fn synth_index(n_tracks: usize, gops: usize) -> Vec<u8> {
        let mut idx = PackageIndex {
            start_time_ns: T0,
            end_time_ns: T0 + gops as u64 * GOP_NS,
            ..Default::default()
        };
        for t in 0..n_tracks {
            let track_id = 3 + t as u32;
            idx.file_paths.push(format!("t{track_id}.bin"));
            let path_id = (idx.file_paths.len() - 1) as u64;
            let block_first = idx.blocks.len() as u32;
            idx.blocks.push(BlockRecord {
                track_id,
                pack_path_id: path_id,
                pack_offset: 0,
                block_length: gops as u64 * PAGE,
                start_time_ns: T0,
                end_time_ns: idx.end_time_ns,
                message_count: (gops * FRAMES_PER_GOP) as u64,
                uncompressed_size: 0,
                stored_size: gops as u64 * PAGE,
                compression: Compression::None,
                flags: 0,
                crc32: 0,
            });
            let gop_first = idx.gops.len() as u32;
            let frame_first = idx.frames.len() as u64;
            for g in 0..gops {
                let start_pts = T0 + g as u64 * GOP_NS;
                idx.gops.push(GopRecord {
                    start_pts_ns: start_pts,
                    frame_count: FRAMES_PER_GOP as u64,
                    pack_path_id: path_id,
                    pack_offset: g as u64 * PAGE,
                    byte_length: PAGE - 96,
                });
                for k in 0..FRAMES_PER_GOP {
                    idx.frames.push(FrameRecord {
                        pts_ns: start_pts + k as u64 * FRAME_NS,
                        dts_ns: start_pts + k as u64 * FRAME_NS,
                        byte_offset: k as u64 * 100,
                        byte_length: 90,
                        flags: if k == 0 { FRAME_FLAG_KEYFRAME } else { 0 },
                    });
                }
            }
            idx.tracks.push(TrackRecord {
                track_id,
                kind: TrackKind::Video,
                channel_ids: vec![],
                block_first,
                block_count: 1,
                gop_first,
                gop_count: gops as u32,
                frame_first,
                frame_count: (gops * FRAMES_PER_GOP) as u64,
                block_target_ms: 500,
                declared_bitrate: 0,
                gop_ns: GOP_NS,
                codec: "hevc".into(),
                codec_config: String::new(),
                extradata: vec![],
                dict_id: 0,
            });
        }
        idx.encode().expect("合成索引编码")
    }

    fn page_bytes(page: u32) -> Vec<u8> {
        vec![(page % 251) as u8; PAGE as usize]
    }
    fn pages(first: u32, n: u32) -> Vec<u8> {
        let mut v = Vec::new();
        for p in first..first + n {
            v.extend(page_bytes(p));
        }
        v
    }
    fn gop_present(pkg: &XvpPackage, path: &str, g: usize) -> bool {
        pkg.read_pack_range(path, g as u64 * PAGE, (PAGE - 96) as usize)
            .is_some()
    }
    fn stats(pkg: &XvpPackage) -> serde_json::Value {
        serde_json::from_str(&pkg.sparse_budget_stats()).unwrap()
    }

    #[test]
    fn gop_lookup_matches_naive_definition_for_every_frame() {
        let gops = 400;
        let bytes = synth_index(2, gops);
        let pkg = XvpPackage::new(&bytes).unwrap();
        for t in 0..2 {
            let track_first = t * gops * FRAMES_PER_GOP;
            for g in 0..gops {
                for k in 0..FRAMES_PER_GOP {
                    let f = track_first + g * FRAMES_PER_GOP + k;
                    assert_eq!(
                        pkg.gop_first_frame(f),
                        track_first + g * FRAMES_PER_GOP,
                        "帧 {f}"
                    );
                    let loc: serde_json::Value =
                        serde_json::from_str(&pkg.gop_range_for_frame(f)).unwrap();
                    assert_eq!(loc["path"], format!("t{}.bin", 3 + t));
                    assert_eq!(loc["offset"], g as u64 * PAGE);
                    assert_eq!(loc["length"], PAGE - 96);
                }
            }
        }
        // 不属于任何 GOP 的帧：首帧查询原样返回，位置为空
        assert_eq!(pkg.gop_first_frame(usize::MAX), usize::MAX);
        assert_eq!(
            pkg.gop_range_for_frame(999_999),
            r#"{"path":"","offset":0,"length":0}"#
        );
    }

    #[test]
    fn peeking_at_a_keyframe_does_not_move_the_head_or_queue_missing_pages() {
        let mut pkg = XvpPackage::new(&synth_index(1, 5)).unwrap();
        pkg.set_block_lazy(true);
        pkg.note_playhead(0);
        assert!(pkg.peek_video_keyframe(2).is_none());
        pkg.declare_pack("t3.bin", 5.0 * PAGE as f64, PAGE as f64);
        assert!(pkg.peek_video_keyframe(2).is_none());
        assert!(pkg.peek_video_delta(3, 90).is_none());
        pkg.add_pack_pages("t3.bin", 1.0, &pages(1, 1));
        let access = || {
            pkg.packs["t3.bin"].sparse.as_ref().unwrap().pages[&1]
                .last_access
                .get()
        };
        let before = access();
        assert_eq!(pkg.peek_video_keyframe(2).unwrap(), page_bytes(1)[..90]);
        assert!(pkg.peek_video_delta(2, 90).is_none());
        assert!(pkg.peek_video_delta(3, 89).is_none());
        assert_eq!(
            pkg.peek_video_delta(3, 90).unwrap(),
            page_bytes(1)[100..190]
        );
        assert!(pkg.peek_video_delta(100, 90).is_none());
        assert_eq!(access(), before);
        assert!(pkg.peek_video_keyframe(3).is_none());
        assert!(pkg.peek_video_keyframe(100).is_none());
        assert_eq!(pkg.playheads.borrow()[&3], 0);
        assert_eq!(pkg.take_faults_json(), "[]");
    }

    #[test]
    fn window_pages_are_protected_and_the_rest_is_evicted() {
        let gops = 12;
        let mut pkg = XvpPackage::new(&synth_index(1, gops)).unwrap();
        pkg.declare_pack("t3.bin", gops as f64 * PAGE as f64, PAGE as f64);
        pkg.sparse_budget = 6 * PAGE as usize; // 6 页

        // 播放头在第 6 号 GOP（帧 12）：窗口 = [6-4, 6+2] = GOP 2..8
        pkg.note_playhead(12);
        pkg.add_pack_pages("t3.bin", 2.0, &pages(2, 7));
        // 7 页 > 预算 6 页，但全在窗口内 → 一页不回收
        assert_eq!(pkg.sparse_bytes, 7 * PAGE as usize);
        assert_eq!(pkg.pack_resident_bytes("t3.bin"), 7.0 * PAGE as f64);

        // 写入窗口外的 GOP 0,1：本次写入的页受保护 → 这一轮不回收
        pkg.add_pack_pages("t3.bin", 0.0, &pages(0, 2));
        assert_eq!(pkg.sparse_bytes, 9 * PAGE as usize);

        // 再写入 GOP 9..11：0,1 不再受保护且在窗口外 → 回收（回收到 75% = 4 页为止，但窗口内 10 页受保护）
        pkg.add_pack_pages("t3.bin", 9.0, &pages(9, 3));
        assert!(!gop_present(&pkg, "t3.bin", 0));
        assert!(!gop_present(&pkg, "t3.bin", 1));
        for g in 2..=11 {
            assert!(gop_present(&pkg, "t3.bin", g), "GOP {g} 应仍在");
        }
        assert_eq!(stats(&pkg)["evictedPages"], 2);
        assert_eq!(stats(&pkg)["used"], 10 * PAGE);

        // 播放头移到末尾（帧 22 = GOP 11）：窗口 = GOP 7..11；重新写入 0,1 → 回收离新窗口最远的 2..6
        pkg.note_playhead(22);
        pkg.add_pack_pages("t3.bin", 0.0, &pages(0, 2));
        for g in 2..=6 {
            assert!(!gop_present(&pkg, "t3.bin", g), "GOP {g} 应已回收");
        }
        for g in [0, 1, 7, 8, 9, 10, 11] {
            assert!(gop_present(&pkg, "t3.bin", g), "GOP {g} 应仍在");
        }
        assert_eq!(stats(&pkg)["evictedPages"], 7);
        assert_eq!(stats(&pkg)["used"], 7 * PAGE);
        assert_eq!(pkg.pack_resident_bytes("t3.bin"), 7.0 * PAGE as f64);
    }

    #[test]
    fn pages_of_tracks_not_playing_are_evicted_first() {
        let gops = 8;
        let mut pkg = XvpPackage::new(&synth_index(2, gops)).unwrap();
        for p in ["t3.bin", "t4.bin"] {
            pkg.declare_pack(p, gops as f64 * PAGE as f64, PAGE as f64);
        }
        pkg.sparse_budget = 5 * PAGE as usize;
        pkg.note_playhead(0); // 只播轨 3：窗口 = GOP 0..2
        pkg.add_pack_pages("t4.bin", 0.0, &pages(0, 3));
        pkg.add_pack_pages("t3.bin", 0.0, &pages(0, 3));
        // 超出预算：没在播的轨 4 的页全部回收，在播的轨 3 的窗口一页不动
        assert_eq!(pkg.sparse_bytes, 3 * PAGE as usize);
        for p in 0..3 {
            assert!(
                pkg.read_pack_range("t4.bin", p as u64 * PAGE, 16).is_none(),
                "轨 4 的页 {p} 应已回收"
            );
            assert!(
                pkg.read_pack_range("t3.bin", p as u64 * PAGE, 16).is_some(),
                "轨 3 的页 {p} 应仍在"
            );
        }
    }

    #[test]
    fn set_sparse_budget_evicts_down_to_the_new_budget() {
        let gops = 10;
        let mut pkg = XvpPackage::new(&synth_index(1, gops)).unwrap();
        pkg.declare_pack("t3.bin", gops as f64 * PAGE as f64, PAGE as f64);
        pkg.note_playhead(0);
        pkg.add_pack_pages("t3.bin", 0.0, &pages(0, 10)); // 默认预算 256 MiB：不回收
        assert_eq!(pkg.sparse_bytes, 10 * PAGE as usize);
        // 公开接口有 1 MiB 下限，几页的小预算要在内部设，才能验证回收本身
        pkg.sparse_budget = 5 * PAGE as usize;
        pkg.gc_sparse_pages(None);
        // 回收到 75%（3 页）为止，但 GOP 0..2 的窗口受保护：恰好 3 页
        assert_eq!(pkg.sparse_bytes, 3 * PAGE as usize);
        assert_eq!(stats(&pkg)["evictedPages"], 7);
        for g in 3..10 {
            assert!(!gop_present(&pkg, "t3.bin", g), "GOP {g} 应已回收");
        }
        // 公开接口：低于下限的预算被抬到 1 MiB，不会误回收
        pkg.set_sparse_budget(1.0);
        assert_eq!(pkg.sparse_budget, SPARSE_BUDGET_MIN);
        pkg.set_sparse_budget(-5.0);
        assert_eq!(pkg.sparse_budget, SPARSE_BUDGET_MIN);
        assert_eq!(pkg.sparse_bytes, 3 * PAGE as usize);
    }

    #[test]
    fn dense_accounting_ignores_sparse_pages() {
        let mut pkg = XvpPackage::new(&synth_index(1, 4)).unwrap();
        let before: serde_json::Value = serde_json::from_str(&pkg.pack_budget_stats()).unwrap();
        assert_eq!(before["used"], 0);
        pkg.declare_pack("t3.bin", 4.0 * PAGE as f64, PAGE as f64);
        pkg.add_pack_pages("t3.bin", 0.0, &page_bytes(0));
        let after: serde_json::Value = serde_json::from_str(&pkg.pack_budget_stats()).unwrap();
        assert_eq!(after["used"], 0, "稀疏页不计入稠密 pack 预算");
        pkg.add_pack("dense.bin", &[7u8; 1000]);
        let after: serde_json::Value = serde_json::from_str(&pkg.pack_budget_stats()).unwrap();
        assert_eq!(after["used"], 1000);
    }

    #[test]
    fn covered_spans_follow_loaded_gops() {
        let gops = 6;
        let mut pkg = XvpPackage::new(&synth_index(1, gops)).unwrap();
        assert_eq!(pkg.covered_spans_json(3), "[]", "未声明稀疏：无覆盖");
        pkg.declare_pack("t3.bin", gops as f64 * PAGE as f64, PAGE as f64);
        pkg.add_pack_pages("t3.bin", 0.0, &pages(0, 3));
        pkg.add_pack_pages("t3.bin", 4.0, &page_bytes(4));
        // GOP 0..2 连成一段；GOP 4 单独一段（段尾 = 下一个 GOP 的起点）
        assert_eq!(
            pkg.covered_spans_json(3),
            format!(
                "[[{T0},{}],[{},{}]]",
                T0 + 3 * GOP_NS,
                T0 + 4 * GOP_NS,
                T0 + 5 * GOP_NS
            )
        );
        // 补上 GOP 5：后两段合并；末个 GOP 的段尾 = 末帧 pts（起点 + 一帧）+ 一帧间隔
        pkg.add_pack_pages("t3.bin", 5.0, &page_bytes(5));
        assert_eq!(
            pkg.covered_spans_json(3),
            format!(
                "[[{T0},{}],[{},{}]]",
                T0 + 3 * GOP_NS,
                T0 + 4 * GOP_NS,
                T0 + 5 * GOP_NS + 2 * FRAME_NS
            )
        );
        // 回收后覆盖随之缩短：预算 2 页 → 窗口 GOP 0..2 受保护，4 与 5 被回收
        pkg.note_playhead(0);
        pkg.sparse_budget = 2 * PAGE as usize;
        pkg.gc_sparse_pages(None);
        assert_eq!(
            pkg.covered_spans_json(3),
            format!("[[{T0},{}]]", T0 + 3 * GOP_NS)
        );
        assert_eq!(pkg.covered_spans_json(99), "[]", "不存在的轨");
    }

    /// 合成索引：一条普通消息轨（track_id 9，Midrate），blocks 个块；第 i 块位于 pack "m9.bin"
    /// 的 i*PAGE 处、长 PAGE-96（正好一页）。
    fn synth_block_index(blocks: usize) -> Vec<u8> {
        synth_block_index_len(blocks, PAGE - 96)
    }

    /// 同上，块长由 block_len 给定（相邻块之间留到页边界：小块一块一页，大块互不重叠）。
    fn synth_block_index_len(blocks: usize, block_len: u64) -> Vec<u8> {
        let stride = block_len.div_ceil(PAGE) * PAGE;
        let mut idx = PackageIndex {
            start_time_ns: T0,
            end_time_ns: T0 + blocks as u64 * 100_000_000,
            ..PackageIndex::default()
        };
        idx.file_paths.push("m9.bin".into());
        let path_id = 0;
        let block_first = idx.blocks.len() as u32;
        for i in 0..blocks {
            idx.blocks.push(BlockRecord {
                track_id: 9,
                pack_path_id: path_id,
                pack_offset: i as u64 * stride,
                block_length: block_len,
                start_time_ns: T0 + i as u64 * 100_000_000,
                end_time_ns: T0 + (i + 1) as u64 * 100_000_000,
                message_count: 3,
                uncompressed_size: 0,
                stored_size: block_len,
                compression: Compression::None,
                flags: 0,
                crc32: 0,
            });
        }
        idx.tracks.push(TrackRecord {
            track_id: 9,
            kind: TrackKind::Midrate,
            channel_ids: vec![7],
            block_first,
            block_count: blocks as u32,
            gop_first: 0,
            gop_count: 0,
            frame_first: 0,
            frame_count: 0,
            block_target_ms: 100,
            declared_bitrate: 0,
            gop_ns: 0,
            codec: String::new(),
            codec_config: String::new(),
            extradata: vec![],
            dict_id: 0,
        });
        idx.encode().expect("合成索引编码")
    }

    fn faults(pkg: &XvpPackage) -> Vec<(String, u64, u64)> {
        serde_json::from_str(&pkg.take_faults_json()).unwrap()
    }

    #[test]
    fn missing_pages_are_recorded_as_faults() {
        let gops = 8;
        let mut pkg = XvpPackage::new(&synth_index(1, gops)).unwrap();
        pkg.declare_pack("t3.bin", gops as f64 * PAGE as f64, PAGE as f64);
        // 读 GOP 3（页 3）：缺页 → None，并登记 (pack, 偏移, 长度)
        assert!(pkg
            .read_pack_range("t3.bin", 3 * PAGE, (PAGE - 96) as usize)
            .is_none());
        assert_eq!(
            pkg.take_faults_json(),
            format!("[[\"t3.bin\",{},{}]]", 3 * PAGE, PAGE - 96)
        );
        assert_eq!(pkg.take_faults_json(), "[]", "取走即清");

        // 同一区间重复读只记一次；不同偏移各记一次（按登记顺序）
        assert!(pkg.read_pack_range("t3.bin", 3 * PAGE, 100).is_none());
        assert!(pkg.read_pack_range("t3.bin", 3 * PAGE, 100).is_none());
        assert!(pkg.read_pack_range("t3.bin", 5 * PAGE + 10, 100).is_none());
        assert_eq!(
            faults(&pkg),
            vec![
                ("t3.bin".into(), 3 * PAGE, 100),
                ("t3.bin".into(), 5 * PAGE + 10, 100)
            ]
        );

        // 取回后可读，且不再登记
        pkg.add_pack_pages("t3.bin", 3.0, &pages(3, 1));
        assert_eq!(
            pkg.read_pack_range("t3.bin", 3 * PAGE, 100).unwrap(),
            vec![3u8; 100]
        );
        assert_eq!(pkg.take_faults_json(), "[]");

        // 越界读取不是缺页：不登记（页号算出来是缺的，但那一段根本不在文件里）
        assert!(pkg
            .read_pack_range("t3.bin", gops as u64 * PAGE - 10, 100)
            .is_none());
        assert!(pkg
            .read_pack_range("t3.bin", gops as u64 * PAGE + PAGE, 16)
            .is_none());
        assert_eq!(pkg.take_faults_json(), "[]");

        // 取走过又被回收的页再读：重新登记（去重集合随取走一起清空）
        pkg.sparse_budget = 1;
        pkg.gc_sparse_pages(None);
        assert!(pkg.read_pack_range("t3.bin", 3 * PAGE, 100).is_none());
        assert_eq!(faults(&pkg), vec![("t3.bin".into(), 3 * PAGE, 100)]);
    }

    #[test]
    fn whole_pack_bytes_turn_a_sparse_pack_dense() {
        // 服务器不支持 Range：调用方整包回退。稀疏 pack 要真的变稠密（此前 add_pack 直接丢弃，回退从未生效）
        let gops = 6;
        let mut pkg = XvpPackage::new(&synth_index(1, gops)).unwrap();
        pkg.declare_pack("t3.bin", gops as f64 * PAGE as f64, PAGE as f64);
        pkg.add_pack_pages("t3.bin", 1.0, &pages(1, 2));
        assert_eq!(pkg.sparse_bytes, 2 * PAGE as usize);
        let whole = pages(0, gops as u32);
        pkg.add_pack("t3.bin", &whole);
        assert_eq!(pkg.sparse_bytes, 0, "稀疏页记账冲销");
        let st = stats(&pkg);
        assert_eq!(
            (st["used"].as_u64(), st["budget"].as_u64()),
            (Some(0), Some(pkg.sparse_budget as u64))
        );
        assert_eq!(
            pkg.sparse_pack_info("t3.bin"),
            r#"{"totalLen":0,"pageSize":0}"#,
            "已是稠密"
        );
        for g in 0..gops {
            assert!(gop_present(&pkg, "t3.bin", g), "GOP {g} 应可读");
        }
        assert_eq!(
            pkg.missing_pages("t3.bin", 0.0, gops as f64 * PAGE as f64),
            "[]"
        );
        // 稠密之后再补整包：替换
        pkg.add_pack("t3.bin", &whole);
        assert_eq!(pkg.pack_resident_bytes("t3.bin"), gops as f64 * PAGE as f64);
    }

    #[test]
    fn undeclared_packs_fault_only_when_block_lazy_is_on() {
        let mut pkg = XvpPackage::new(&synth_index(1, 4)).unwrap();
        // 稠密模式：打开初期 pack 还没装是常态，不登记（免得白白攒着）
        assert!(pkg.read_pack_range("t3.bin", PAGE, 16).is_none());
        assert_eq!(pkg.take_faults_json(), "[]");
        // 按块懒加载：未声明也算缺页——调用方先声明、再按页取回
        pkg.set_block_lazy(true);
        assert!(pkg.read_pack_range("t3.bin", PAGE, 16).is_none());
        assert_eq!(faults(&pkg), vec![("t3.bin".into(), PAGE, 16)]);
        pkg.read_pack_range("t3.bin", 2 * PAGE, 16);
        // 关掉：未取走的登记清空
        pkg.set_block_lazy(false);
        assert_eq!(pkg.take_faults_json(), "[]");
        assert!(pkg.read_pack_range("t3.bin", PAGE, 16).is_none());
        assert_eq!(pkg.take_faults_json(), "[]");
    }

    #[test]
    fn probe_batch_registers_preceding_blocks() {
        let n = 40;
        let mut pkg = XvpPackage::new(&synth_block_index(n)).unwrap();
        pkg.declare_pack("m9.bin", n as f64 * PAGE as f64, PAGE as f64);
        // 第 30 块缺数据：本块由 read_pack_range 登记；同轨前面最多 16 块由批量登记补上（从近到远）
        assert!(pkg
            .read_pack_range("m9.bin", 30 * PAGE, (PAGE - 96) as usize)
            .is_none());
        pkg.note_probe_faults(0, 30);
        let got = faults(&pkg);
        assert_eq!(got.len(), 1 + PROBE_BATCH_BLOCKS);
        assert_eq!(got[0], ("m9.bin".into(), 30 * PAGE, PAGE - 96));
        assert_eq!(got[1], ("m9.bin".into(), 29 * PAGE, PAGE - 96));
        assert_eq!(
            got[1 + PROBE_BATCH_BLOCKS - 1],
            (
                "m9.bin".into(),
                (30 - PROBE_BATCH_BLOCKS) as u64 * PAGE,
                PAGE - 96
            )
        );

        // 靠近开头：有几块登记几块，不越界
        pkg.note_probe_faults(0, 3);
        assert_eq!(faults(&pkg).len(), 3);
        // 第 0 块之前没有块
        pkg.note_probe_faults(0, 0);
        assert_eq!(pkg.take_faults_json(), "[]");
    }

    #[test]
    fn probe_batch_stops_at_the_byte_cap() {
        // 每块 1 MiB：4 块就到 4 MiB 上限，不到 16 块就停（高速率轨的块很大，一批不能无限大）
        let mib = 1024 * 1024;
        let pkg = XvpPackage::new(&synth_block_index_len(40, mib)).unwrap();
        pkg.note_probe_faults(0, 20);
        let got = faults(&pkg);
        assert_eq!(got.len(), 4);
        assert_eq!(got[0], ("m9.bin".into(), 19 * mib, mib));
        assert_eq!(got[3], ("m9.bin".into(), 16 * mib, mib));
    }

    #[test]
    fn least_recently_used_pages_are_evicted_first() {
        let gops = 6;
        let mut pkg = XvpPackage::new(&synth_index(2, gops)).unwrap();
        pkg.declare_pack("t3.bin", gops as f64 * PAGE as f64, PAGE as f64);
        pkg.declare_pack("t4.bin", gops as f64 * PAGE as f64, PAGE as f64);
        // 先装 t3 的页，再装 t4 的页（两条轨都没在播，播放头保护对它们不起作用）
        pkg.add_pack_pages("t3.bin", 0.0, &pages(0, 3));
        pkg.add_pack_pages("t4.bin", 0.0, &pages(0, 3));
        // 重读 t3 的页：它们成了「最近用过」，t4 的页尽管写入得更晚，却更久没读
        for g in 0..3 {
            assert!(gop_present(&pkg, "t3.bin", g));
        }
        pkg.sparse_budget = 4 * PAGE as usize; // 回收到 3 页
        pkg.gc_sparse_pages(None);
        for g in 0..3 {
            assert!(
                gop_present(&pkg, "t3.bin", g),
                "t3 的 GOP {g} 刚读过，应仍在"
            );
        }
        assert_eq!(
            pkg.pack_resident_bytes("t4.bin"),
            0.0,
            "t4 的页更久没读，整包回收"
        );
        assert_eq!(pkg.pack_resident_bytes("t3.bin"), 3.0 * PAGE as f64);
    }

    const JSON_PACK: &str = "tracks/track-009-pack-00000.bin";

    /// 真实块（cell 表 + 负载 + 二级索引）的包：JSON 通道（id 7，{"v": n}）在 track 9 上，
    /// blocks 个块、每块 2 条消息；第 i 块位于 pack 的 i*PAGE 处（每块独占一页）。
    /// 返回 (index.bin 字节, pack 字节)。
    fn json_package_parts(blocks: usize) -> (Vec<u8>, Vec<u8>) {
        let mut idx = PackageIndex {
            start_time_ns: T0,
            end_time_ns: T0 + (blocks * 2) as u64 * 100_000_000,
            ..PackageIndex::default()
        };
        idx.file_paths.push(JSON_PACK.to_string());
        let mut pack: Vec<u8> = Vec::new();
        let block_first = idx.blocks.len() as u32;
        for i in 0..blocks {
            let mut builder = xv_format::BlockBuilder::new(9);
            for k in 0..2 {
                builder
                    .push(xv_format::MessageRecord {
                        channel_id: 7,
                        sequence: (i * 2 + k) as u32,
                        log_time_ns: T0 + (i * 2 + k) as u64 * 100_000_000,
                        publish_time_ns: T0 + (i * 2 + k) as u64 * 100_000_000,
                        data: format!("{{\"v\":{}}}", i * 2 + k).into_bytes(),
                    })
                    .unwrap();
            }
            let block = builder.finish(Compression::None, |_| None).unwrap();
            assert!(block.len() < PAGE as usize);
            let offset = pack.len() as u64;
            assert_eq!(offset, i as u64 * PAGE);
            pack.extend_from_slice(&block);
            pack.resize((i + 1) * PAGE as usize, 0);
            idx.blocks.push(BlockRecord {
                track_id: 9,
                pack_path_id: 0,
                pack_offset: offset,
                block_length: block.len() as u64,
                start_time_ns: T0 + (i * 2) as u64 * 100_000_000,
                end_time_ns: T0 + ((i + 1) * 2) as u64 * 100_000_000,
                message_count: 2,
                uncompressed_size: 0,
                stored_size: block.len() as u64,
                compression: Compression::None,
                flags: 0,
                crc32: 0,
            });
        }
        idx.channels.push(xv_format::index::ChannelRecord {
            channel_id: 7,
            topic: "/v".into(),
            schema_id: 0,
            message_encoding: "json".into(),
            track_id: 9,
        });
        let mut track = TrackRecord::new(9, TrackKind::Midrate);
        track.channel_ids = vec![7];
        track.block_first = block_first;
        track.block_count = blocks as u32;
        idx.tracks.push(track);
        (idx.encode().unwrap(), pack)
    }

    #[test]
    fn numeric_series_reports_every_missing_block_at_once() {
        let blocks = 12;
        let (idx, pack) = json_package_parts(blocks);
        let mut pkg = XvpPackage::new(&idx).unwrap();
        pkg.declare_pack(JSON_PACK, pack.len() as f64, PAGE as f64);
        let (t0, t1) = (T0 as f64 - 1.0, idx_end(&idx) as f64 + 1.0);

        // 全缺：报「未装载」，且一次把范围内的 12 块全登记（不必每缺一块一个来回）
        let err = pkg.numeric_series_inner(7, t0, t1, "v", "", 0).unwrap_err();
        assert!(err.contains("12 块"), "{err}");
        assert_eq!(faults(&pkg).len(), blocks);
        assert_eq!(faults(&pkg), Vec::<(String, u64, u64)>::new(), "取走即清");

        // 装入前一半：再查只登记还缺的 6 块
        pkg.add_pack_pages(JSON_PACK, 0.0, &pack[..6 * PAGE as usize]);
        let err = pkg.numeric_series_inner(7, t0, t1, "v", "", 0).unwrap_err();
        assert!(err.contains("6 块"), "{err}");
        assert_eq!(faults(&pkg).len(), 6);
        assert!(faults(&pkg).iter().all(|(_, off, _)| *off >= 6 * PAGE));

        // 全部装入：24 个点，值与消息序号一致
        pkg.add_pack_pages(JSON_PACK, 6.0, &pack[6 * PAGE as usize..]);
        let out = pkg.numeric_series_inner(7, t0, t1, "v", "", 0).unwrap();
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["count"], 24);
        assert_eq!(v["min"], 0.0);
        assert_eq!(v["max"], 23.0);
        let values: Vec<f64> = v["values"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x.as_f64().unwrap())
            .collect();
        assert_eq!(values, (0..24).map(|i| i as f64).collect::<Vec<_>>());
        assert_eq!(pkg.take_faults_json(), "[]");
    }

    /// 查询面板的窗口查询：窗口外的块不必读；撞上缺块时窗口内后面的块一并登记（一次取回一整批）。
    #[test]
    fn query_messages_reads_only_the_window_and_batches_missing_blocks() {
        let blocks = 12;
        let (idx, pack) = json_package_parts(blocks);
        let mut pkg = XvpPackage::new(&idx).unwrap();
        pkg.set_block_lazy(true);
        pkg.declare_pack(JSON_PACK, pack.len() as f64, PAGE as f64);
        // 窗口 [消息 16, 消息 19]：落在第 8、9 块里（每块 2 条消息）
        let (t0, t1) = (
            (T0 + 16 * 100_000_000) as f64,
            (T0 + 19 * 100_000_000) as f64,
        );

        // 都没装载：登记窗口内的第 8、9 块，以及与窗口起点相接的第 7 块（夹具里块的下界是独占的，
        // 但索引只给出时间范围——边界相接的块里可能有恰好落在 t0 的消息，必须读）；更早的不必读
        let err = pkg.query_messages_inner(7, t0, t1, "", 500).unwrap_err();
        assert!(err.contains("未装载"), "{err}");
        let noted = faults(&pkg);
        assert_eq!(noted.len(), 3, "{noted:?}");
        assert!(noted
            .iter()
            .all(|(p, off, _)| p == JSON_PACK && (7 * PAGE..10 * PAGE).contains(off)));

        // 取回后：恰是窗口内的 4 条；过滤表达式与条数上限照常生效
        pkg.add_pack_pages(JSON_PACK, 7.0, &pack[7 * PAGE as usize..]);
        let out = pkg.query_messages_inner(7, t0, t1, "", 500).unwrap();
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(
            (v["total"].as_u64(), v["matched"].as_u64()),
            (Some(4), Some(4))
        );
        let times: Vec<u64> = v["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["t"].as_u64().unwrap())
            .collect();
        assert_eq!(
            times,
            (16..20).map(|k| T0 + k * 100_000_000).collect::<Vec<_>>()
        );
        let v: serde_json::Value =
            serde_json::from_str(&pkg.query_messages_inner(7, t0, t1, "v >= 18", 500).unwrap())
                .unwrap();
        assert_eq!(
            (v["total"].as_u64(), v["matched"].as_u64()),
            (Some(4), Some(2))
        );
        let v: serde_json::Value =
            serde_json::from_str(&pkg.query_messages_inner(7, t0, t1, "", 1).unwrap()).unwrap();
        assert_eq!(
            (v["total"].as_u64(), v["matched"].as_u64()),
            (Some(1), Some(1))
        );
        assert_eq!(pkg.take_faults_json(), "[]");

        // 整段窗口、再装上第 0 块：读到第 1 块撞上缺页，后面的第 2–6 块一并登记（7–11 已装载）
        pkg.add_pack_pages(JSON_PACK, 0.0, &pack[..PAGE as usize]);
        let err = pkg
            .query_messages_inner(7, T0 as f64 - 1.0, idx_end(&idx) as f64 + 1.0, "", 500)
            .unwrap_err();
        assert!(err.contains("未装载"), "{err}");
        let noted = faults(&pkg);
        assert_eq!(noted.len(), 6, "{noted:?}");
        assert!(noted
            .iter()
            .all(|(_, off, _)| (PAGE..7 * PAGE).contains(off)));
    }

    /// 窗口比内存预算还大：靠断点续算一轮一轮推进——扫过的块回收掉也不必回头。
    /// 回归：每轮从头重扫，预算装不下整个窗口时取回 → 被回收 → 再取回，原地打转。
    #[test]
    fn query_messages_resumes_past_the_budget() {
        // 40 块（80 条消息），预算只有 1600 字节——比一页还小：窗口比预算大得多
        let blocks = 40;
        let (idx, pack) = json_package_parts(blocks);
        let blen = json_block_len(&idx);
        let (t0, t1) = (T0 as f64 - 1.0, idx_end(&idx) as f64 + 1.0);
        let mut pkg = XvpPackage::new(&idx).unwrap();
        pkg.set_block_lazy(true);
        pkg.declare_pack(JSON_PACK, pack.len() as f64, PAGE as f64);
        pkg.sparse_budget = 1600;
        // 一批的字节上限 = 预算的一半 = 800：撞上的块之后，装到累计 ≥ 800 为止
        let per_batch = (800 / blen + 1) as usize;
        // 第一轮：撞上块 0，连同后面一批一起登记
        assert!(pkg
            .query_messages_inner(7, t0, t1, "", 500)
            .unwrap_err()
            .contains("未装载"));
        assert_eq!(faults(&pkg).len(), per_batch + 1);
        let (out, rounds, peak) = drain_query(&mut pkg, &pack, t0, t1, "");
        let v: serde_json::Value = serde_json::from_str(&out.unwrap()).unwrap();
        assert_eq!(
            (v["total"].as_u64(), v["matched"].as_u64()),
            (Some(80), Some(80))
        );
        let times: Vec<u64> = v["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["t"].as_u64().unwrap())
            .collect();
        assert_eq!(
            times,
            (0..80).map(|k| T0 + k * 100_000_000).collect::<Vec<_>>()
        );
        // 每次推进一批（撞上的块重读 + 新的一批）：窗口远大于预算也一定收敛
        assert_eq!(
            rounds,
            (blocks + per_batch) / (per_batch + 1) + 1,
            "取回循环的轮数"
        );
        // 常驻峰值有界：只剩待续算的那一批（刚扫过的页已回收），不随窗口增长
        assert!(peak <= (per_batch + 1) * PAGE as usize, "峰值 {peak}");
        // 成功后断点清空：待续算的保护随之解除（预算 1 字节 → 全部可回收），再查从头开始
        assert!(pkg.query_cursor.borrow().is_none());
        pkg.sparse_budget = 1;
        pkg.gc_sparse_pages(None);
        assert_eq!(pkg.sparse_bytes, 0, "断点已清，不该再有受保护的页");
        assert!(pkg
            .query_messages_inner(7, t0, t1, "", 500)
            .unwrap_err()
            .contains("未装载"));
        assert_eq!(faults(&pkg)[0].1, 0, "应从块 0 重新开始");
    }

    /// 断点只对同一个查询有效（通道 / 时间窗 / 表达式 / 条数上限任一不同就从头开始）。
    #[test]
    fn query_cursor_is_keyed_by_the_query() {
        let blocks = 12;
        let (idx, pack) = json_package_parts(blocks);
        let mut pkg = XvpPackage::new(&idx).unwrap();
        pkg.set_block_lazy(true);
        pkg.declare_pack(JSON_PACK, pack.len() as f64, PAGE as f64);
        let (t0, t1) = (T0 as f64 - 1.0, idx_end(&idx) as f64 + 1.0);
        // 装入前 6 块：查询停在块 6，断点 = 6（已累计前 12 条）
        pkg.add_pack_pages(JSON_PACK, 0.0, &pack[..6 * PAGE as usize]);
        assert!(pkg
            .query_messages_inner(7, t0, t1, "", 500)
            .unwrap_err()
            .contains("未装载"));
        pkg.take_faults_json();
        // 0..5 回收后，同一查询从块 6 续算，不再碰 0..5
        pkg.sparse_budget = 1;
        pkg.gc_sparse_pages(None);
        assert!(pkg
            .query_messages_inner(7, t0, t1, "", 500)
            .unwrap_err()
            .contains("未装载"));
        let fs = faults(&pkg);
        assert!(!fs.is_empty());
        assert!(
            fs.iter().all(|(_, off, _)| *off >= 6 * PAGE),
            "续算不该回头：{fs:?}"
        );
        // 换了查询（表达式不同）：断点不适用，从头开始——块 0 又缺了
        assert!(pkg
            .query_messages_inner(7, t0, t1, "v > 5", 500)
            .unwrap_err()
            .contains("未装载"));
        assert!(faults(&pkg).iter().any(|(_, off, _)| *off == 0));
        // 取回后换成整窗口查到底：续算把累计的条数接上（不是只剩后半段的）
        pkg.sparse_budget = 64 * 1024 * 1024;
        pkg.add_pack_pages(JSON_PACK, 0.0, &pack[..6 * PAGE as usize]);
        let (out, _, _) = drain_query(&mut pkg, &pack, t0, t1, "v > 5");
        let v: serde_json::Value = serde_json::from_str(&out.unwrap()).unwrap();
        assert_eq!(
            (v["total"].as_u64(), v["matched"].as_u64()),
            (Some(24), Some(18))
        );
        let times: Vec<u64> = v["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["t"].as_u64().unwrap())
            .collect();
        assert_eq!(
            times,
            (6..24).map(|k| T0 + k * 100_000_000).collect::<Vec<_>>()
        );
    }

    /// 与缺页无关的错误不留断点；表达式只解析一次，写错了在读块之前就报错。
    #[test]
    fn query_messages_leaves_no_cursor_on_other_errors() {
        let blocks = 4;
        let (idx, pack) = json_package_parts(blocks);
        let (t0, t1) = (T0 as f64 - 1.0, idx_end(&idx) as f64 + 1.0);
        let mut pkg = XvpPackage::new(&idx).unwrap();
        pkg.set_block_lazy(true);
        pkg.declare_pack(JSON_PACK, pack.len() as f64, PAGE as f64);
        let err = pkg
            .query_messages_inner(7, t0, t1, "v >=", 500)
            .unwrap_err();
        assert!(err.contains("表达式错误"), "{err}");
        assert_eq!(pkg.take_faults_json(), "[]"); // 一块都没读
        assert!(pkg.query_cursor.borrow().is_none());
        // 块数据坏了（不是缺页）：报解码错误，同样不留断点、不登记缺页
        pkg.add_pack_pages(JSON_PACK, 0.0, &vec![0u8; PAGE as usize]);
        let err = pkg.query_messages_inner(7, t0, t1, "", 500).unwrap_err();
        assert!(!err.contains("未装载"), "{err}");
        assert_eq!(pkg.take_faults_json(), "[]");
        assert!(pkg.query_cursor.borrow().is_none());
    }

    fn idx_end(idx: &[u8]) -> u64 {
        PackageIndex::decode(idx).unwrap().end_time_ns
    }

    /// 模拟调用方的取回循环（窗口查询）：报缺块 → 取走缺页 → 从 pack 装入对应页 → 重跑同一查询。
    /// 返回 (结果, 轮数, 常驻峰值)。
    fn drain_query(
        pkg: &mut XvpPackage,
        pack: &[u8],
        t0: f64,
        t1: f64,
        filter: &str,
    ) -> (Result<String, String>, usize, usize) {
        let mut rounds = 0usize;
        let mut peak = 0usize;
        loop {
            rounds += 1;
            assert!(rounds < 50, "取回循环不收敛（已 {rounds} 轮）");
            match pkg.query_messages_inner(7, t0, t1, filter, 500) {
                Ok(out) => return (Ok(out), rounds, peak),
                Err(e) => {
                    let fs = faults(pkg);
                    assert!(!fs.is_empty(), "报缺块却没登记：{e}");
                    for (_, off, _) in fs {
                        let page = (off / PAGE) as u32;
                        pkg.add_pack_pages(
                            JSON_PACK,
                            page as f64,
                            &pack[off as usize..(off + PAGE) as usize],
                        );
                    }
                    peak = peak.max(pkg.sparse_bytes);
                }
            }
        }
    }

    /// 模拟调用方的取回循环：查询报缺块 → 取走缺页 → 从 pack 装入对应页 → 重跑同一查询。
    /// 返回 (结果, 轮数, 常驻峰值)。
    fn drain_series(
        pkg: &mut XvpPackage,
        pack: &[u8],
        t0: f64,
        t1: f64,
        max_blocks: u32,
    ) -> (Result<String, String>, usize, usize) {
        let mut rounds = 0usize;
        let mut peak = 0usize;
        loop {
            rounds += 1;
            assert!(rounds < 50, "取回循环不收敛（已 {rounds} 轮）");
            match pkg.numeric_series_inner(7, t0, t1, "v", "", max_blocks) {
                Ok(out) => return (Ok(out), rounds, peak),
                Err(e) => {
                    let fs = faults(pkg);
                    assert!(!fs.is_empty(), "报缺块却没登记：{e}");
                    for (_, off, _) in fs {
                        let page = (off / PAGE) as u32;
                        pkg.add_pack_pages(
                            JSON_PACK,
                            page as f64,
                            &pack[off as usize..(off + PAGE) as usize],
                        );
                    }
                    peak = peak.max(pkg.sparse_bytes);
                }
            }
        }
    }

    /// 测试包里一个块的字节数（cell 表 + 两条 JSON 消息 + 二级索引；每块独占一页）。
    fn json_block_len(idx: &[u8]) -> u64 {
        PackageIndex::decode(idx).unwrap().blocks[0].block_length
    }

    #[test]
    fn numeric_series_batch_is_capped_and_resumes_past_the_budget() {
        // 40 块（80 个点），预算只有 1600 字节——比一块还小：窗口比预算大得多。靠断点续算一轮一轮推进——
        // 已处理的块回收掉，再从头来会原地打转（回归：整窗口一次登记、每轮清空重来）
        let blocks = 40;
        let (idx, pack) = json_package_parts(blocks);
        let blen = json_block_len(&idx);
        let (t0, t1) = (T0 as f64 - 1.0, idx_end(&idx) as f64 + 1.0);
        let mut pkg = XvpPackage::new(&idx).unwrap();
        pkg.declare_pack(JSON_PACK, pack.len() as f64, PAGE as f64);
        pkg.sparse_budget = 1600;
        // 一批的字节上限 = 预算的一半 = 800：撞上的块之后，装到累计 ≥ 800 为止
        let per_batch = (800 / blen + 1) as usize;
        assert_eq!(pkg.series_batch_bytes(), 800);
        // 第一轮：撞上块 0，连同后面一批一起登记
        let err = pkg.numeric_series_inner(7, t0, t1, "v", "", 0).unwrap_err();
        assert!(err.contains(&format!("{} 块", per_batch + 1)), "{err}");
        assert_eq!(faults(&pkg).len(), per_batch + 1);

        let (out, rounds, peak) = drain_series(&mut pkg, &pack, t0, t1, 0);
        let v: serde_json::Value = serde_json::from_str(&out.unwrap()).unwrap();
        let values: Vec<f64> = v["values"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x.as_f64().unwrap())
            .collect();
        assert_eq!(values, (0..80).map(|i| i as f64).collect::<Vec<_>>());
        // 每次推进一批（撞上的块重读 + 新的一批）：窗口远大于预算也一定收敛
        let expected = (blocks + per_batch) / (per_batch + 1) + 1;
        assert_eq!(rounds, expected, "取回循环的轮数");
        // 常驻峰值有界：约两批（待续算的批 + 刚写入的批）+ 回收到低水位前的余量，不随窗口增长
        assert!(peak <= (3 * per_batch + 8) * PAGE as usize, "峰值 {peak}");
        // 成功后断点清空：待续算的保护随之解除（预算 1 字节 → 全部可回收），再查从头开始
        pkg.sparse_budget = 1;
        pkg.gc_sparse_pages(None);
        assert_eq!(pkg.sparse_bytes, 0, "断点已清，不该再有受保护的页");
        pkg.numeric_series_inner(7, t0, t1, "v", "", 0).unwrap_err();
        assert_eq!(faults(&pkg)[0].1, 0, "应从块 0 重新开始");
    }

    #[test]
    fn series_batch_follows_the_budget() {
        let blocks = 40;
        let (idx, pack) = json_package_parts(blocks);
        let (t0, t1) = (T0 as f64 - 1.0, idx_end(&idx) as f64 + 1.0);
        // 预算够大：一批的字节上限覆盖整窗口 → 全部 40 块一次登记完，第二次调用即成功
        let mut pkg = XvpPackage::new(&idx).unwrap();
        pkg.declare_pack(JSON_PACK, pack.len() as f64, PAGE as f64);
        assert!(pkg.series_batch_bytes() > pack.len() as u64);
        assert!(pkg
            .numeric_series_inner(7, t0, t1, "v", "", 0)
            .unwrap_err()
            .contains("40 块"));
        assert_eq!(faults(&pkg).len(), 40);
        let (_, rounds, _) = drain_series(&mut pkg, &pack, t0, t1, 0);
        assert_eq!(rounds, 2);
        // 一批的上限比单块还小：每批仍放一块——保证推进（每轮：撞上的块 + 新的一块）
        let blocks = 8;
        let (idx, pack) = json_package_parts(blocks);
        let (t0, t1) = (T0 as f64 - 1.0, idx_end(&idx) as f64 + 1.0);
        let mut pkg = XvpPackage::new(&idx).unwrap();
        pkg.declare_pack(JSON_PACK, pack.len() as f64, PAGE as f64);
        pkg.sparse_budget = 200;
        assert_eq!(pkg.series_batch_bytes(), 100);
        assert!(json_block_len(&idx) > 100);
        assert!(pkg
            .numeric_series_inner(7, t0, t1, "v", "", 0)
            .unwrap_err()
            .contains("2 块"));
        let (out, rounds, _) = drain_series(&mut pkg, &pack, t0, t1, 0);
        assert!(out.is_ok());
        assert_eq!(rounds, blocks / 2 + 1);
        // 块数上限：极小块（预算 256MiB 时字节上限远用不完）也最多一批 SERIES_BATCH_BLOCKS 块
        let blocks = SERIES_BATCH_BLOCKS * 3;
        let (idx, pack) = json_package_parts(blocks);
        let (t0, t1) = (T0 as f64 - 1.0, idx_end(&idx) as f64 + 1.0);
        let mut pkg = XvpPackage::new(&idx).unwrap();
        pkg.declare_pack(JSON_PACK, pack.len() as f64, PAGE as f64);
        assert!(pkg
            .numeric_series_inner(7, t0, t1, "v", "", 0)
            .unwrap_err()
            .contains(&format!("{} 块", SERIES_BATCH_BLOCKS)));
    }

    #[test]
    fn track_totals_use_only_index_and_preserve_clock_precision() {
        let (idx, _) = json_package_parts(2);
        let mut pkg = XvpPackage::new(&idx).unwrap();
        pkg.set_block_lazy(true);
        let start = 1_800_000_000_000_000_001;
        let end = start + 400_000_003;
        pkg.index.blocks[0].start_time_ns = start;
        pkg.index.blocks[0].end_time_ns = start + 150_000_000;
        pkg.index.blocks[1].start_time_ns = start + 200_000_000;
        pkg.index.blocks[1].end_time_ns = end;
        pkg.index
            .tracks
            .push(TrackRecord::new(11, TrackKind::State));
        assert_eq!(pkg.track_totals()[3], u64::MAX);
        for block in &mut pkg.index.blocks {
            block.uncompressed_size = 150;
            block.stored_size = 75;
        }
        let bytes = pkg.index.blocks.iter().map(|b| b.block_length).sum();
        assert_eq!(
            pkg.track_totals(),
            [9, 4, bytes, 300, 150, start, end, 11, 0, 0, 0, 0, 0, 0]
        );
        assert!(faults(&pkg).is_empty());
    }

    #[test]
    fn prefetch_registers_the_blocks_of_channels_at_a_time() {
        // 两条通道（7、8）在 track 9 上；每块 2 条消息、200ms 一块
        let blocks = 12;
        let (idx, pack) = json_package_parts(blocks);
        // 各块长度略有差异（消息里的数字位数不同）：按块取
        let len_of = |i: usize| PackageIndex::decode(&idx).unwrap().blocks[i].block_length;
        let idx = {
            let mut idx2 = PackageIndex::decode(&idx).unwrap();
            idx2.channels[0].channel_id = 8;
            idx2.channels[0].topic = "/w".into();
            idx2.channels.push(xv_format::index::ChannelRecord {
                channel_id: 7,
                topic: "/v".into(),
                schema_id: 0,
                message_encoding: "json".into(),
                track_id: 9,
            });
            let mut track = TrackRecord::new(9, TrackKind::Midrate);
            track.channel_ids = vec![7, 8];
            track.block_first = 0;
            track.block_count = blocks as u32;
            idx2.tracks = vec![track];
            idx2.encode().unwrap()
        };
        let block5 = T0 + 1_050_000_000; // 1.05 s：第 5 块（1.0–1.2 s）
        let want = |i: u64, len: u64| format!(r#"[["{}",{},{}]]"#, JSON_PACK, i * PAGE, len);

        let mut pkg = XvpPackage::new(&idx).unwrap();
        // 稠密模式：不登记（未声明的 pack 读不到是常态）
        assert_eq!(
            pkg.prefetch_channel_blocks_json(&[7, 8], block5 as f64),
            "[]"
        );
        pkg.set_block_lazy(true);
        pkg.declare_pack(JSON_PACK, pack.len() as f64, PAGE as f64);
        // 两条通道同轨 → 同一块只登记一次
        assert_eq!(
            pkg.prefetch_channel_blocks_json(&[7, 8], block5 as f64),
            want(5, len_of(5))
        );
        // 这是「还缺什么」的询问而不是一次性队列：数据没取回前重复询问得到同样的答案
        assert_eq!(
            pkg.prefetch_channel_blocks_json(&[7, 8], block5 as f64),
            want(5, len_of(5))
        );
        // 取回后不再登记；别的时刻照常
        pkg.add_pack_pages(JSON_PACK, 5.0, &pack[5 * PAGE as usize..6 * PAGE as usize]);
        assert_eq!(
            pkg.prefetch_channel_blocks_json(&[7], block5 as f64),
            "[]",
            "已取回：不再登记"
        );
        assert_eq!(
            pkg.prefetch_channel_blocks_json(&[7], (T0 + 50_000_000) as f64),
            want(0, len_of(0))
        );
        // 不存在的通道：跳过，不报错
        assert_eq!(
            pkg.prefetch_channel_blocks_json(&[999], block5 as f64),
            "[]"
        );
        assert_eq!(pkg.prefetch_channel_blocks_json(&[], block5 as f64), "[]");
    }

    #[test]
    fn channel_block_missing_follows_the_block_at_the_time() {
        let blocks = 12;
        let (idx, pack) = json_package_parts(blocks);
        let mut pkg = XvpPackage::new(&idx).unwrap();
        // 稠密模式：未声明不算缺（查询照常报「未装载」，不归预热管）
        assert!(!pkg.channel_block_missing(7, (T0 + 50_000_000) as f64));
        pkg.set_block_lazy(true);
        pkg.declare_pack(JSON_PACK, pack.len() as f64, PAGE as f64);
        let at = |sec: u64| (T0 + sec * 1_000_000_000) as f64;
        assert!(pkg.channel_block_missing(7, at(0)), "全缺");
        assert!(!pkg.channel_block_missing(999, at(3)), "不存在的通道不算缺");
        assert!(
            pkg.channel_block_missing(7, (T0 + 10_000_000_000) as f64),
            "时刻在最后一个块之后：算最后一个块"
        );
        // 装入第 5 块（1.0–1.2s）：这一块的时刻不缺，别的不变
        pkg.add_pack_pages(JSON_PACK, 5.0, &pack[5 * PAGE as usize..6 * PAGE as usize]);
        assert!(!pkg.channel_block_missing(7, at(1)));
        assert!(!pkg.channel_block_missing(7, at(1) + 0.19));
        assert!(pkg.channel_block_missing(7, at(2)));
        // 回收之后又缺
        pkg.sparse_budget = 1;
        pkg.gc_sparse_pages(None);
        assert!(pkg.channel_block_missing(7, at(1)));
    }

    /// 抽块概览：窗口内的块比 max_blocks 多时只读均匀抽取的块（首尾都在），结果标明 sampled；
    /// 缺页只登记后面要读的块；断点续算照常。上限不小于块数时是全量，与不带上限的结果相同。
    #[test]
    fn numeric_series_samples_blocks_for_wide_windows() {
        let blocks = 40;
        let (idx, pack) = json_package_parts(blocks);
        let (t0, t1) = (T0 as f64 - 1.0, idx_end(&idx) as f64 + 1.0);
        let lens: Vec<u64> = PackageIndex::decode(&idx)
            .unwrap()
            .blocks
            .iter()
            .map(|b| b.block_length)
            .collect();
        let whole: u64 = lens.iter().sum();
        let mut pkg = XvpPackage::new(&idx).unwrap();
        pkg.set_block_lazy(true);
        pkg.declare_pack(JSON_PACK, pack.len() as f64, PAGE as f64);
        // 窗口内的数据量：只看索引（40 块 · 80 条），子窗口（消息 5–12，第 2–6 块）与不存在的通道
        assert_eq!(
            pkg.channel_window_stats_json(7, t0, t1),
            format!(r#"{{"blocks":40,"bytes":{whole},"messages":80}}"#)
        );
        assert_eq!(
            pkg.channel_window_stats_json(
                7,
                (T0 + 5 * 100_000_000) as f64,
                (T0 + 12 * 100_000_000) as f64
            ),
            format!(
                r#"{{"blocks":5,"bytes":{},"messages":10}}"#,
                lens[2..=6].iter().sum::<u64>()
            )
        );
        assert_eq!(
            pkg.channel_window_stats_json(99, t0, t1),
            r#"{"blocks":0,"bytes":0,"messages":0}"#
        );
        // 抽 4 块：0、13、26、39——都没装载时只登记这 4 块（不是整个窗口）
        let err = pkg.numeric_series_inner(7, t0, t1, "v", "", 4).unwrap_err();
        assert!(err.contains("4 块"), "{err}");
        let noted = faults(&pkg);
        assert_eq!(
            noted
                .iter()
                .map(|(_, off, _)| off / PAGE)
                .collect::<Vec<u64>>(),
            vec![0, 13, 26, 39]
        );
        // 预算比一批还小：取回循环照样收敛，结果只有这 4 块的 8 个点
        pkg.sparse_budget = 1600;
        let (out, rounds, _) = drain_series(&mut pkg, &pack, t0, t1, 4);
        let v: serde_json::Value = serde_json::from_str(&out.unwrap()).unwrap();
        assert_eq!(
            (
                v["sampled"].as_bool(),
                v["blocksRead"].as_u64(),
                v["blocksTotal"].as_u64()
            ),
            (Some(true), Some(4), Some(40))
        );
        let values: Vec<f64> = v["values"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x.as_f64().unwrap())
            .collect();
        assert_eq!(values, vec![0.0, 1.0, 26.0, 27.0, 52.0, 53.0, 78.0, 79.0]);
        assert_eq!(rounds, 2, "第一轮撞上块 0 并登记其余 3 块，第二轮读完");
        // 上限不小于块数：全量，不带 sampled；0（不给上限）结果相同
        pkg.sparse_budget = 64 * 1024 * 1024;
        pkg.add_pack_pages(JSON_PACK, 0.0, &pack);
        let full = pkg.numeric_series_inner(7, t0, t1, "v", "", 40).unwrap();
        assert!(
            !full.contains("sampled") && full.contains(r#""count":80"#),
            "{full}"
        );
        assert_eq!(
            full,
            pkg.numeric_series_inner(7, t0, t1, "v", "", 0).unwrap()
        );
    }

    #[test]
    fn series_cursor_is_keyed_by_the_query() {
        let blocks = 12;
        let (idx, pack) = json_package_parts(blocks);
        let mut pkg = XvpPackage::new(&idx).unwrap();
        pkg.declare_pack(JSON_PACK, pack.len() as f64, PAGE as f64);
        let (t0, t1) = (T0 as f64 - 1.0, idx_end(&idx) as f64 + 1.0);
        // 装入前 6 块：查询停在块 6，断点 = 6
        pkg.add_pack_pages(JSON_PACK, 0.0, &pack[..6 * PAGE as usize]);
        assert!(pkg
            .numeric_series_inner(7, t0, t1, "v", "", 0)
            .unwrap_err()
            .contains("6 块"));
        pkg.take_faults_json();
        // 0..5 回收后，同一查询从块 6 续算，不再碰 0..5
        pkg.sparse_budget = 1;
        pkg.gc_sparse_pages(None);
        pkg.numeric_series_inner(7, t0, t1, "v", "", 0).unwrap_err();
        let fs = faults(&pkg);
        assert!(!fs.is_empty());
        assert!(
            fs.iter().all(|(_, off, _)| *off >= 6 * PAGE),
            "续算不该回头：{fs:?}"
        );
        // 换了查询（时间窗不同）：断点不适用，从头开始——块 0 又缺了
        pkg.numeric_series_inner(7, t0, t1 - 1.0, "v", "", 0)
            .unwrap_err();
        assert!(faults(&pkg).iter().any(|(_, off, _)| *off == 0));
    }
}

#[cfg(test)]
mod live_read_tests {
    use super::*;
    use xv_format::stream_index::{IndexDelta, StreamIndexWriter};
    use xv_format::types::Compression;
    use xv_format::MessageRecord;

    fn header_of(bytes: &[u8]) -> xv_format::BlockHeader {
        xv_format::BlockHeader::decode(bytes).unwrap()
    }

    /// X4.2 的链路：agent 的 writer 是同一个、持续追加；每出新块就把「累计」delta 发一次
    /// （客户端重复应用幂等），块字节经 add_block 进内存 → 查询必须能读。
    #[test]
    fn live_package_reads_after_delta_replays_and_add_block() {
        let msgs: Vec<(u64, f64)> = (0..6)
            .map(|i| (1_000_000_000 * (i + 1), i as f64))
            .collect();
        let build_block = |half: usize| {
            let mut builder = xv_format::BlockBuilder::new(0);
            for i in 0..3 {
                let gi = half * 3 + i;
                let _ = builder.push(MessageRecord {
                    channel_id: 1,
                    sequence: gi as u32,
                    log_time_ns: msgs[gi].0,
                    publish_time_ns: msgs[gi].0,
                    data: format!("{{\"seq\":{}}}", msgs[gi].1).into_bytes(),
                });
            }
            builder.finish(Compression::None, |_| None).unwrap()
        };

        let mut pkg = XvpPackage::new_live();
        let mut w = StreamIndexWriter::new();
        // advertise 期的静态记录
        w.append(&IndexDelta::Schema {
            schema_id: 1,
            name: "test/Json".into(),
            encoding: "json".into(),
            data: Vec::new(),
        });
        w.append(&IndexDelta::Channel {
            channel_id: 1,
            topic: "/live/json".into(),
            message_encoding: "json".into(),
            schema_id: 1,
            track_id: 0,
        });
        w.append(&IndexDelta::Track {
            track_id: 0,
            kind: xv_format::TrackKind::State,
        });
        w.append(&IndexDelta::File {
            path: "tracks/track-000-pack-00000.bin".into(),
        });
        pkg.apply_index_delta(w.as_bytes()).unwrap();

        // 两块：每块把新记录 append 进同一个 writer，再把「累计」delta 整份发一次
        let mut pack: Vec<u8> = Vec::new();
        for half in 0..2 {
            let bytes = build_block(half);
            let offset = pack.len() as u64;
            pack.extend_from_slice(&bytes);
            let h = header_of(&bytes);
            w.append(&IndexDelta::Block(xv_format::BlockRecord {
                track_id: 0,
                pack_path_id: 0,
                pack_offset: offset,
                block_length: bytes.len() as u64,
                start_time_ns: h.start_time_ns,
                end_time_ns: h.end_time_ns,
                message_count: h.message_count as u64,
                uncompressed_size: h.uncompressed_size,
                stored_size: h.stored_size,
                compression: h.compression,
                flags: 0,
                crc32: 0,
            }));
            w.append(&IndexDelta::Time {
                start_ns: msgs[0].0,
                end_ns: msgs[half * 3 + 2].0,
            });
            if let Err(e) = pkg.apply_index_delta(w.as_bytes()) {
                panic!("block {} apply failed: {:?}", half, e);
            }
            pkg.add_block("tracks/track-000-pack-00000.bin", offset as f64, &bytes);
        }
        let stats = pkg.live_stats_json();
        eprintln!("live stats: {stats}");
        if let Err(e) = &pkg.numeric_series_inner(1, 0.0, f64::MAX, "seq", "", 0) {
            let mut tracks = Vec::new();
            for t in pkg.index.tracks.iter() {
                tracks.push(format!(
                    "id={} first={} count={}",
                    t.track_id, t.block_first, t.block_count
                ));
            }
            panic!(
                "numeric_series failed: {e}; blocks={} tracks={:?} ch_track={:?} files={:?}",
                pkg.index.blocks.len(),
                tracks,
                pkg.index
                    .channels
                    .iter()
                    .find(|c| c.channel_id == 1)
                    .map(|c| c.track_id),
                pkg.index.file_paths
            );
        }
        // numeric_series 外层把错误包成 JsError（native 上构造即 panic）：
        // 用内层函数直接拿字符串错误，便于定位
        if let Err(e) = pkg.numeric_series_inner(1, 0.0, f64::MAX, "seq", "", 0) {
            let mut tracks = Vec::new();
            for t in pkg.index.tracks.iter() {
                tracks.push(format!(
                    "id={} first={} count={}",
                    t.track_id, t.block_first, t.block_count
                ));
            }
            let channel = pkg.index.channels.iter().find(|c| c.channel_id == 1);
            panic!(
                "numeric_series failed: {e}; index blocks={} tracks={:?} channel.track_id={:?} file_paths={:?}",
                pkg.index.blocks.len(),
                tracks,
                channel.map(|c| c.track_id),
                pkg.index.file_paths
            );
        }
        let mut track_info = Vec::new();
        for t in pkg.index.tracks.iter() {
            track_info.push(format!(
                "id={} first={} count={}",
                t.track_id, t.block_first, t.block_count
            ));
        }
        eprintln!(
            "index blocks={} tracks={:?} file_paths={:?}",
            pkg.index.blocks.len(),
            track_info,
            pkg.index.file_paths
        );
        let series = pkg.numeric_series(1, 0.0, f64::MAX, "seq", "", 0).unwrap();
        assert!(series.contains("\"count\":6"), "{series}");
        if let Err(e) = &pkg.raw_message(1, f64::MAX) {
            panic!("raw_message failed: {:?}", e);
        }
        let raw = pkg.raw_message(1, f64::MAX).unwrap();
        assert!(raw.contains("seq"), "{raw}");
    }
}
