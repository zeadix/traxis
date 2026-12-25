//! 导出器：数值序列 / 原始消息 -> CSV / JSONL。
//!
//! 行数据由调用方产生（块遍历在各 crate 中），本模块负责格式化与写盘。

use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;

/// CSV 转义（RFC 4180：含逗号/引号/换行时加引号并翻倍引号）。
pub fn csv_field(s: &str) -> String {
    if s.contains(',') || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

/// 数值序列 CSV 写入器（time_ns,value 两列）。
pub struct CsvSeriesWriter {
    writer: BufWriter<File>,
}

impl CsvSeriesWriter {
    pub fn create(path: &Path, header: &[&str]) -> std::io::Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut writer = BufWriter::new(File::create(path)?);
        writer.write_all(header.join(",").as_bytes())?;
        writer.write_all(b"\n")?;
        Ok(Self { writer })
    }

    pub fn row(&mut self, fields: &[String]) -> std::io::Result<()> {
        let line = fields
            .iter()
            .map(|f| csv_field(f))
            .collect::<Vec<_>>()
            .join(",");
        self.writer.write_all(line.as_bytes())?;
        self.writer.write_all(b"\n")
    }

    pub fn finish(mut self) -> std::io::Result<()> {
        self.writer.flush()?;
        self.writer.get_ref().sync_all()
    }
}

/// JSONL 行写入（完整消息导出）。
pub struct JsonlWriter {
    writer: BufWriter<File>,
}

impl JsonlWriter {
    pub fn create(path: &Path) -> std::io::Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        Ok(Self {
            writer: BufWriter::new(File::create(path)?),
        })
    }

    pub fn line(&mut self, json: &str) -> std::io::Result<()> {
        self.writer.write_all(json.as_bytes())?;
        self.writer.write_all(b"\n")
    }

    pub fn finish(mut self) -> std::io::Result<()> {
        self.writer.flush()?;
        self.writer.get_ref().sync_all()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csv_escaping() {
        assert_eq!(csv_field("plain"), "plain");
        assert_eq!(csv_field("a,b"), "\"a,b\"");
        assert_eq!(csv_field("say \"hi\""), "\"say \"\"hi\"\"\"");
        assert_eq!(csv_field("line\nbreak"), "\"line\nbreak\"");
    }

    #[test]
    fn csv_writer_rows() {
        let dir = std::env::temp_dir().join(format!("xv_query_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("out.csv");
        let mut w = CsvSeriesWriter::create(&path, &["time_ns", "value"]).unwrap();
        w.row(&["1000".into(), "3.5".into()]).unwrap();
        w.row(&["2000".into(), "a,b".into()]).unwrap();
        w.finish().unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(text, "time_ns,value\n1000,3.5\n2000,\"a,b\"\n");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
