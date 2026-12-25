//! HTTP Range 读取器：零依赖最小 HTTP/1.1 客户端（TcpStream）。
//!
//! 设计：
//! - **请求合并**：相邻读取（一次块读取的多次 read_at 调用，或索引解码的密集小读取）
//!   合并为单次 Range 请求——读取先入队，`flush` 时按 gap 阈值合并；
//! - **最小读取粒度**：单次请求至少 `min_request`（默认 256KiB），摊薄 RTT；
//! - ETag/Content-Length 缓存；不支持 Range 的服务器返回明确错误。
//!
//! 安全边界：仅 HTTP（局域网/localhost 数据服务）；HTTPS 由桌面版 reqwest 路径覆盖。

use crate::RandomAccessRead;
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::Duration;

#[derive(Debug)]
pub enum HttpError {
    InvalidUrl(String),
    Unsupported(String),
    Status { code: u16, body: String },
    NoRangeSupport,
    Io(std::io::Error),
}

impl std::fmt::Display for HttpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidUrl(u) => write!(f, "无效 URL：{u}"),
            Self::Unsupported(m) => write!(f, "不支持：{m}"),
            Self::Status { code, body } => write!(
                f,
                "HTTP {code}：{}",
                body.chars().take(200).collect::<String>()
            ),
            Self::NoRangeSupport => write!(f, "服务器不支持 Range 请求"),
            Self::Io(e) => write!(f, "网络错误：{e}"),
        }
    }
}

fn err(msg: impl Into<String>) -> xv_format::FormatError {
    xv_format::FormatError::InconsistentIndex(msg.into())
}

/// 解析 http://host[:port]/path 形式的 URL。
pub fn parse_http_url(url: &str) -> Result<(String, u16, String), HttpError> {
    let rest = url.strip_prefix("http://").ok_or_else(|| {
        HttpError::InvalidUrl(format!("仅支持 http://（HTTPS 走桌面版路径）：{url}"))
    })?;
    let (hostport, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, "/"),
    };
    let (host, port) = match hostport.rsplit_once(':') {
        Some((h, p)) => (
            h.to_string(),
            p.parse::<u16>()
                .map_err(|_| HttpError::InvalidUrl(format!("端口无效：{hostport}")))?,
        ),
        None => (hostport.to_string(), 80),
    };
    Ok((host, port, path.to_string()))
}

/// HTTP Range 随机访问读取器。
pub struct HttpRangeReader {
    host: String,
    port: u16,
    path: String,
    total_len: Option<u64>,
    /// 单次请求最小字节数（下取整到请求区间）。
    pub min_request: u64,
    /// 相邻待读取合并的最大间隙。
    pub coalesce_gap: u64,
    /// 待读取区间（offset -> len），flush 时合并请求。
    pending: BTreeMap<u64, usize>,
    /// 已取回数据缓存（offset -> bytes）。
    cache: BTreeMap<u64, Vec<u8>>,
    pub timeout: Duration,
}

impl HttpRangeReader {
    pub fn new(url: &str) -> Result<Self, HttpError> {
        let (host, port, path) = parse_http_url(url)?;
        Ok(Self {
            host,
            port,
            path,
            total_len: None,
            min_request: 256 * 1024,
            coalesce_gap: 64 * 1024,
            pending: BTreeMap::new(),
            cache: BTreeMap::new(),
            timeout: Duration::from_secs(30),
        })
    }

    /// HEAD 请求获取 Content-Length 与 Range 支持性。
    pub fn probe(&mut self) -> Result<u64, HttpError> {
        let stream = self.connect()?;
        let req = format!(
            "HEAD {} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n",
            self.path, self.host
        );
        let (status, headers) = Self::exchange(stream, req.as_bytes())?;
        if status != 200 {
            return Err(HttpError::Status {
                code: status,
                body: String::new(),
            });
        }
        if headers
            .get("accept-ranges")
            .map(|v| !v.contains("bytes"))
            .unwrap_or(true)
        {
            return Err(HttpError::NoRangeSupport);
        }
        let len: u64 = headers
            .get("content-length")
            .and_then(|v| v.parse().ok())
            .ok_or_else(|| HttpError::Unsupported("缺少 Content-Length".into()))?;
        self.total_len = Some(len);
        Ok(len)
    }

    fn connect(&self) -> Result<TcpStream, HttpError> {
        let stream = TcpStream::connect((self.host.as_str(), self.port)).map_err(HttpError::Io)?;
        stream
            .set_read_timeout(Some(self.timeout))
            .map_err(HttpError::Io)?;
        stream
            .set_write_timeout(Some(self.timeout))
            .map_err(HttpError::Io)?;
        Ok(stream)
    }

    /// 发送请求并解析状态行 + 头部（不含 body）。
    fn exchange(
        mut stream: TcpStream,
        req: &[u8],
    ) -> Result<(u16, BTreeMap<String, String>), HttpError> {
        stream.write_all(req).map_err(HttpError::Io)?;
        let mut buf = Vec::new();
        let mut chunk = [0u8; 8192];
        // 读到头部结束（\r\n\r\n）为止
        loop {
            let n = stream.read(&mut chunk).map_err(HttpError::Io)?;
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&chunk[..n]);
            if find_header_end(&buf).is_some() {
                break;
            }
            if buf.len() > 1 << 20 {
                return Err(HttpError::Unsupported("响应头部过大".into()));
            }
        }
        let header_end = find_header_end(&buf)
            .ok_or_else(|| HttpError::Unsupported("响应缺少完整头部".into()))?;
        let head = String::from_utf8_lossy(&buf[..header_end]).into_owned();
        let mut lines = head.split("\r\n");
        let status_line = lines.next().unwrap_or_default();
        let status: u16 = status_line
            .split_whitespace()
            .nth(1)
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| HttpError::Unsupported(format!("状态行无效：{status_line}")))?;
        let mut headers = BTreeMap::new();
        for line in lines {
            if let Some((k, v)) = line.split_once(':') {
                headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
            }
        }
        Ok((status, headers))
    }

    /// 执行一次 Range 请求，返回 (HTTP 状态, 起始偏移, 数据)。
    fn fetch_range(
        &self,
        start: u64,
        end_inclusive: u64,
    ) -> Result<(u16, u64, Vec<u8>), HttpError> {
        let stream = self.connect()?;
        let req = format!(
            "GET {} HTTP/1.1\r\nHost: {}\r\nRange: bytes={}-{}\r\nConnection: close\r\n\r\n",
            self.path, self.host, start, end_inclusive
        );
        let mut stream = stream;
        stream.write_all(req.as_bytes()).map_err(HttpError::Io)?;
        let mut buf = Vec::new();
        stream.read_to_end(&mut buf).map_err(HttpError::Io)?;
        let header_end = find_header_end(&buf)
            .ok_or_else(|| HttpError::Unsupported("响应缺少完整头部".into()))?;
        let head = String::from_utf8_lossy(&buf[..header_end]).into_owned();
        let mut lines = head.split("\r\n");
        let status_line = lines.next().unwrap_or_default();
        let status: u16 = status_line
            .split_whitespace()
            .nth(1)
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| HttpError::Unsupported(format!("状态行无效：{status_line}")))?;
        let mut headers = BTreeMap::new();
        for line in lines {
            if let Some((k, v)) = line.split_once(':') {
                headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
            }
        }
        let body = buf[header_end + 4..].to_vec();
        if status == 206 {
            // Content-Range: bytes start-end/total
            let cr = headers.get("content-range").cloned().unwrap_or_default();
            let start = cr
                .split_whitespace()
                .nth(1)
                .and_then(|s| s.split('-').next().map(String::from))
                .and_then(|s| s.parse().ok())
                .unwrap_or(start);
            Ok((status, start, body))
        } else {
            // 200：完整文件（部分服务器忽略 Range）
            Ok((status, 0, body))
        }
    }

    /// 合并 pending 区间并请求（gap <= coalesce_gap 的相邻区间合并；单请求至少 min_request）。
    pub fn flush(&mut self) -> Result<usize, HttpError> {
        if self.pending.is_empty() {
            return Ok(0);
        }
        // 按起始偏移排序合并
        let mut ranges: Vec<(u64, u64)> = Vec::new(); // (start, end_exclusive)
        let entries: Vec<(u64, usize)> = self.pending.iter().map(|(k, v)| (*k, *v)).collect();
        for (off, len) in entries {
            let end = off + len as u64;
            match ranges.last_mut() {
                Some(last) if off <= last.1 + self.coalesce_gap => {
                    last.1 = last.1.max(end);
                }
                _ => ranges.push((off, end)),
            }
        }
        self.pending.clear();
        let mut request_count = 0;
        for (start, end) in ranges {
            let mut fetch_end = end.max(start + self.min_request) - 1;
            if let Some(total) = self.total_len {
                fetch_end = fetch_end.min(total - 1);
            }
            let (status, body_start, body) = self.fetch_range(start, fetch_end)?;
            request_count += 1;
            match status {
                206 => {
                    self.cache.insert(body_start, body);
                }
                200 => {
                    // 服务器忽略 Range：整文件缓存
                    self.total_len = Some(body.len() as u64);
                    self.cache.insert(0, body);
                    break;
                }
                code => {
                    return Err(HttpError::Status {
                        code,
                        body: String::from_utf8_lossy(&body).into_owned(),
                    })
                }
            }
        }
        Ok(request_count)
    }

    fn ensure(&mut self, offset: u64, len: usize) -> Result<(), HttpError> {
        let end = offset + len as u64;
        let cached = self
            .cache
            .range(..=offset)
            .next_back()
            .map(|(k, v)| (*k, k + v.len() as u64))
            .filter(|(k, e)| *k <= offset && end <= *e);
        if cached.is_some() {
            return Ok(());
        }
        self.pending.insert(offset, len);
        self.flush()?;
        let cached = self
            .cache
            .range(..=offset)
            .next_back()
            .map(|(k, v)| (*k, k + v.len() as u64))
            .filter(|(k, e)| *k <= offset && end <= *e);
        if cached.is_none() {
            return Err(HttpError::Unsupported(format!(
                "区间 [{offset},{end}) 读取失败（缓存未覆盖）"
            )));
        }
        Ok(())
    }
}

impl RandomAccessRead for HttpRangeReader {
    fn read_at(&mut self, offset: u64, buf: &mut [u8]) -> xv_format::Result<()> {
        self.ensure(offset, buf.len())
            .map_err(|e| err(e.to_string()))?;
        // 命中缓存切片拷贝
        for (k, v) in self.cache.range(..=offset).rev() {
            let start = *k;
            if start <= offset && offset + buf.len() as u64 <= start + v.len() as u64 {
                let s = (offset - start) as usize;
                buf.copy_from_slice(&v[s..s + buf.len()]);
                return Ok(());
            }
        }
        Err(err("缓存命中检查失败（内部错误）"))
    }

    fn len(&self) -> Option<u64> {
        self.total_len
    }
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}
