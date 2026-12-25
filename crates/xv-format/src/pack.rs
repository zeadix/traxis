//! Pack 文件（XVPAK002）：单轨块的顺序拼接容器（规范 §4）。
//!
//! 8 字节 magic 后即块序列，无 footer。M0 提供内存版写入器；
//! 文件级写入（.partial + fsync + rename 原子发布）在 xv-convert 中实现。

use crate::error::{FormatError, Result};
use crate::types::PACK_MAGIC;

/// 校验 pack 文件头（magic + 版本位）。
pub fn validate_pack(bytes: &[u8]) -> Result<()> {
    if bytes.len() < crate::types::PACK_HEADER_LENGTH {
        return Err(FormatError::UnexpectedEof);
    }
    if bytes[..8] != PACK_MAGIC {
        return Err(FormatError::InvalidMagic);
    }
    Ok(())
}

/// 内存版 pack 写入器（测试与小块场景；转换器使用文件版）。
#[derive(Debug, Default)]
pub struct PackWriter {
    buf: Vec<u8>,
}

impl PackWriter {
    pub fn new() -> Self {
        Self {
            buf: PACK_MAGIC.to_vec(),
        }
    }

    /// 追加一个块，返回块在 pack 内的字节偏移（绝对）。
    pub fn append_block(&mut self, block: &[u8]) -> u64 {
        let offset = self.buf.len() as u64;
        self.buf.extend_from_slice(block);
        offset
    }

    pub fn len(&self) -> u64 {
        self.buf.len() as u64
    }

    pub fn is_empty(&self) -> bool {
        self.buf.len() == crate::types::PACK_HEADER_LENGTH
    }

    pub fn as_bytes(&self) -> &[u8] {
        &self.buf
    }

    pub fn into_bytes(self) -> Vec<u8> {
        self.buf
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appends_and_validates() {
        let mut w = PackWriter::new();
        let off0 = w.append_block(b"hello block zero");
        let off1 = w.append_block(b"second");
        assert_eq!(off0, 8);
        assert_eq!(off1, 8 + "hello block zero".len() as u64);
        let bytes = w.into_bytes();
        assert!(validate_pack(&bytes).is_ok());
        assert_eq!(&bytes[8..8 + 16], b"hello block zero");

        let mut bad = bytes.clone();
        bad[3] ^= 0xff;
        assert!(matches!(
            validate_pack(&bad),
            Err(FormatError::InvalidMagic)
        ));
        assert!(validate_pack(&bytes[..7]).is_err());
    }
}
