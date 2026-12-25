//! xv-io：随机访问读取抽象。
//!
//! - `RandomAccessRead` trait：XVP 包（目录/bundle）与 MCAP 的统一读取入口，
//!   播放侧（预取器/块读取）只面向此接口；
//! - `MmapReader`：本地文件 mmap（零拷贝切片）；
//! - `HttpRangeReader`：HTTP Range 读取，含**请求合并**（相邻小读取合并为一次
//!   Range 请求，减少 RTT 放大）与最小读取粒度（模拟 v1 CachedFilelike 的语义，
//!   但无需其复杂 LRU——索引已在内存，读取模式高度局部化）。
//!
//! wasm32 目标下 HTTP 由 JS 注入回调实现（xv-wasm 提供 fetch 桥），本 crate
//! 的 native 路径直接使用 std TcpStream 的最小 HTTP 客户端（零依赖，支持
//! Range/ETag/Content-Length；HTTPS 场景由 xv-desktop 的 reqwest 实现覆盖）。

pub mod http;
pub mod mmap;
pub mod player;

pub use http::HttpRangeReader;
pub use mmap::MmapReader;
pub use player::{SeekSnapshot, XvpPlayer};

/// 随机访问读取：所有数据源的统一接口。
pub trait RandomAccessRead {
    /// 读取 [offset, offset+buf.len()) 到 buf；越界返回错误。
    fn read_at(&mut self, offset: u64, buf: &mut [u8]) -> xv_format::Result<()>;

    /// 数据总长度（未知长度返回 None，如流式源）。
    fn len(&self) -> Option<u64>;

    fn is_empty(&self) -> Option<bool> {
        self.len().map(|l| l == 0)
    }

    /// 读取指定区间为新缓冲（便捷方法）。
    fn read_range(&mut self, offset: u64, len: u64) -> xv_format::Result<Vec<u8>> {
        let mut buf = vec![0u8; len as usize];
        self.read_at(offset, &mut buf)?;
        Ok(buf)
    }
}

impl<T: RandomAccessRead> RandomAccessRead for &mut T {
    fn read_at(&mut self, offset: u64, buf: &mut [u8]) -> xv_format::Result<()> {
        (**self).read_at(offset, buf)
    }
    fn len(&self) -> Option<u64> {
        (**self).len()
    }
}

/// 目录包读取器：文件级随机访问（manifest/index/pack 路径 -> 偏移）。
pub struct DirPackageReader {
    files: std::collections::HashMap<String, MmapReader>,
}

impl DirPackageReader {
    /// 打开目录包：惰性 mmap（首次访问该文件时映射）。
    pub fn open(root: &std::path::Path) -> xv_format::Result<Self> {
        if !root.join("index.bin").is_file() {
            return Err(xv_format::FormatError::InconsistentIndex(format!(
                "不是 XVP 目录包（缺 index.bin）：{}",
                root.display()
            )));
        }
        Ok(Self {
            files: std::collections::HashMap::new(),
        })
    }

    fn file(&mut self, root: &std::path::Path, name: &str) -> xv_format::Result<&MmapReader> {
        if !self.files.contains_key(name) {
            let path = root.join(name);
            let reader = MmapReader::open(&path).map_err(|e| {
                xv_format::FormatError::InconsistentIndex(format!(
                    "包文件缺失或不可读：{}（{e}）",
                    path.display()
                ))
            })?;
            self.files.insert(name.to_string(), reader);
        }
        Ok(self.files.get(name).unwrap())
    }

    pub fn read_file_at(
        &mut self,
        root: &std::path::Path,
        name: &str,
        offset: u64,
        buf: &mut [u8],
    ) -> xv_format::Result<()> {
        let file = self.file(root, name)?;
        let bytes = file
            .as_bytes()
            .get(offset as usize..(offset as usize + buf.len()))
            .ok_or(xv_format::FormatError::UnexpectedEof)?;
        buf.copy_from_slice(bytes);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dir_reader_requires_index() {
        let tmp = std::env::temp_dir();
        assert!(DirPackageReader::open(&tmp).is_err());
    }
}
