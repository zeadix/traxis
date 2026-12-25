//! ROS1 bag chunk 解压（none / lz4 / bz2）。
//!
//! chunk 记录的数据部分 = 压缩后的完整记录序列（每条仍是 u32 头长 + 头 + u32 数据长 + 数据）。

use crate::bag::{BagReader, BagRecord};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Compression {
    None,
    Lz4,
    Bz2,
    Unsupported,
}

impl Compression {
    pub fn from_name(s: &str) -> Compression {
        match s.to_ascii_lowercase().as_str() {
            "" | "none" => Compression::None,
            "lz4" => Compression::Lz4,
            "bz2" | "bzip2" => Compression::Bz2,
            _ => Compression::Unsupported,
        }
    }
    pub fn as_str(&self) -> &'static str {
        match self {
            Compression::None => "none",
            Compression::Lz4 => "lz4",
            Compression::Bz2 => "bz2",
            Compression::Unsupported => "unsupported",
        }
    }
}

/// 解压 chunk 数据。
pub fn decompress(kind: Compression, data: &[u8]) -> Result<Vec<u8>, String> {
    match kind {
        Compression::None => Ok(data.to_vec()),
        Compression::Lz4 => {
            // rosbag 的 lz4 是 **frame** 格式（rosbags/rosbag 官方实现）；
            // 少数写入器用 block+size 前缀 → 依次回退。
            use std::io::Read as _;
            let mut out = Vec::new();
            if lz4_flex::frame::FrameDecoder::new(data)
                .read_to_end(&mut out)
                .is_ok()
                && !out.is_empty()
            {
                return Ok(out);
            }
            lz4_flex::block::decompress_size_prepended(data)
                .map_err(|e| format!("lz4 解压失败（frame+block 均失败）：{e}"))
        }
        #[cfg(feature = "bz2")]
        Compression::Bz2 => {
            use std::io::Read;
            let mut out = Vec::new();
            bzip2_rs::DecoderReader::new(data)
                .read_to_end(&mut out)
                .map_err(|e| format!("bz2 解压失败：{e}"))?;
            Ok(out)
        }
        #[cfg(not(feature = "bz2"))]
        Compression::Bz2 => Err("当前构建未启用 bz2 支持（wasm 目标）".into()),
        Compression::Unsupported => Err("不支持的压缩格式".into()),
    }
}

/// 解析 chunk 记录 → (compression, records)。
pub fn parse_chunk(rec: &BagRecord) -> Result<(Compression, Vec<BagRecord>), String> {
    let f = rec.fields();
    let comp = f
        .iter()
        .find(|(n, _)| n == "compression")
        .map(|(_, v)| Compression::from_name(&String::from_utf8_lossy(v)))
        .unwrap_or(Compression::None);
    let raw = decompress(comp, &rec.data)?;
    // 解压后是记录序列
    let mut out = Vec::new();
    let mut r = BagReader::new_raw(std::io::Cursor::new(raw))?;
    while let Some(rr) = r.next_merged_record()? {
        out.push(rr);
    }
    Ok((comp, out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compression_names() {
        assert_eq!(Compression::from_name("lz4"), Compression::Lz4);
        assert_eq!(Compression::from_name("bz2"), Compression::Bz2);
        assert_eq!(Compression::from_name("none"), Compression::None);
        assert_eq!(Compression::from_name("zstd"), Compression::Unsupported);
    }

    #[test]
    fn lz4_roundtrip() {
        let data = b"hello hello hello hello".to_vec();
        let packed = lz4_flex::compress_prepend_size(&data);
        assert_eq!(decompress(Compression::Lz4, &packed).unwrap(), data);
    }

    #[cfg(feature = "bz2")]
    #[test]
    fn bz2_decode() {
        // 预生成的 bz2 流（python3 -m bz2 压缩 "bzip payload payload"）；
        // bzip2-rs 只提供解码器，编码用外部向量
        let enc: Vec<u8> = [
            0x42, 0x5a, 0x68, 0x39, 0x31, 0x41, 0x59, 0x26, 0x53, 0x59, 0xcc, 0xca, 0x2c, 0x7c,
            0x00, 0x00, 0x03, 0x11, 0x80, 0x40, 0x00, 0x34, 0x24, 0xc0, 0x30, 0x20, 0x00, 0x31,
            0x00, 0x30, 0x12, 0xa3, 0x4c, 0x1e, 0xa9, 0x93, 0x84, 0x11, 0x22, 0x88, 0xe9, 0x43,
            0xf1, 0x77, 0x24, 0x53, 0x85, 0x09, 0x0c, 0xcc, 0xa2, 0xc7, 0xc0,
        ]
        .to_vec();
        assert_eq!(
            decompress(Compression::Bz2, &enc).unwrap(),
            b"bzip payload payload"
        );
    }
}
