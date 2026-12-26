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

use crate::package::Package;
use std::collections::HashMap;
use std::path::Path;
use xv_format::PackageIndex;

/// Reuse the native decoder across cells. Keep the bulk path independent of
/// untrusted size claims. Unusually large cells are checked in bounded slices.
#[derive(Default)]
struct CellVerifier {
    decoder: Option<zstd::bulk::Decompressor<'static>>,
    scratch: Vec<u8>,
}

impl CellVerifier {
    fn verify(&mut self, stored: &[u8], size: u64, mut crc: u32) -> std::io::Result<u32> {
        use std::io::{Error, ErrorKind, Read};
        use zstd::zstd_safe::{find_frame_compressed_size, get_frame_content_size};
        const BULK_LIMIT: u64 = 4 * 1024 * 1024;
        let invalid = || Error::new(ErrorKind::InvalidData, "invalid zstd cell size or frame");
        if find_frame_compressed_size(stored) != Ok(stored.len()) {
            return Err(invalid());
        }
        let declared = get_frame_content_size(stored).map_err(|_| invalid())?;
        if declared.is_some_and(|n| n != size) {
            return Err(invalid());
        }
        if size <= BULK_LIMIT {
            self.scratch.clear();
            self.scratch.reserve_exact(size as usize);
            let n = self
                .decoder
                .get_or_insert_with(Default::default)
                .decompress_to_buffer(stored, &mut self.scratch)?;
            if n as u64 != size {
                return Err(invalid());
            }
            return Ok(xv_format::crc::extend_payload(crc, &self.scratch));
        }
        let mut reader = zstd::stream::read::Decoder::with_buffer(stored)?;
        reader.window_log_max(27)?;
        self.scratch.resize(128 * 1024, 0);
        let mut left = size;
        loop {
            let n = reader.read(&mut self.scratch)?;
            if n == 0 {
                return if left == 0 { Ok(crc) } else { Err(invalid()) };
            }
            left = left.checked_sub(n as u64).ok_or_else(invalid)?;
            crc = xv_format::crc::extend_payload(crc, &self.scratch[..n]);
        }
    }
}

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
    validate_path(root, None)
}

/// Native validation never materializes an entire pack or ZIP. A missing file is
/// a hard failure here; the in-memory partial validator still reports a warning.
pub fn validate_path(root: &Path, source: Option<&Path>) -> Result<ValidateReport, String> {
    let pkg = Package::open(root)?;
    pkg.verify_entries()?;
    let manifest = pkg.manifest("")?;
    if let Some(path) = source {
        let hash = xv_convert::source_sha256(path).map_err(|e| e.to_string())?;
        if manifest["source"]["full_sha256"] != hash {
            return Err("source SHA-256 mismatch or missing".to_string());
        }
    }
    let mut report = validate_files(&pkg, "", &manifest)?;
    if let Some(tag) = manifest.get("cameraPreview") {
        let sub = pkg.manifest("preview/")?;
        if tag["id"].as_str().is_none_or(str::is_empty)
            || tag["id"] != sub["previewOf"]["id"]
            || manifest["time"] != sub["time"]
        {
            return Err("preview identity or time mismatch".to_string());
        }
        let preview = validate_files(&pkg, "preview/", &sub)?;
        if !preview.errors.is_empty() || preview.crc_checked != preview.blocks {
            return Err(format!("invalid camera preview: {:?}", preview.errors));
        }
        report.warnings.extend(preview.warnings);
    }
    Ok(report)
}

fn validate_files(
    pkg: &Package,
    prefix: &str,
    manifest: &serde_json::Value,
) -> Result<ValidateReport, String> {
    if let Some(digest) = manifest["source"]["auxiliary_sha256"].as_str() {
        pkg.auxiliary(prefix, digest)?;
    }
    let index = pkg.index(prefix)?;
    let total = index
        .blocks
        .iter()
        .try_fold(0u64, |n, b| n.checked_add(b.message_count))
        .ok_or("message count overflow")?;
    for path in ["/message_count", "/source/message_count"] {
        if let Some(declared) = manifest.pointer(path) {
            let expected = declared
                .as_u64()
                .or_else(|| declared.as_str()?.parse().ok());
            if expected != Some(total) {
                return Err(format!("manifest {path} does not match index ({total})"));
            }
        }
    }
    validate_with(index, |name, offset, len| {
        pkg.read(&format!("{prefix}{name}"), Some((offset, len)))
            .map(Some)
    })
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
    validate_with(index, |path, offset, len| {
        let Some(pack) = packs.get(path) else {
            return Ok(None);
        };
        let end = offset.checked_add(len).ok_or("pack range overflow")?;
        pack.get(offset as usize..end as usize)
            .map(|b| Some(b.to_vec()))
            .ok_or_else(|| format!("invalid pack range: {path}"))
    })
}

fn validate_with(
    index: PackageIndex,
    mut read: impl FnMut(&str, u64, u64) -> Result<Option<Vec<u8>>, String>,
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
        if t.frame_first.saturating_add(t.frame_count) > index.frames.len() as u64 {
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

    let mut verifier = CellVerifier::default();
    #[cfg(target_os = "linux")]
    let mut share = xv_convert::CpuShare::new();
    // 块：pack 引用、时间、CRC（pack 可用时）
    for (bi, b) in index.blocks.iter().enumerate() {
        #[cfg(target_os = "linux")]
        xv_convert::CpuShare::checkpoint(&mut share);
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
        let bytes = match read(path, b.pack_offset, b.block_length) {
            Ok(Some(b)) => b,
            Ok(None) => {
                warnings.push(format!("块 {bi}（{path}）的 pack 未提供，跳过 CRC 校验"));
                continue;
            }
            Err(e) => {
                fail!(errors, "block.data_range", "块 {bi} 数据不可用：{e}");
                continue;
            }
        };
        let block_bytes = bytes.as_slice();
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
        if header.message_count as u64 != b.message_count {
            fail!(errors, "block.message_count", "块 {bi} 消息数与索引不一致");
            continue;
        }
        let payload_start = 96usize.saturating_add(header.cell_table_length as usize);
        let payload_end = payload_start.saturating_add(header.stored_size as usize);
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
                && xv_format::crc::extend_payload(0, payload) != header.payload_crc32
            {
                fail!(errors, "block.payload_crc", "块 {} 负载 CRC 不匹配", bi);
            }
            crc_checked += 1;
            continue;
        }
        // 有 cell 表：逐 cell 解压拼接后核对 CRC
        if header.cell_table_offset != 96 {
            fail!(errors, "block.cell_table", "块 {bi} cell 表偏移无效");
            continue;
        }
        let Ok(cells) =
            xv_format::decode_cell_table(&block_bytes[96..payload_start], header.start_time_ns)
        else {
            fail!(errors, "block.cell_table", "块 {bi} cell 表解码失败");
            continue;
        };
        let mut crc = 0;
        let mut decoded = 0u64;
        let mut cell_ok = true;
        for cell in &cells {
            if cell.uncompressed_size > header.uncompressed_size.saturating_sub(decoded) {
                fail!(errors, "block.cell_range", "块 {bi} cell 解压大小越界");
                cell_ok = false;
                break;
            }
            let start = cell.payload_offset as usize;
            let Some(stored) = payload.get(start..start.saturating_add(cell.stored_size as usize))
            else {
                fail!(errors, "block.cell_range", "块 {} cell 越界", bi);
                cell_ok = false;
                break;
            };
            match header.compression {
                xv_format::types::Compression::None => {
                    decoded = decoded.saturating_add(stored.len() as u64);
                    crc = xv_format::crc::extend_payload(crc, stored);
                }
                xv_format::types::Compression::Zstd | xv_format::types::Compression::ZstdDict => {
                    match verifier.verify(stored, cell.uncompressed_size, crc) {
                        Ok(value) => {
                            decoded += cell.uncompressed_size;
                            crc = value;
                        }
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
            if crc != header.payload_crc32 || decoded != header.uncompressed_size {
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn compressed_cells_check_size_boundaries_and_frame_completion() {
        use xv_format::crc::extend_payload;
        let mut verifier = CellVerifier::default();
        let mut actual = 0;
        let mut expected = 0;
        for size in [0, 37, 4 * 1024 * 1024, 4 * 1024 * 1024 + 1, 3] {
            let input = vec![42; size];
            let frame = zstd::bulk::compress(&input, 1).unwrap();
            let size = size as u64;
            let mut extra = frame.clone();
            extra.extend_from_slice(&frame);
            assert!(verifier.verify(&extra, size * 2, actual).is_err());
            assert!(verifier
                .verify(&frame[..frame.len() - 1], size, actual)
                .is_err());
            assert!(verifier.verify(&frame, u64::MAX, actual).is_err());
            actual = verifier.verify(&frame, size, actual).unwrap();
            expected = extend_payload(expected, &input);
            assert_eq!(actual, expected);
        }
        let bytes = vec![32; 4 * 1024 * 1024 + 3];
        let frame = zstd::stream::encode_all(&bytes[..], 1).unwrap();
        assert!(zstd::zstd_safe::get_frame_content_size(&frame)
            .unwrap()
            .is_none());
        for size in [7, bytes.len() as u64 - 1, u64::MAX] {
            assert!(verifier.verify(&frame, size, actual).is_err());
        }
        assert_eq!(
            verifier.verify(&frame, bytes.len() as u64, actual).unwrap(),
            extend_payload(expected, &bytes)
        );
        assert!(verifier.scratch.capacity() <= 4 * 1024 * 1024);
    }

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
