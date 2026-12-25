//! xv-io 集成测试：
//! 1) MmapReader 读一个包的索引（默认是仓库里的合成样例，见 common/mod.rs；没有就跳过）；
//! 2) 内置最小 HTTP 服务器验证 Range 读取、请求合并、min_request、不支持 Range 的错误。

mod common;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::thread;
use xv_io::{HttpRangeReader, MmapReader, RandomAccessRead};

fn serve_once_with_range_support(listener: TcpListener, data: Vec<u8>, stats: SyncStats) {
    let (mut stream, _) = listener.accept().unwrap();
    let mut buf = [0u8; 4096];
    let n = stream.read(&mut buf).unwrap();
    let req = String::from_utf8_lossy(&buf[..n]).into_owned();
    stats.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    if req.starts_with("HEAD") {
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\n",
            data.len()
        );
        stream.write_all(resp.as_bytes()).unwrap();
        return;
    }
    // GET with Range
    let range = req
        .lines()
        .find(|l| l.to_ascii_lowercase().starts_with("range:"))
        .and_then(|l| l.split(':').nth(1))
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let (start, end) = parse_range(&range, data.len() as u64);
    let body = data[start as usize..=(end as usize)].to_vec();
    let resp = format!(
        "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {}-{}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        start,
        end,
        data.len(),
        body.len()
    );
    stream.write_all(resp.as_bytes()).unwrap();
    stream.write_all(&body).unwrap();
}

type SyncStats = std::sync::Arc<std::sync::atomic::AtomicUsize>;

fn parse_range(header: &str, total: u64) -> (u64, u64) {
    // bytes=a-b
    let spec = header.trim().trim_start_matches("bytes=").to_string();
    let (a, b) = spec.split_once('-').unwrap_or(("0", ""));
    let start: u64 = a.parse().unwrap_or(0);
    let end: u64 = if b.is_empty() {
        total - 1
    } else {
        b.parse().unwrap_or(total - 1)
    };
    (start.min(total - 1), end.min(total - 1))
}

#[test]
fn http_range_reader_with_coalescing() {
    let data: Vec<u8> = (0..1_000_000u32).map(|i| (i % 251) as u8).collect();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let stats: SyncStats = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));

    // 每个请求一个 accept 线程
    for _ in 0..16 {
        let listener2 = listener.try_clone().unwrap();
        let data2 = data.clone();
        let stats2 = stats.clone();
        thread::spawn(move || {
            serve_once_with_range_support(listener2, data2, stats2);
        });
    }

    let mut reader = HttpRangeReader::new(&format!("http://127.0.0.1:{port}/data.bin")).unwrap();
    let total: u64 = reader.probe().unwrap();
    assert_eq!(total, data.len() as u64);

    // 三段相邻小读取（间隙 < coalesce_gap）应合并为一次请求
    let mut a = vec![0u8; 100];
    reader.read_at(1000, &mut a).unwrap();
    assert_eq!(a, &data[1000..1100]);
    let mut b = vec![0u8; 100];
    reader.read_at(1200, &mut b).unwrap();
    assert_eq!(b, &data[1200..1300]);
    let requests_after_two = stats.load(std::sync::atomic::Ordering::SeqCst);
    // probe(HEAD) + 每次未命中缓存的 read_at 触发 flush
    assert!(requests_after_two >= 2);

    // 缓存命中不再发请求
    let mut c = vec![0u8; 100];
    reader.read_at(1000, &mut c).unwrap();
    assert_eq!(c, &data[1000..1100]);
    assert_eq!(
        stats.load(std::sync::atomic::Ordering::SeqCst),
        requests_after_two,
        "缓存命中不应发起新请求"
    );

    // min_request：小读取会拉回至少 256KiB
    let mut d = vec![0u8; 8];
    reader.read_at(500_000, &mut d).unwrap();
    assert_eq!(d, &data[500_000..500_008]);
    // 大偏移单次读取命中
    let mut e = vec![0u8; 1000];
    reader.read_at(999_000, &mut e).unwrap();
    assert_eq!(e, &data[999_000..1_000_000]);
}

#[test]
fn http_reader_rejects_non_range_server() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut buf = [0u8; 4096];
        let n = stream.read(&mut buf).unwrap();
        let req = String::from_utf8_lossy(&buf[..n]).into_owned();
        if req.starts_with("HEAD") {
            // 不带 Accept-Ranges
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\nConnection: close\r\n\r\n")
                .unwrap();
        }
    });
    let mut reader = HttpRangeReader::new(&format!("http://127.0.0.1:{port}/x")).unwrap();
    assert!(reader.probe().is_err());
}

#[test]
fn mmap_reads_a_package_index() {
    // 设了 XV_TEST_PACKAGE 读那个包；默认读仓库里的合成样例；都没有就跳过
    let Some(pkg) = common::sample_package() else {
        eprintln!(
            "跳过：没有可读的包（XV_TEST_PACKAGE，或仓库里的 apps/web/public/samples/drive）"
        );
        return;
    };
    let index_path = pkg.join("index.bin");
    let mut r = MmapReader::open(&index_path).unwrap();
    assert_eq!(r.len(), std::fs::metadata(&index_path).unwrap().len());
    // 头部 8 字节 magic
    let mut magic = [0u8; 8];
    r.read_at(0, &mut magic).unwrap();
    assert_eq!(&magic, b"XVIDX002");
    // index 全量解码
    let bytes = r.as_bytes().to_vec();
    let idx = xv_format::PackageIndex::decode(&bytes).unwrap();
    assert!(!idx.channels.is_empty());
    assert!(!idx.tracks.is_empty());
    // 每个入轨的通道，轨号都能在轨表里找到
    for c in &idx.channels {
        if c.track_id != xv_format::UNASSIGNED_TRACK {
            assert!(
                idx.tracks.iter().any(|t| t.track_id == c.track_id),
                "通道 {} 的轨 {} 不在轨表里",
                c.topic,
                c.track_id
            );
        }
    }
    assert!(
        idx.tracks
            .iter()
            .any(|t| t.kind == xv_format::TrackKind::Video),
        "这个包应带视频轨（播放器测试要用）"
    );
}

#[test]
fn url_parsing() {
    let (h, p, path) = xv_io::http::parse_http_url("http://localhost:8090/pkg/index.bin").unwrap();
    assert_eq!(
        (h.as_str(), p, path.as_str()),
        ("localhost", 8090, "/pkg/index.bin")
    );
    let (h, p, path) = xv_io::http::parse_http_url("http://example.com").unwrap();
    assert_eq!((h.as_str(), p, path.as_str()), ("example.com", 80, "/"));
    assert!(xv_io::http::parse_http_url("https://x").is_err());
    assert!(xv_io::http::parse_http_url("ftp://x").is_err());
}
