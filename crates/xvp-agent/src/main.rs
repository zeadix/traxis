//! Append XVP blocks directly. One writer owns the pack. Readers take short
//! snapshots of offsets and never hold the writer lock while serving clients.
mod storage;
mod video;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    io::{Read, Seek, SeekFrom, Write},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tungstenite::Message;
use xv_format::{
    stream_index::{IndexDelta, StreamIndexWriter},
    BlockBuilder, BlockHeader, Compression, MessageRecord, TrackKind, MESSAGE_PREFIX_LENGTH,
};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const PACK_PATH: &str = "tracks/track-000-pack-00000.bin";
const TRACK_ID: u32 = 0;
const OP_HELLO: u8 = 1;
const OP_SUBSCRIBE: u8 = 2;
const OP_SEEK: u8 = 3;
const OP_UNSUBSCRIBE: u8 = 4;
const OP_HELLO_ACK: u8 = 16;
const OP_INDEX_DELTA: u8 = 17;
const OP_BLOCK: u8 = 18;
const LIMIT: usize = 128 << 20;
const USAGE:&str="xvp-agent --connect ws://host:port [--topics /tf,/odom] [--record DIR] [--serve 127.0.0.1:9120] [--compression none|zstd] [--max-block-ms 1000] [--max-block-bytes 524288]\nxvp-agent recover DIR -o NEW_DIR\nxvp-agent --stdin --record DIR [--compression none|zstd]";
#[derive(Clone)]
struct LiveBlock {
    pack_offset: u64,
    len: usize,
    channels: Vec<u16>,
    end_ns: u64,
}
struct Shared {
    writer: StreamIndexWriter,
    channels: BTreeMap<u16, Value>,
    pack: std::fs::File,
    offset: u64,
    journal: std::fs::File,
    persisted: usize,
    blocks: Vec<LiveBlock>,
    state_end_ns: u64,
    start_ns: u64,
    end_ns: u64,
    record_dir: PathBuf,
}
type SharedArc = Arc<Mutex<Shared>>;
impl Shared {
    fn new(record_dir: PathBuf) -> Result<Self> {
        let (pack, journal) = storage::create(&record_dir)?;
        let mut writer = StreamIndexWriter::new();
        writer.append(&IndexDelta::Track {
            track_id: TRACK_ID,
            kind: TrackKind::State,
        });
        writer.append(&IndexDelta::File {
            path: PACK_PATH.into(),
        });
        Ok(Self {
            writer,
            pack,
            journal,
            record_dir,
            channels: BTreeMap::new(),
            offset: 8,
            persisted: 0,
            blocks: vec![],
            state_end_ns: 0,
            start_ns: u64::MAX,
            end_ns: 0,
        })
    }
    fn index_bytes(&self) -> &[u8] {
        self.writer.as_bytes()
    }
    fn persist(&mut self) -> Result<()> {
        let all = self.writer.as_bytes();
        self.journal.write_all(&all[self.persisted..])?;
        self.journal.sync_data()?;
        self.persisted = all.len();
        Ok(())
    }
    fn register(&mut self, id: u16, c: Value, track_id: u32) -> Result<()> {
        if let Some(prev) = self.channels.get(&id) {
            if prev != &c {
                return Err("Channel was redefined. Start a new recording.".into());
            }
            return Ok(());
        }
        let enc = c["encoding"].as_str().ok_or("missing encoding")?;
        let raw = c["schema"].as_str().unwrap_or_default();
        let encoding = c["schemaEncoding"].as_str().unwrap_or(match enc {
            "cdr" => "ros2msg",
            "ros1" => "ros1msg",
            other => other,
        });
        let data = if encoding == "protobuf" {
            STANDARD.decode(raw)?
        } else {
            raw.as_bytes().to_vec()
        };
        self.writer.append(&IndexDelta::Schema {
            schema_id: id,
            name: c["schemaName"].as_str().unwrap_or_default().into(),
            encoding: encoding.into(),
            data,
        });
        self.writer.append(&IndexDelta::Channel {
            channel_id: id,
            topic: c["topic"].as_str().ok_or("missing topic")?.into(),
            message_encoding: enc.into(),
            schema_id: id,
            track_id,
        });
        self.channels.insert(id, c);
        Ok(())
    }
}
#[derive(Default)]
struct Roll {
    compressor: Option<zstd::bulk::Compressor<'static>>,
    messages: Vec<MessageRecord>,
    bytes: usize,
    first: Option<u64>,
    max_bytes: usize,
    max_ns: u64,
}
impl Roll {
    fn push(&mut self, msg: MessageRecord, shared: &SharedArc) -> Result<()> {
        let ts = msg.log_time_ns;
        if msg.data.len() > LIMIT - MESSAGE_PREFIX_LENGTH {
            return Err("message exceeds 128 MiB limit".into());
        }
        let size = MESSAGE_PREFIX_LENGTH + msg.data.len();
        if self.bytes > LIMIT - size {
            self.flush(shared)?
        }
        self.bytes += size;
        let span = ts.abs_diff(*self.first.get_or_insert(ts));
        self.messages.push(msg);
        if self.bytes >= self.max_bytes || span >= self.max_ns {
            self.flush(shared)?
        }
        Ok(())
    }
    fn flush(&mut self, shared: &SharedArc) -> Result<()> {
        if self.messages.is_empty() {
            return Ok(());
        }
        self.messages.sort_by_key(|m| m.log_time_ns);
        let mut builder = BlockBuilder::new(TRACK_ID);
        let mut channels = HashSet::new();
        for m in self.messages.drain(..) {
            channels.insert(m.channel_id);
            builder.push(m)?;
        }
        let bytes = if let Some(encoder) = &mut self.compressor {
            // A single None makes BlockBuilder store every cell as-is. Allow
            // small cells to grow if the complete block still shrinks. The
            // stored length also determines the next cell's offset delta.
            let mut remaining = self.bytes;
            builder.finish(Compression::Zstd, |raw| {
                use xv_format::varint::uvarint_len;
                if remaining == 0 {
                    return None;
                }
                let encoded = encoder.compress(raw).ok()?;
                let extra =
                    uvarint_len(encoded.len() as u64).saturating_sub(uvarint_len(raw.len() as u64));
                remaining = remaining.saturating_sub(encoded.len() + 2 * extra);
                (remaining > 0).then_some(encoded)
            })?
        } else {
            builder.finish(Compression::None, |_| None)?
        };
        let h = BlockHeader::decode(&bytes)?;
        let mut sh = shared.lock().unwrap();
        if sh.state_end_ns > h.start_time_ns {
            return Err("record clock moved backwards across blocks; split the recording".into());
        }
        let pack_offset = sh.offset;
        sh.pack.write_all(&bytes)?;
        sh.pack.sync_data()?;
        sh.offset += bytes.len() as u64;
        sh.start_ns = sh.start_ns.min(h.start_time_ns);
        sh.state_end_ns = h.end_time_ns;
        sh.end_ns = sh.end_ns.max(h.end_time_ns);
        sh.writer.append(&IndexDelta::Block(xv_format::BlockRecord {
            track_id: TRACK_ID,
            pack_path_id: 0,
            pack_offset,
            block_length: bytes.len() as u64,
            start_time_ns: h.start_time_ns,
            end_time_ns: h.end_time_ns,
            message_count: h.message_count as u64,
            uncompressed_size: h.uncompressed_size,
            stored_size: h.stored_size,
            compression: h.compression,
            flags: u64::from(h.flags),
            crc32: h.payload_crc32,
        }));
        let start_ns = sh.start_ns;
        let end_ns = sh.end_ns;
        sh.writer.append(&IndexDelta::Time { start_ns, end_ns });
        sh.persist()?;
        sh.blocks.push(LiveBlock {
            pack_offset,
            len: bytes.len(),
            channels: channels.into_iter().collect(),
            end_ns: h.end_time_ns,
        });
        self.first = None;
        self.bytes = 0;
        Ok(())
    }
}

// Adapter pipe: newline-delimited JSON control, then exactly 'size' raw bytes.
// Timestamp strings never pass through a floating point representation.
fn pipe(shared: &SharedArc, roll: &mut Roll) -> Result<()> {
    use std::io::BufRead;
    let mut input = std::io::stdin().lock();
    let mut line = String::new();
    loop {
        line.clear();
        if input.read_line(&mut line)? == 0 {
            return Ok(());
        }
        let v: Value = serde_json::from_str(&line)?;
        if v["op"] == "flush" {
            roll.flush(shared)?;
            if v["ack"] == true {
                // The supervisor only credits messages after both the pack and
                // its recovery journal have been synchronised.
                writeln!(std::io::stdout().lock(), "committed")?;
            }
            continue;
        }
        let id = u16::try_from(v["id"].as_u64().ok_or("id")?)?;
        if v["op"] == "channel" {
            shared.lock().unwrap().register(id, v, TRACK_ID)?;
            continue;
        }
        if v["op"] != "video" && !shared.lock().unwrap().channels.contains_key(&id) {
            return Err("unknown channel".into());
        }
        let size = v["size"]
            .as_u64()
            .filter(|n| *n < LIMIT as u64)
            .ok_or("invalid size")?;
        let mut data = vec![0; size as usize];
        input.read_exact(&mut data)?;
        if v["op"] == "video" {
            video::append(shared, id, &v, &data)?;
            continue;
        }
        let log_time_ns = v["time"].as_str().ok_or("timestamp")?.parse()?;
        let publish_time_ns = v["publish"]
            .as_str()
            .map(str::parse)
            .transpose()?
            .unwrap_or(log_time_ns);
        let sequence = u32::try_from(v["seq"].as_u64().ok_or("sequence")?)?;
        roll.push(
            MessageRecord {
                channel_id: id,
                log_time_ns,
                publish_time_ns,
                sequence,
                data,
            },
            shared,
        )?;
    }
}

fn bridge(
    url: &str,
    topics: &[String],
    shared: &SharedArc,
    roll: &mut Roll,
    stop: &AtomicBool,
) -> Result<()> {
    use tungstenite::client::IntoClientRequest;
    let mut retries = 0;
    while !stop.load(Ordering::Relaxed) {
        let mut req = url.into_client_request()?;
        req.headers_mut().insert(
            "Sec-WebSocket-Protocol",
            tungstenite::http::HeaderValue::from_static("foxglove.sdk.v1, foxglove.websocket.v1"),
        );
        if let Ok((mut ws, _)) = tungstenite::connect(req) {
            if let tungstenite::stream::MaybeTlsStream::Plain(socket) = ws.get_mut() {
                socket.set_read_timeout(Some(Duration::from_millis(250)))?;
            }
            let mut subscribed = HashSet::new();
            while !stop.load(Ordering::Relaxed) {
                match ws.read() {
                    Ok(Message::Text(text)) => {
                        let v: Value = serde_json::from_str(&text)?;
                        if v["op"] != "advertise" {
                            continue;
                        }
                        let mut subscriptions = vec![];
                        for c in v["channels"].as_array().ok_or("missing channels")? {
                            let id = u16::try_from(c["id"].as_u64().ok_or("id")?)?;
                            if !topics.is_empty() && !topics.iter().any(|s| c["topic"] == *s) {
                                continue;
                            }
                            shared.lock().unwrap().register(id, c.clone(), TRACK_ID)?;
                            if subscribed.insert(id) {
                                subscriptions.push(json!({"id":id,"channelId":id}));
                            }
                        }
                        if !subscriptions.is_empty()
                            && ws
                                .send(Message::Text(
                                    json!({"op":"subscribe","subscriptions":subscriptions})
                                        .to_string(),
                                ))
                                .is_err()
                        {
                            break;
                        }
                    }
                    Ok(Message::Binary(m)) if m.len() >= 13 && m[0] == 1 => {
                        let channel_id = u16::try_from(u32::from_le_bytes(m[1..5].try_into()?))?;
                        if !subscribed.contains(&channel_id) {
                            continue;
                        }
                        retries = 0;
                        let t = u64::from_le_bytes(m[5..13].try_into()?);
                        roll.push(
                            MessageRecord {
                                channel_id,
                                log_time_ns: t,
                                publish_time_ns: t,
                                sequence: 0,
                                data: m[13..].to_vec(),
                            },
                            shared,
                        )?;
                    }
                    Err(tungstenite::Error::Io(e))
                        if matches!(
                            e.kind(),
                            std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                        ) =>
                    {
                        roll.flush(shared)?;
                    }
                    Ok(Message::Close(_)) | Err(_) => break,
                    _ => {}
                }
            }
            roll.flush(shared)?;
        }
        retries = (retries + 1).min(10);
        for _ in 0..retries {
            if stop.load(Ordering::Relaxed) {
                break;
            }
            std::thread::sleep(Duration::from_millis(250))
        }
    }
    Ok(())
}
fn frame(op: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(5 + payload.len());
    out.push(op);
    out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    out.extend_from_slice(payload);
    out
}

fn frame_json(op: u8, obj: &serde_json::Value) -> Vec<u8> {
    frame(
        op,
        serde_json::to_string(obj).unwrap_or_default().as_bytes(),
    )
}

fn ws_send(ws: &mut tungstenite::WebSocket<std::net::TcpStream>, msg: Message) -> bool {
    ws.write(msg).is_ok() && ws.flush().is_ok()
}

fn serve_client(
    mut ws: tungstenite::WebSocket<std::net::TcpStream>,
    shared: SharedArc,
    shutdown: Arc<AtomicBool>,
) {
    let mut sent = 0usize;
    let mut want: HashSet<u16> = HashSet::new();
    let mut seek_from: u64 = 0;
    // HELLO 后没跟 SUBSCRIBE 的客户端：推全部（查看器首连只发 HELLO；
    // SUBSCRIBE 到达后按其清单收窄，空清单 = 订阅全部）
    let mut want_all = true;
    ws.get_mut()
        .set_read_timeout(Some(Duration::from_millis(200)))
        .ok();
    ws.get_mut()
        .set_write_timeout(Some(Duration::from_secs(30)))
        .ok();
    let path = shared.lock().unwrap().record_dir.join(PACK_PATH);
    let Ok(mut input) = std::fs::File::open(path) else {
        return;
    };
    let mut ready = false;
    while !shutdown.load(Ordering::Relaxed) {
        if ready && (want_all || !want.is_empty()) {
            let batch = {
                let sh = shared.lock().unwrap();
                let end = (sent + 32).min(sh.blocks.len());
                (sent < end).then(|| (sh.index_bytes().to_vec(), sh.blocks[sent..end].to_vec()))
            };
            if let Some((delta, blocks)) = batch {
                if !ws_send(&mut ws, Message::Binary(frame(OP_INDEX_DELTA, &delta))) {
                    return;
                }
                for b in blocks {
                    sent += 1;
                    if b.end_ns < seek_from
                        || (!want_all && !b.channels.iter().any(|c| want.contains(c)))
                    {
                        continue;
                    }
                    let mut payload = vec![0; 16 + b.len];
                    payload[8..16].copy_from_slice(&b.pack_offset.to_le_bytes());
                    if input
                        .seek(SeekFrom::Start(b.pack_offset))
                        .and_then(|_| input.read_exact(&mut payload[16..]))
                        .is_err()
                        || !ws_send(&mut ws, Message::Binary(frame(OP_BLOCK, &payload)))
                    {
                        return;
                    }
                }
            }
        }
        match ws.read() {
            Ok(Message::Binary(m)) => {
                if m.len() < 5 {
                    continue;
                }
                let op = m[0];
                let payload = &m[5..];
                match op {
                    OP_HELLO => {
                        ready = true;
                        let sh = shared.lock().unwrap();
                        let ack = frame_json(
                            OP_HELLO_ACK,
                            &serde_json::json!({
                                "pkgId": "live",
                                "start_ns": if sh.blocks.is_empty() {0} else {sh.start_ns},
                                "end_ns": sh.end_ns,
                                "live": true,
                            }),
                        );
                        let idx = sh.index_bytes().to_vec();
                        drop(sh);
                        if !ws_send(&mut ws, Message::Binary(ack))
                            || !ws_send(&mut ws, Message::Binary(frame(OP_INDEX_DELTA, &idx)))
                        {
                            return;
                        }
                    }
                    OP_SUBSCRIBE => {
                        if let Ok(v) = serde_json::from_slice::<serde_json::Value>(payload) {
                            want = v
                                .get("channelIds")
                                .and_then(|x| x.as_array())
                                .map(|list| {
                                    list.iter()
                                        .filter_map(|x| x.as_u64().map(|n| n as u16))
                                        .collect()
                                })
                                .unwrap_or_default();
                            seek_from = v.get("t0").and_then(|x| x.as_u64()).unwrap_or(0);
                            // 空清单 = 订阅全部；非空 = 收窄
                            want_all = want.is_empty();
                            if want_all {
                                sent = 0;
                            }
                        }
                    }
                    OP_SEEK => {
                        if let Ok(v) = serde_json::from_slice::<serde_json::Value>(payload) {
                            seek_from = v.get("t").and_then(|x| x.as_u64()).unwrap_or(0);
                            sent = 0;
                        }
                    }
                    OP_UNSUBSCRIBE => {
                        want_all = true;
                        want.clear();
                        sent = 0;
                    }
                    _ => {}
                }
            }
            Ok(Message::Ping(p)) => {
                let _ = ws.write(Message::Pong(p));
            }
            Ok(Message::Close(_)) => return,
            Err(tungstenite::Error::Io(ref e))
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut => {}
            Err(_) => return,
            Ok(_) => {}
        }
    }
}

// A managed listener can be reached by any browser on the host. Reject foreign
// origins at the handshake. Non-browser clients still need a trusted local link.
fn preview_origin_allowed(origin: Option<&str>, configured: Option<&str>) -> bool {
    match (origin, configured) {
        (Some(origin), Some(origins)) => origins
            .lines()
            .any(|value| value == origin && !value.is_empty()),
        _ => true,
    }
}

#[allow(clippy::result_large_err)]
fn check_handshake(
    request: &tungstenite::handshake::server::Request,
    response: tungstenite::handshake::server::Response,
) -> std::result::Result<
    tungstenite::handshake::server::Response,
    tungstenite::handshake::server::ErrorResponse,
> {
    let origin = request
        .headers()
        .get("origin")
        .map(|s| s.to_str().unwrap_or_default());
    if preview_origin_allowed(
        origin,
        std::env::var("TRAXIS_PREVIEW_ORIGINS").ok().as_deref(),
    ) {
        Ok(response)
    } else {
        Err(tungstenite::http::Response::builder()
            .status(403)
            .body(None)
            .unwrap())
    }
}

fn serve_listener(listener: std::net::TcpListener, shared: SharedArc, shutdown: Arc<AtomicBool>) {
    let _ = listener.set_nonblocking(true);
    while !shutdown.load(Ordering::Relaxed) {
        match listener.accept() {
            Ok((stream, _peer)) => {
                let shared = shared.clone();
                let shutdown = shutdown.clone();
                std::thread::spawn(move || {
                    let _ = stream.set_nonblocking(false);
                    stream
                        .set_read_timeout(Some(Duration::from_millis(200)))
                        .ok();
                    stream.set_write_timeout(Some(Duration::from_secs(30))).ok();
                    if let Ok(ws) = tungstenite::accept_hdr(stream, check_handshake) {
                        serve_client(ws, shared, shutdown);
                    }
                });
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(_) => break,
        }
    }
}

// ---------------------------------------------------------------- CLI
fn run() -> Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--help" || a == "-h") {
        println!("{USAGE}");
        return Ok(());
    }
    if args.first().is_some_and(|a| a == "recover") && args.len() == 4 && args[2] == "-o" {
        return Ok(storage::finish(args[1].as_ref(), Some(args[3].as_ref()))?);
    }
    let mut url = None;
    let mut serve = None;
    let mut stdin = false;
    let mut record = None;
    let mut topics = vec![];
    let mut roll = Roll {
        max_bytes: 524288,
        max_ns: 1_000_000_000,
        ..Default::default()
    };
    let mut iter = args.iter();
    while let Some(a) = iter.next() {
        if a == "--stdin" {
            stdin = true;
            continue;
        }
        let v = iter.next().ok_or(USAGE)?;
        match a.as_str() {
            "--record" => record = Some(PathBuf::from(v)),
            "--connect" => url = Some(v),
            "--serve" => serve = Some(std::net::TcpListener::bind(v)?),
            "--topics" => topics = v.split(',').map(|s| s.trim().to_owned()).collect(),
            "--compression" => {
                roll.compressor = match v.as_str() {
                    "none" => None,
                    "zstd" => Some(zstd::bulk::Compressor::new(1)?),
                    _ => return Err("expected --compression none|zstd".into()),
                };
            }
            "--max-block-bytes" => roll.max_bytes = v.parse()?,
            "--max-block-ms" => {
                roll.max_ns = v.parse::<u64>()?.checked_mul(1_000_000).ok_or(USAGE)?
            }
            _ => return Err(USAGE.into()),
        }
    }
    if stdin == url.is_some() || roll.max_ns == 0 || roll.max_bytes == 0 {
        return Err(USAGE.into());
    }
    let record =
        record.unwrap_or_else(|| PathBuf::from(format!("recording-{}", std::process::id())));
    for name in [
        "index.bin",
        "manifest.json",
        ".build-complete",
        PACK_PATH,
        "live.xvidxs",
    ] {
        if record.join(name).exists() {
            return Err("output already exists; use a new directory".into());
        }
    }
    let stop = Arc::new(AtomicBool::new(false));
    #[cfg(unix)]
    if !stdin {
        for signal in [signal_hook::consts::SIGTERM, signal_hook::consts::SIGINT] {
            signal_hook::flag::register(signal, stop.clone())?;
        }
    }
    let shared = Arc::new(Mutex::new(Shared::new(record.clone())?));
    if let Some(listener) = serve {
        let sh = shared.clone();
        let done = stop.clone();
        std::thread::spawn(move || serve_listener(listener, sh, done));
    }
    if let Some(url) = url {
        bridge(url, &topics, &shared, &mut roll, &stop)?
    } else {
        pipe(&shared, &mut roll)?
    }
    roll.flush(&shared)?;
    stop.store(true, Ordering::Relaxed);
    storage::finish(&record, None)?;
    Ok(())
}
fn main() {
    if let Err(e) = run() {
        eprintln!("xvp-agent: {e}");
        std::process::exit(1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn managed_stream_requires_exact_browser_origin() {
        let origins = Some("tauri://localhost\nhttp://localhost:5183");
        assert!(preview_origin_allowed(Some("tauri://localhost"), origins));
        assert!(preview_origin_allowed(None, origins));
        assert!(!preview_origin_allowed(
            Some("http://localhost:51830"),
            origins
        ));
        assert!(!preview_origin_allowed(Some("null"), Some("")));
    }
}
