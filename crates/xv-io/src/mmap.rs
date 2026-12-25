//! 本地文件 mmap 读取器（零拷贝切片借用）。

use crate::RandomAccessRead;
use std::fs::File;
use std::path::Path;

pub struct MmapReader {
    mmap: memmap2::Mmap,
    len: u64,
}

impl MmapReader {
    pub fn open(path: &Path) -> std::io::Result<Self> {
        let file = File::open(path)?;
        let len = file.metadata()?.len();
        // 空文件 mmap 会失败，特判
        if len == 0 {
            return Ok(Self {
                mmap: unsafe { memmap2::Mmap::map(&File::open(path)?)? },
                len: 0,
            });
        }
        Ok(Self {
            mmap: unsafe { memmap2::Mmap::map(&file)? },
            len,
        })
    }

    /// 直接借用底层切片（调用方可零拷贝解析）。
    pub fn as_bytes(&self) -> &[u8] {
        &self.mmap
    }

    pub fn len(&self) -> u64 {
        self.len
    }

    pub fn is_empty(&self) -> bool {
        self.len == 0
    }
}

impl RandomAccessRead for MmapReader {
    fn read_at(&mut self, offset: u64, buf: &mut [u8]) -> xv_format::Result<()> {
        let start = offset as usize;
        let end = start + buf.len();
        let bytes = self
            .mmap
            .get(start..end)
            .ok_or(xv_format::FormatError::UnexpectedEof)?;
        buf.copy_from_slice(bytes);
        Ok(())
    }

    fn len(&self) -> Option<u64> {
        Some(self.len)
    }
}
