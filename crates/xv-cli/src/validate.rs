//! J7 validate：XVP 包完整性校验。
//!
//! 校验层级（全部基于索引 + 可用 pack，不做网络/磁盘以外的事）：
//! 1. 结构引用：轨道/块/GOP/帧/通道/schema 的所有区间与下标引用不越界；
//! 2. 时间单调：块与 GOP 的 start <= end，且包内 start <= end；
//! 3. 数据完整：pack 可用时逐块 CRC32 校验；pack 缺失记 warning（不判失败）。
//!
//! 输出：错误列表（exit 1）或 "OK" 摘要。目录包与 .xvp bundle（ZIP/store）都支持。
//!
//! 每条错误带一个稳定的短标识 `code`（R2）：一致性向量（conformance.rs）与第三方工具按它对账，
//! 文字只是给人看的。

use std::collections::HashMap;
use std::path::Path;
use xv_format::PackageIndex;

/// 一条校验错误。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ValidateError {
    /// 稳定的短标识，如 `block.payload_crc`；只增不改。
    pub code: &'static str,
    pub message: String,
}

impl ValidateError {
    pub fn new(code: &'static str, message: String) -> Self {
        Self { code, message }
    }
}

impl std::fmt::Display for ValidateError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}

macro_rules! fail {
    ($errors:expr, $code:literal, $($arg:tt)*) => {
        $errors.push(ValidateError::new($code, format!($($arg)*)))
    };
}

pub struct ValidateReport {
    pub errors: Vec<ValidateError>,
    pub warnings: Vec<String>,
    pub tracks: usize,
    pub channels: usize,
    pub blocks: usize,
    pub crc_checked: usize,
}

pub fn validate_dir(root: &Path) -> Result<ValidateReport, String> {
    let index_bytes =
        std::fs::read(root.join("index.bin")).map_err(|e| format!("index.bin 读取失败：{e}"))?;
    let index = PackageIndex::decode(&index_bytes).map_err(|e| format!("index 解码失败：{e}"))?;
    let mut packs: HashMap<String, Vec<u8>> = HashMap::new();
    for p in &index.file_paths {
        if let Ok(data) = std::fs::read(root.join(p)) {
            packs.insert(p.clone(), data);
        }
    }
    validate(index, &packs)
}

pub fn validate_bundle(bundle_bytes: &[u8]) -> Result<ValidateReport, String> {
    let reader = xv_bundle::BundleReader::parse(bundle_bytes)
        .map_err(|e| format!("bundle 解析失败：{e}"))?;
    let index_bytes = reader
        .entry_data("index.bin")
        .map_err(|e| format!("bundle 里没有 index.bin：{e}"))?
        .to_vec();
    let index = PackageIndex::decode(&index_bytes).map_err(|e| format!("index 解码失败：{e}"))?;
    let mut packs: HashMap<String, Vec<u8>> = HashMap::new();
    for name in &index.file_paths {
        if let Ok(data) = reader.entry_data(name) {
            packs.insert(name.clone(), data.to_vec());
        }
    }
    validate(index, &packs)
}

pub fn validate(
    index: PackageIndex,
    packs: &HashMap<String, Vec<u8>>,
) -> Result<ValidateReport, String> {
    let mut errors: Vec<ValidateError> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    let mut crc_checked = 0usize;

    if index.end_time_ns < index.start_time_ns {
        fail!(
            errors,
            "time.range",
            "包时间范围倒挂：start {} > end {}",
            index.start_time_ns,
            index.end_time_ns
        );
    }

    // 轨道：区间引用不越界
    for t in &index.tracks {
        if t.block_first as usize + t.block_count as usize > index.blocks.len() {
            fail!(
                errors,
                "track.block_range",
                "轨 {} 的块区间越界：{}+{} > {}",
                t.track_id,
                t.block_first,
                t.block_count,
                index.blocks.len()
            );
        }
        if t.gop_first as usize + t.gop_count as usize > index.gops.len() {
            fail!(
                errors,
                "track.gop_range",
                "轨 {} 的 GOP 区间越界：{}+{} > {}",
                t.track_id,
                t.gop_first,
                t.gop_count,
                index.gops.len()
            );
        }
        if t.frame_first + t.frame_count > index.frames.len() as u64 {
            fail!(
                errors,
                "track.frame_range",
                "轨 {} 的帧区间越界：{}+{} > {}",
                t.track_id,
                t.frame_first,
                t.frame_count,
                index.frames.len()
            );
        }
        for cid in &t.channel_ids {
            if !index.channels.iter().any(|c| c.channel_id == *cid) {
                fail!(
                    errors,
                    "track.channel_ref",
                    "轨 {} 引用了不存在的通道 {}",
                    t.track_id,
                    cid
                );
            }
        }
    }

    // 通道：schema/轨引用（schema_id=0 是「无 schema」的合法引用，与 MCAP 约定一致）
    for c in &index.channels {
        if c.schema_id != 0 && !index.schemas.iter().any(|s| s.schema_id == c.schema_id) {
            fail!(
                errors,
                "channel.schema_ref",
                "通道 {} 引用了不存在的 schema {}",
                c.channel_id,
                c.schema_id
            );
        }
        if c.track_id != xv_format::UNASSIGNED_TRACK
            && !index.tracks.iter().any(|t| t.track_id == c.track_id)
        {
            fail!(
                errors,
                "channel.track_ref",
                "通道 {} 引用了不存在的轨 {}",
                c.channel_id,
                c.track_id
            );
        }
    }

    // 块：pack 引用、时间、CRC（pack 可用时）
    for (bi, b) in index.blocks.iter().enumerate() {
        if b.start_time_ns > b.end_time_ns {
            fail!(
                errors,
                "block.time_range",
                "块 {} 时间倒挂：{} > {}",
                bi,
                b.start_time_ns,
                b.end_time_ns
            );
        }
        let path = match index.file_paths.get(b.pack_path_id as usize) {
            Some(p) => p,
            None => {
                fail!(
                    errors,
                    "block.pack_ref",
                    "块 {} 引用了不存在的 pack 路径 id {}",
                    bi,
                    b.pack_path_id
                );
                continue;
            }
        };
        let Some(pack) = packs.get(path) else {
            warnings.push(format!(
                "块 {}（{}）的 pack 未提供，跳过 CRC 校验",
                bi, path
            ));
            continue;
        };
        let Some(block_bytes) =
            pack.get(b.pack_offset as usize..(b.pack_offset + b.block_length) as usize)
        else {
            fail!(
                errors,
                "block.data_range",
                "块 {} 数据越界：{} @ {}+{} > pack 大小 {}",
                bi,
                path,
                b.pack_offset,
                b.block_length,
                pack.len()
            );
            continue;
        };
        // 完整性由块头两层 CRC 承载（索引里的 crc32 字段是占位，恒 0）：
        //   1) header_crc32：块头前 92 字节——BlockHeader::decode 自己核对；
        //   2) payload_crc32：未压缩负载（None 直接算；zstd 解压后算）。
        let header = match xv_format::BlockHeader::decode(block_bytes) {
            Ok(h) => h,
            Err(e @ xv_format::FormatError::HeaderCrcMismatch { .. }) => {
                fail!(
                    errors,
                    "block.header_crc",
                    "块 {} 块头 CRC 不匹配：{}",
                    bi,
                    e
                );
                continue;
            }
            Err(e) => {
                fail!(
                    errors,
                    "block.header_decode",
                    "块 {} 块头解码失败：{}",
                    bi,
                    e
                );
                continue;
            }
        };
        // 布局 [块头 96B][cell 表][负载][二级索引]：负载起点 = 96 + cell 表长度
        //（无 cell 表时 cell_table_offset 记 0，是「无表」标记而不是偏移）
        // 负载 CRC 覆盖「各 cell 解压后拼接」——按 cell 逐个校验（块头 96B + cell 表 + 负载）。
        // 无 cell 表的视频块：stored_size 即存储负载，直接算。
        let payload_start = 96 + header.cell_table_length as usize;
        let payload_end = payload_start + header.stored_size as usize;
        let Some(payload) = block_bytes.get(payload_start..payload_end) else {
            fail!(
                errors,
                "block.payload_range",
                "块 {} 负载区间越界：{}..{}",
                bi,
                payload_start,
                payload_end
            );
            continue;
        };
        if header.cell_table_length == 0 {
            if header.compression == xv_format::types::Compression::None
                && crc32(payload) != header.payload_crc32
            {
                fail!(errors, "block.payload_crc", "块 {} 负载 CRC 不匹配", bi);
            }
            crc_checked += 1;
            continue;
        }
        // 有 cell 表：逐 cell 解压拼接后核对 CRC
        let Ok(cells) = xv_format::decode_cell_table(
            &block_bytes[header.cell_table_offset as usize
                ..(header.cell_table_offset + header.cell_table_length) as usize],
            header.start_time_ns,
        ) else {
            fail!(errors, "block.cell_table", "块 {} cell 表解码失败", bi);
            continue;
        };
        let mut uncompressed: Vec<u8> = Vec::with_capacity(header.uncompressed_size as usize);
        let mut cell_ok = true;
        for cell in &cells {
            let start = payload_start + cell.payload_offset as usize;
            let Some(stored) = block_bytes.get(start..start + cell.stored_size as usize) else {
                fail!(errors, "block.cell_range", "块 {} cell 越界", bi);
                cell_ok = false;
                break;
            };
            match header.compression {
                xv_format::types::Compression::None => uncompressed.extend_from_slice(stored),
                xv_format::types::Compression::Zstd | xv_format::types::Compression::ZstdDict => {
                    match xv_playback1::zstd_decompress(stored) {
                        Ok(raw) => uncompressed.extend_from_slice(&raw),
                        Err(e) => {
                            fail!(
                                errors,
                                "block.cell_decompress",
                                "块 {} cell 解压失败：{}",
                                bi,
                                e
                            );
                            cell_ok = false;
                            break;
                        }
                    }
                }
                other => {
                    warnings.push(format!(
                        "块 {} 压缩方式 {:?} 不支持校验，跳过负载 CRC",
                        bi, other
                    ));
                    cell_ok = false;
                    break;
                }
            }
        }
        if cell_ok {
            crc_checked += 1;
            if crc32(&uncompressed) != header.payload_crc32 {
                fail!(errors, "block.payload_crc", "块 {} 负载 CRC 不匹配", bi);
            }
        }
    }

    Ok(ValidateReport {
        errors,
        warnings,
        tracks: index.tracks.len(),
        channels: index.channels.len(),
        blocks: index.blocks.len(),
        crc_checked,
    })
}

/// CRC32（与 xv-format 块记录同算法：标准 IEEE 802.3 多项式）。
fn crc32(data: &[u8]) -> u32 {
    let mut table = [0u32; 256];
    for (i, e) in table.iter_mut().enumerate() {
        let mut c = i as u32;
        for _ in 0..8 {
            c = if c & 1 != 0 {
                0xEDB8_8320 ^ (c >> 1)
            } else {
                c >> 1
            };
        }
        *e = c;
    }
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc = table[((crc ^ b as u32) & 0xff) as usize] ^ (crc >> 8);
    }
    crc ^ 0xFFFF_FFFF
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    /// golden fixture：真实索引 + pack 字节，CRC 一致 → 校验通过
    #[test]
    fn golden_package_passes() {
        let g = xv_format::fixtures::golden_package();
        let index = PackageIndex::decode(&g.index_bytes).unwrap();
        let packs: HashMap<String, Vec<u8>> = g
            .files
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        let report = validate(index, &packs).unwrap();
        assert!(report.errors.is_empty(), "{:?}", report.errors);
        assert!(report.tracks >= 1 && report.blocks >= 1 && report.crc_checked >= 1);
    }

    /// 篡改 pack 中一个字节 → CRC 校验抓住
    #[test]
    fn corrupted_block_crc_is_caught() {
        let g = xv_format::fixtures::golden_package();
        let index = PackageIndex::decode(&g.index_bytes).unwrap();
        let mut packs: HashMap<String, Vec<u8>> = g
            .files
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        // 确定性翻转：块 0 的 pack 内、首块负载区（96B 块头之后）的一个字节
        let b0 = &index.blocks[0];
        let p0 = index.file_paths[b0.pack_path_id as usize].clone();
        let at = b0.pack_offset as usize + 100; // 96B 块头之后、负载区之内
        packs.get_mut(&p0).unwrap()[at] ^= 0xff;
        let report = validate(index, &packs).unwrap();
        assert!(
            report.errors.iter().any(|e| e.code == "block.payload_crc"),
            "{:?}",
            report.errors
        );
    }

    /// 改坏块头（不动负载）：先被块头 CRC 抓住，码是 block.header_crc
    #[test]
    fn corrupted_block_header_is_coded() {
        let g = xv_format::fixtures::golden_package();
        let index = PackageIndex::decode(&g.index_bytes).unwrap();
        let mut packs: HashMap<String, Vec<u8>> = g
            .files
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        let b0 = &index.blocks[0];
        let p0 = index.file_paths[b0.pack_path_id as usize].clone();
        let at = b0.pack_offset as usize + 36; // 块头里的 message_count
        packs.get_mut(&p0).unwrap()[at] ^= 0xff;
        let report = validate(index, &packs).unwrap();
        assert_eq!(report.errors.len(), 1);
        assert_eq!(report.errors[0].code, "block.header_crc");
        assert!(report.errors[0].to_string().contains("[block.header_crc]"));
    }

    /// 缺 pack → warning（跳过 CRC）而不是错误
    #[test]
    fn missing_pack_is_warning_not_error() {
        let g = xv_format::fixtures::golden_package();
        let index = PackageIndex::decode(&g.index_bytes).unwrap();
        let report = validate(index, &HashMap::new()).unwrap();
        assert!(report.errors.is_empty(), "{:?}", report.errors);
        assert!(!report.warnings.is_empty());
        assert_eq!(report.crc_checked, 0);
    }
}
