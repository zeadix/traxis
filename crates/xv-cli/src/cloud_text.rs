//! Bounded upload-time extraction of searchable text by topic and log time.
use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::path::Path;

const MESSAGES: usize = 50_000;
const BODY_BYTES: usize = 6 * 1024 * 1024;
const BLOCK: u64 = 16 * 1024 * 1024;
const CONTENT: usize = 4096;

struct Topic<'a> {
    name: &'a str,
    encoding: &'a str,
    decoder: Option<(&'a str, xv_rosmsg::TypeRegistry)>,
}

impl<'a> Topic<'a> {
    fn new(name: &'a str, encoding: &'a str, schema: Option<(&'a str, &'a str, &'a [u8])>) -> Self {
        let decoder = schema.and_then(|(type_name, enc, text)| {
            xv_rosmsg::wire_of(encoding)?;
            if text.len() > 256 * 1024 {
                return None;
            }
            let registry = xv_rosmsg::Definition {
                type_name,
                encoding: enc,
                text,
            }
            .registry()?;
            Some((type_name, registry))
        });
        Self {
            name,
            encoding,
            decoder,
        }
    }

    fn content(&self, data: &[u8]) -> Option<String> {
        let encoding = self.encoding.to_ascii_lowercase();
        let value = if encoding == "json" {
            serde_json::from_slice::<serde_json::Value>(data)
                .ok()?
                .to_string()
        } else if matches!(encoding.as_str(), "utf8" | "utf-8" | "text" | "text/plain") {
            std::str::from_utf8(data).ok()?.to_owned()
        } else if let Some((name, ref registry)) = self.decoder {
            xv_rosmsg::decode_message(self.encoding, registry, name, data)?.to_string()
        } else {
            return None;
        };
        Some(value)
    }
}

struct Scan<W> {
    out: W,
    start: Option<u64>,
    messages: usize,
    written: usize,
    omitted: usize,
    partial: bool,
}

impl<W: Write> Scan<W> {
    fn message(
        &mut self,
        topic: Option<&Topic<'_>>,
        time: u64,
        bytes: &[u8],
    ) -> std::io::Result<bool> {
        self.start = Some(self.start.unwrap_or(time).min(time));
        self.messages += 1;
        if self.messages > MESSAGES || self.written >= BODY_BYTES {
            self.partial = true;
            return Ok(false);
        }
        let Some((topic, mut body)) = topic
            .filter(|topic| topic.name.len() <= 512)
            .filter(|_| bytes.len() <= 64 * 1024)
            .and_then(|topic| Some((topic, topic.content(bytes)?)))
        else {
            self.omitted += 1;
            return Ok(true);
        };
        if body.len() > CONTENT {
            let mut end = CONTENT;
            while !body.is_char_boundary(end) {
                end -= 1;
            }
            body.truncate(end);
            self.partial = true;
        }
        let row = serde_json::json!({"topic":topic.name, "time":time.to_string(), "body":body})
            .to_string();
        self.written += row.len() + 1;
        if self.written > BODY_BYTES {
            self.partial = true;
            return Ok(false);
        }
        writeln!(self.out, "{row}")?;
        Ok(true)
    }

    fn finish(mut self) -> std::io::Result<()> {
        let summary = serde_json::json!({"start":self.start.map(|ns| ns.to_string()),
            "partial":self.partial,"omitted":self.omitted});
        writeln!(self.out, "{summary}")
    }
}

fn scan_xvp<W: Write>(path: &Path, scan: &mut Scan<W>) -> Result<(), String> {
    let (pkg, index) = crate::cloud_preview::open_index(path)?;
    scan.start = Some(index.start_time_ns);
    let data_tracks: HashSet<_> = index
        .tracks
        .iter()
        .filter(|t| {
            !matches!(
                t.kind,
                xv_format::TrackKind::Video
                    | xv_format::TrackKind::Image
                    | xv_format::TrackKind::PointCloud
            )
        })
        .map(|t| t.track_id)
        .collect();
    let schemas: HashMap<_, _> = index
        .schemas
        .iter()
        .map(|s| {
            (
                s.schema_id,
                (s.name.as_str(), s.encoding.as_str(), s.data.as_slice()),
            )
        })
        .collect();
    let channels: HashMap<_, _> = index
        .channels
        .iter()
        .filter(|c| data_tracks.contains(&c.track_id))
        .map(|c| {
            (
                c.channel_id,
                Topic::new(
                    &c.topic,
                    &c.message_encoding,
                    schemas.get(&c.schema_id).copied(),
                ),
            )
        })
        .collect();
    for block in index
        .blocks
        .iter()
        .filter(|block| data_tracks.contains(&block.track_id))
    {
        if block.uncompressed_size > BLOCK || block.block_length > BLOCK {
            scan.partial = true;
            continue;
        }
        let pack = index
            .file_paths
            .get(block.pack_path_id as usize)
            .ok_or("Invalid pack index")?;
        let raw = pkg.read(pack, Some((block.pack_offset, block.block_length)))?;
        let more = xv_query::walk::visit_block(
            &raw,
            |id| channels.contains_key(&id),
            0,
            u64::MAX,
            |msg| Ok(scan.message(channels.get(&msg.channel_id), msg.log_time_ns, &msg.data)?),
        )
        .map_err(|e| e.to_string())?;
        if !more {
            break;
        }
    }
    Ok(())
}

fn scan_mcap<W: Write>(path: &Path, scan: &mut Scan<W>) -> Result<(), String> {
    let summary = xv_mcap::read_summary(path).map_err(|e| e.to_string())?;
    scan.start = summary.statistics.as_ref().map(|s| s.message_start_time);
    let schemas: HashMap<_, _> = summary
        .schemas
        .iter()
        .map(|s| {
            (
                s.id,
                (s.name.as_str(), s.encoding.as_str(), s.data.as_slice()),
            )
        })
        .collect();
    let channels: HashMap<_, _> = summary
        .channels
        .iter()
        .map(|c| {
            (
                c.id,
                Topic::new(
                    &c.topic,
                    &c.message_encoding,
                    schemas.get(&c.schema_id).copied(),
                ),
            )
        })
        .collect();
    let mut stream = xv_mcap::MessageStream::open(path).map_err(|e| e.to_string())?;
    while let Some(msg) = stream.next_ref().map_err(|e| e.to_string())? {
        if !scan
            .message(channels.get(&msg.channel_id), msg.log_time_ns, msg.data)
            .map_err(|e| e.to_string())?
        {
            if summary.statistics.is_none() {
                // A scan prefix may not know the global origin of an out-of-order file.
                scan.start = None;
            }
            break;
        }
    }
    Ok(())
}

pub fn run(args: &[String]) -> Result<(), String> {
    let [kind, path] = args else {
        return Err("Expected format and path".into());
    };
    let out = std::io::BufWriter::new(std::io::stdout().lock());
    let mut scan = Scan {
        out,
        start: None,
        messages: 0,
        written: 0,
        omitted: 0,
        partial: false,
    };
    match kind.as_str() {
        "xvp" => scan_xvp(Path::new(path), &mut scan)?,
        "mcap" => scan_mcap(Path::new(path), &mut scan)?,
        _ => return Err("Unsupported recording format".into()),
    }
    scan.finish().map_err(|e| e.to_string())
}
