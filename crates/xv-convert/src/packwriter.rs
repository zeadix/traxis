//! 文件级 pack 写入器：块顺序追加、128MiB 目标滚动、.partial + fsync + rename。
//! F3：内存 sink（PackStore 共享库）——wasm/转换管线零临时文件。

use std::fs::{File, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use xv_format::types::PACK_MAGIC;

/// F3：内存 pack 库（PackFileWriter 的 Mem sink 落这里；管线结束 take_files）
#[derive(Clone, Default)]
pub struct PackStore(Arc<Mutex<PackFiles>>);

/// 内存 pack 库里的文件：路径 → 内容。
pub type PackFiles = Vec<(String, Vec<u8>)>;

impl PackStore {
    pub fn new() -> Self {
        Self(Arc::new(Mutex::new(Vec::new())))
    }

    pub(crate) fn push(&self, rel: String, data: Vec<u8>) {
        self.0.lock().unwrap().push((rel, data));
    }

    /// 当前库存字节数（累计文件大小）
    pub fn total_bytes(&self) -> u64 {
        self.0
            .lock()
            .unwrap()
            .iter()
            .map(|(_, d)| d.len() as u64)
            .sum()
    }

    /// 取出全部 pack（相对路径, 字节）。
    pub fn take_files(&self) -> Vec<(String, Vec<u8>)> {
        std::mem::take(&mut self.0.lock().unwrap())
    }
}

/// 滚动目标之后的块仍写入当前 pack（与 v1 一致：新 pack 只在追加前判定）。
pub struct PackFileWriter {
    sink: PackSink,
    track_id: u32,
    pack_index: u32,
    file: Option<BufWriter<File>>,
    mem: Option<Vec<u8>>,
    /// 相对包路径（最终名，不含 .partial）。
    rel_path: String,
    len: u64,
    target: u64,
    finished: Vec<(String, u64)>,
}

enum PackSink {
    File { staging: PathBuf },
    Mem(PackStore),
}

impl PackFileWriter {
    pub fn new(staging: &Path, track_id: u32, target_bytes: u64) -> Self {
        Self {
            sink: PackSink::File {
                staging: staging.to_path_buf(),
            },
            track_id,
            pack_index: 0,
            file: None,
            mem: None,
            rel_path: String::new(),
            len: 0,
            target: target_bytes.max(1024 * 1024),
            finished: Vec::new(),
        }
    }

    /// F3：内存 sink（不落任何临时文件）。
    pub fn new_mem(store: PackStore, track_id: u32, target_bytes: u64) -> Self {
        Self {
            sink: PackSink::Mem(store),
            track_id,
            pack_index: 0,
            file: None,
            mem: None,
            rel_path: String::new(),
            len: 0,
            target: target_bytes.max(1024 * 1024),
            finished: Vec::new(),
        }
    }

    fn pack_name(&self) -> String {
        format!(
            "tracks/track-{:03}-pack-{:05}.bin",
            self.track_id, self.pack_index
        )
    }

    fn open_new(&mut self) -> std::io::Result<()> {
        self.rel_path = self.pack_name();
        match &self.sink {
            PackSink::File { staging } => {
                let full = staging.join(&self.rel_path);
                std::fs::create_dir_all(full.parent().unwrap())?;
                let mut f = OpenOptions::new()
                    .create(true)
                    .write(true)
                    .truncate(true)
                    .open(full.with_extension("bin.partial"))?;
                f.write_all(&PACK_MAGIC)?;
                // Buffer small signal blocks. Camera and lidar blocks larger
                // than a cell write directly without a MiB copy per track.
                self.file = Some(BufWriter::with_capacity(
                    xv_format::types::MAX_CELL_UNCOMPRESSED,
                    f,
                ));
            }
            PackSink::Mem(_) => {
                self.mem = Some(PACK_MAGIC.to_vec());
            }
        }
        self.len = PACK_MAGIC.len() as u64;
        Ok(())
    }

    /// 追加块，返回 (最终相对路径, pack 内偏移)。
    pub fn append_block(&mut self, block: &[u8]) -> std::io::Result<(String, u64)> {
        // 打开条件按 sink 判别：File 看句柄、Mem 看缓冲（file 在 Mem 模式恒为 None，
        // 若只判 file 会在每次追加时重开并清空缓冲）
        let open = match &self.sink {
            PackSink::File { .. } => self.file.is_none(),
            PackSink::Mem(_) => self.mem.is_none(),
        };
        if open {
            self.open_new()?;
        }
        if self.len + block.len() as u64 > self.target && self.len > PACK_MAGIC.len() as u64 {
            self.close_current()?;
            self.pack_index += 1;
            self.open_new()?;
        }
        let offset = self.len;
        match (&self.sink, self.file.as_mut(), self.mem.as_mut()) {
            (PackSink::File { .. }, Some(f), _) => f.write_all(block)?,
            (PackSink::Mem(_), _, Some(v)) => v.extend_from_slice(block),
            _ => return Err(std::io::Error::other("pack 未打开")),
        }
        self.len += block.len() as u64;
        Ok((self.rel_path.clone(), offset))
    }

    fn close_current(&mut self) -> std::io::Result<()> {
        match self.sink {
            PackSink::File { staging: _ } => {
                if let Some(mut f) = self.file.take() {
                    f.flush()?;
                    f.get_ref().sync_all()?;
                    drop(f);
                    let full = match &self.sink {
                        PackSink::File { staging } => staging.join(&self.rel_path),
                        PackSink::Mem(_) => unreachable!(),
                    };
                    let partial = full.with_extension("bin.partial");
                    std::fs::rename(&partial, &full)?;
                    self.finished.push((self.rel_path.clone(), self.len));
                }
            }
            PackSink::Mem(ref store) => {
                if let Some(v) = self.mem.take() {
                    store.push(self.rel_path.clone(), v);
                    self.finished.push((self.rel_path.clone(), self.len));
                }
            }
        }
        Ok(())
    }

    /// 关闭并落盘当前 pack；没有任何块时删除空 pack。
    pub fn finish(mut self) -> std::io::Result<Vec<(String, u64)>> {
        let had_blocks = self.len > PACK_MAGIC.len() as u64;
        if had_blocks {
            self.close_current()?;
        } else {
            match &self.sink {
                PackSink::File { staging } => {
                    if let Some(f) = self.file.take() {
                        drop(f);
                        let full = staging.join(&self.rel_path);
                        let _ = std::fs::remove_file(full.with_extension("bin.partial"));
                    }
                }
                PackSink::Mem(_) => {
                    self.file = None;
                    self.mem = None;
                }
            }
        }
        Ok(self.finished)
    }

    pub fn current_rel_path(&self) -> &str {
        &self.rel_path
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mem_sink_accumulates() {
        let store = PackStore::new();
        let mut w = PackFileWriter::new_mem(store.clone(), 7, 1 << 20);
        for i in 0..5u32 {
            let n = 1000u64 + i as u64;
            let block = vec![7u8; n as usize];
            let (rel, off) = w.append_block(&block).unwrap();
            assert_eq!(rel, "tracks/track-007-pack-00000.bin");
            let expected_off = 8u64 + (0..i as u64).map(|k| 1000u64 + k).sum::<u64>();
            assert_eq!(off, expected_off);
        }
        let packs = w.finish().unwrap();
        assert_eq!(packs.len(), 1);
        let files = store.take_files();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].0, "tracks/track-007-pack-00000.bin");
        assert_eq!(
            files[0].1.len(),
            8 + 1000 * 5 + 10,
            "内存 sink 应累计全部块"
        );
    }

    #[test]
    fn direct_writes_flush_small_blocks_and_preserve_rollover_offsets() {
        use xv_format::types::MAX_CELL_UNCOMPRESSED;

        let dir = std::env::temp_dir().join(format!("xv_direct_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut writer = PackFileWriter::new(&dir, 3, 1 << 20);
        let store = PackStore::new();
        let mut reference = PackFileWriter::new_mem(store.clone(), 3, 1 << 20);
        for (i, len) in [19, MAX_CELL_UNCOMPRESSED + 17, 37, 1 << 20, 5]
            .into_iter()
            .enumerate()
        {
            let block = vec![i as u8; len];
            assert_eq!(
                writer.append_block(&block).unwrap(),
                reference.append_block(&block).unwrap()
            );
            let file = writer.file.as_ref().unwrap();
            assert_eq!(file.capacity(), MAX_CELL_UNCOMPRESSED);
            if len > file.capacity() {
                assert!(file.buffer().is_empty());
            }
        }
        let packs = writer.finish().unwrap();
        assert_eq!(packs.len(), 3);
        assert_eq!(packs, reference.finish().unwrap());
        for (name, bytes) in store.take_files() {
            assert_eq!(std::fs::read(dir.join(name)).unwrap(), bytes);
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn file_sink_accumulates_same() {
        let dir = std::env::temp_dir().join(format!("xv_packw_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut w = PackFileWriter::new(&dir, 7, 1 << 20);
        for i in 0..5u32 {
            let block = vec![7u8; 1000 + i as usize];
            w.append_block(&block).unwrap();
        }
        w.finish().unwrap();
        let data = std::fs::read(dir.join("tracks/track-007-pack-00000.bin")).unwrap();
        assert_eq!(data.len(), 8 + 1000 * 5 + 10);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
