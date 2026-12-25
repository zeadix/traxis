//! 共享遍历器：包内某通道在时间范围内的消息迭代（块扫描 + cell 解压）。
//! xv-wasm 的 numeric_series / raw_message 与 xv-cli 的 export 共用此逻辑。

use serde_json::Value;
use xv_format::types::*;
use xv_format::{BlockHeader, ChannelRecord, FormatError, PackageIndex, Result};

/// pack 解析回调：pack 路径 -> 字节。
pub trait PackBytes {
    fn pack_bytes(&self, pack_path: &str) -> std::result::Result<Vec<u8>, String>;
}

/// 迭代通道在 [t0, t1] 内的全部消息（log_time 升序）。
/// 返回 (消息, JSON 解析缓存可选) —— JSON 解析在调用方按需进行。
pub fn channel_messages<PB: PackBytes>(
    index: &PackageIndex,
    packs: &PB,
    channel_id: u16,
    t0: u64,
    t1: u64,
    mut visit: impl FnMut(u64, &[u8]) -> Result<bool>,
) -> Result<()> {
    let channel = index
        .channels
        .iter()
        .find(|c| c.channel_id == channel_id)
        .ok_or_else(|| FormatError::InconsistentIndex("通道不存在".into()))?;
    if channel.track_id == UNASSIGNED_TRACK {
        return Err(FormatError::InconsistentIndex("通道未入轨".into()));
    }
    let track = index
        .tracks
        .iter()
        .find(|t| t.track_id == channel.track_id)
        .ok_or_else(|| FormatError::InconsistentIndex("轨道不存在".into()))?;
    if track.kind == TrackKind::Video || track.kind == TrackKind::Image {
        return Err(FormatError::InconsistentIndex(
            "视频轨消息请经 video_frame/解码器读取".into(),
        ));
    }
    let blocks = index.track_blocks(track);
    if blocks.is_empty() {
        return Ok(());
    }

    for block in blocks.iter() {
        if block.end_time_ns < t0 || block.start_time_ns > t1 {
            continue;
        }
        let pack_path = index
            .file_paths
            .get(block.pack_path_id as usize)
            .ok_or_else(|| FormatError::InconsistentIndex("pack 路径越界".into()))?;
        let pack = packs
            .pack_bytes(pack_path)
            .map_err(FormatError::InconsistentIndex)?;
        let bytes = slice(&pack, block.pack_offset, block.block_length)?;
        if !visit_block(
            bytes,
            |id| id == channel_id,
            t0,
            t1,
            |m| visit(m.log_time_ns, &m.data),
        )? {
            return Ok(());
        }
    }
    Ok(())
}

fn slice(bytes: &[u8], offset: u64, length: u64) -> Result<&[u8]> {
    let start = usize::try_from(offset).map_err(|_| FormatError::UnexpectedEof)?;
    let len = usize::try_from(length).map_err(|_| FormatError::UnexpectedEof)?;
    bytes
        .get(start..)
        .and_then(|tail| tail.get(..len))
        .ok_or(FormatError::UnexpectedEof)
}

/// 按 cell 顺序读取一个非视频块。返回 false 表示调用方要求提前终止。
/// 同块内不同通道的时间可以重叠，导出时按记录时间合并。
pub fn visit_block(
    bytes: &[u8],
    selected: impl Fn(u16) -> bool,
    t0: u64,
    t1: u64,
    mut visit: impl FnMut(xv_format::MessageRecord) -> Result<bool>,
) -> Result<bool> {
    let header = BlockHeader::decode(bytes)?;
    if header.cell_table_length == 0 {
        return Ok(true);
    }
    let table = slice(bytes, header.cell_table_offset, header.cell_table_length)?;
    let cells = xv_format::decode_cell_table(table, header.start_time_ns)?;
    let payload = &bytes[header.cell_table_offset as usize + table.len()..];
    for cell in cells {
        if !selected(cell.channel_id) {
            continue;
        }
        let cb = slice(payload, cell.payload_offset, cell.stored_size)?;
        let uncompressed;
        let data = match header.compression {
            Compression::None => cb,
            Compression::Zstd | Compression::ZstdDict => {
                uncompressed = xv_playback1::zstd_decompress(cb)?;
                &uncompressed
            }
            _ => {
                return Err(FormatError::InconsistentIndex(
                    "不支持的 cell 压缩方式".into(),
                ))
            }
        };
        for m in xv_format::decode_messages(data)? {
            if m.channel_id != cell.channel_id {
                return Err(FormatError::InconsistentIndex(
                    "消息通道与 cell 不一致".into(),
                ));
            }
            if (t0..=t1).contains(&m.log_time_ns) && !visit(m)? {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

/// 通道的 schema 名与编码（Plot 面板可用性判定用）。
pub fn channel_schema(
    index: &PackageIndex,
    channel_id: u16,
) -> Option<(&ChannelRecord, Option<&str>)> {
    let ch = index.channels.iter().find(|c| c.channel_id == channel_id)?;
    let schema = index
        .schemas
        .iter()
        .find(|s| s.schema_id == ch.schema_id)
        .map(|s| s.name.as_str());
    Some((ch, schema))
}

/// JSON 消息按路径取数值（a.b.0.c；数组下标为数字段）。
pub fn json_path_value(msg: &[u8], path: &str) -> Option<f64> {
    let text = std::str::from_utf8(msg).ok()?;
    let mut cur: &Value = &serde_json::from_str(text).ok()?;
    for seg in path.split('.') {
        cur = match cur {
            Value::Object(map) => map.get(seg)?,
            Value::Array(arr) => {
                let i: usize = seg.parse().ok()?;
                arr.get(i)?
            }
            _ => return None,
        };
    }
    match cur {
        Value::Number(n) => n.as_f64(),
        Value::Bool(b) => Some(f64::from(*b)),
        _ => None,
    }
}
