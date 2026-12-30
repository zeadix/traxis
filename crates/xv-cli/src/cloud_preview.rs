//! Bounded first-camera frame extraction for the private recording service.
use std::io::{Read, Write};
use std::path::Path;
use xv_cli::package::Package;
use xv_codec_video::sensor_image::{image_codec, parse_sensor_compressed_image, wire_of};
use xv_format::{PackageIndex, TrackKind};

const MAX_INDEX: u64 = 16 * 1024 * 1024;
const MAX_FRAME: u64 = 4 * 1024 * 1024;

pub(crate) fn open_index(path: &Path) -> Result<(Package, PackageIndex), String> {
    let pkg = Package::open(path)?;
    let mut file = pkg.reader("index.bin", None)?;
    if file.limit() > MAX_INDEX {
        return Err("Cloud analysis index limit exceeded".into());
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if file.limit() != 0 {
        return Err("Incomplete package index".into());
    }
    let index = PackageIndex::decode(&bytes).map_err(|e| e.to_string())?;
    Ok((pkg, index))
}

fn xvp_poster(path: &Path) -> Result<Option<(&'static str, Vec<u8>)>, String> {
    let (pkg, index) = open_index(path)?;
    for track in index.tracks.iter().filter(|t| t.gop_count > 0).take(8) {
        let frame_idx = usize::try_from(track.frame_first).map_err(|e| e.to_string())?;
        let Some(gop) = index.gops.get(track.gop_first as usize) else {
            continue;
        };
        let Some(frame) = index.frames.get(frame_idx) else {
            continue;
        };
        if frame.byte_length > MAX_FRAME
            || frame
                .byte_offset
                .checked_add(frame.byte_length)
                .is_none_or(|end| end > gop.byte_length)
        {
            continue;
        }
        let Some(offset) = gop.pack_offset.checked_add(frame.byte_offset) else {
            continue;
        };
        let Some(pack) = index.file_paths.get(gop.pack_path_id as usize) else {
            continue;
        };
        let bytes = pkg.read(pack, Some((offset, frame.byte_length)))?;
        if track.kind == TrackKind::Image {
            if let Some(codec) = image_codec(&bytes) {
                return Ok(Some((codec, bytes)));
            }
        } else if track.kind == TrackKind::Video
            && frame.is_keyframe()
            && track.extradata.len() < 65536
        {
            let hevc = track.codec.starts_with("hvc") || track.codec.starts_with("hev");
            if !hevc && !track.codec.starts_with("avc") {
                continue;
            }
            let mut annexb = Vec::with_capacity(bytes.len());
            let headers = xv_format::parse_nals(&track.extradata).map_err(|e| e.to_string())?;
            let frame = xv_format::parse_nals(&bytes).map_err(|e| e.to_string())?;
            for nal in headers.into_iter().chain(frame) {
                annexb.extend_from_slice(&[0, 0, 0, 1]);
                annexb.extend_from_slice(nal);
            }
            return Ok(Some((if hevc { "hevc" } else { "h264" }, annexb)));
        }
    }
    Ok(None)
}

fn mcap_poster(path: &Path) -> Result<Option<(&'static str, Vec<u8>)>, String> {
    let summary = xv_mcap::read_summary(path).map_err(|e| e.to_string())?;
    let schemas: std::collections::HashSet<_> = summary
        .schemas
        .iter()
        .filter(|s| s.name.ends_with("/CompressedImage"))
        .map(|s| s.id)
        .collect();
    let channels: std::collections::HashMap<_, _> = summary
        .channels
        .iter()
        .filter(|c| schemas.contains(&c.schema_id))
        .map(|c| (c.id, c.message_encoding.as_str()))
        .collect();
    if channels.is_empty() {
        return Ok(None);
    }
    let mut stream = xv_mcap::MessageStream::open(path).map_err(|e| e.to_string())?;
    for _ in 0..10_000 {
        let Some(message) = stream.next_ref().map_err(|e| e.to_string())? else {
            break;
        };
        if message.data.len() as u64 > MAX_FRAME {
            continue;
        }
        if let Some(encoding) = channels.get(&message.channel_id) {
            if let Some(wire) = wire_of(encoding, message.data) {
                if let Ok(image) = parse_sensor_compressed_image(message.data, wire) {
                    if let Some(codec) = image_codec(&image.data) {
                        return Ok(Some((codec, image.data)));
                    }
                }
            }
        }
    }
    Ok(None)
}

pub fn run(args: &[String]) -> Result<(), String> {
    let [kind, path] = args else {
        return Err("Expected recording format and path".into());
    };
    let exported = match kind.as_str() {
        "xvp" => xvp_poster(Path::new(path))?,
        "mcap" => mcap_poster(Path::new(path))?,
        _ => return Err("Unsupported recording format".into()),
    };
    if let Some((codec, data)) = exported {
        let mut out = std::io::stdout().lock();
        writeln!(out, "{codec}").map_err(|e| e.to_string())?;
        out.write_all(&data).map_err(|e| e.to_string())?;
    }
    Ok(())
}
