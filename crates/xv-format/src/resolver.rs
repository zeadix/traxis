//! PackResolver：双外壳寻址适配。
//!
//! `xv-format` 及其上全部代码只面向 `PackResolver`，对目录包/bundle 外壳无感知。
//! M0 定义 trait 与内存实现（读取器实现由 xv-io / xv-bundle 提供）。

use crate::error::Result;

/// 从某个包（两种外壳之一）读取字节区间 [offset, offset+len)。
pub trait PackResolver {
    /// 按 index.file_paths 的下标读取。
    fn read_at(&mut self, file_path_id: u64, offset: u64, len: u64) -> Result<Vec<u8>>;

    /// 数据源描述（诊断用）。
    fn describe(&self) -> String;
}

/// 内存实现：测试与小数据场景。
pub struct MemoryResolver {
    /// file_path_id -> 文件内容。
    files: Vec<Vec<u8>>,
}

impl MemoryResolver {
    pub fn new(files: Vec<Vec<u8>>) -> Self {
        Self { files }
    }
}

impl PackResolver for MemoryResolver {
    fn read_at(&mut self, file_path_id: u64, offset: u64, len: u64) -> Result<Vec<u8>> {
        let file = self.files.get(file_path_id as usize).ok_or(
            crate::error::FormatError::InconsistentIndex(format!(
                "file_path_id {file_path_id} out of range"
            )),
        )?;
        let start = offset as usize;
        let end = start + len as usize;
        let slice = file
            .get(start..end)
            .ok_or(crate::error::FormatError::UnexpectedEof)?;
        Ok(slice.to_vec())
    }

    fn describe(&self) -> String {
        format!("memory resolver ({} files)", self.files.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_ranges() {
        let r = MemoryResolver::new(vec![b"0123456789".to_vec(), b"abcdef".to_vec()]);
        let mut r = r;
        assert_eq!(r.read_at(0, 2, 3).unwrap(), b"234");
        assert_eq!(r.read_at(1, 4, 2).unwrap(), b"ef");
        assert!(r.read_at(2, 0, 1).is_err()); // 越界文件
        assert!(r.read_at(0, 8, 3).is_err()); // 越界读取
        assert_eq!(r.describe(), "memory resolver (2 files)");
    }
}
