//! The adapter sends complete, bounded Annex-B GOPs. Pack bytes and frame
//! records precede the block delta, which is the durable commit boundary.
use super::*;
use xv_codec_video::{parse_annexb, Codec};
use xv_format::{
    BlockRecord, FrameRecord, GopRecord, PackageIndex, BLOCK_HEADER_LENGTH, FLAG_KEYFRAME_START,
    FRAME_FLAG_KEYFRAME,
};

pub(super) fn append(shared: &SharedArc, id: u16, v: &Value, data: &[u8]) -> Result<()> {
    let codec = match v["codec"].as_str() {
        Some("h264") => Codec::Avc,
        Some("hevc") => Codec::Hevc,
        _ => return Err("invalid video codec".into()),
    };
    let pts = v["timestamps"]
        .as_array()
        .ok_or("expected timestamps")?
        .iter()
        .map(|t| Ok(t.as_str().ok_or("missing timestamp")?.parse::<u64>()?))
        .collect::<Result<Vec<_>>>()?;
    if id == 0 || pts.is_empty() || pts.len() > 4096 || !pts.is_sorted() {
        return Err("invalid video GOP timestamps".into());
    }
    let parsed = parse_annexb(data, codec).map_err(|e| e.to_string())?;
    if parsed.gops.len() != 1 || parsed.b_frames != 0 || parsed.frames.len() != pts.len() {
        return Err("expected one closed GOP without B-frames and one PTS per frame".into());
    }
    let payload = &parsed.gop_payloads[0];
    let track_id = u32::from(id);
    let mut sh = shared.lock().unwrap();
    let schema = json!({
        "codec":codec.as_str(),"extradata":STANDARD.encode(&parsed.extradata),
        "gopNs":v["gopNs"],"width":v["width"],"height":v["height"]
    });
    let desc = json!({"topic":v["topic"], "schemaName":"traxis.VideoTrack",
        "encoding":"video","schemaEncoding":"json","schema":schema.to_string()});
    if let Some(previous) = sh.channels.get(&id) {
        if previous != &desc {
            return Err("video codec configuration changed within a segment".into());
        }
    } else {
        sh.writer.append(&IndexDelta::Track {
            track_id,
            kind: TrackKind::Video,
        });
        sh.register(id, desc, track_id)?;
    }
    let size = payload.len() as u64;
    let crc = xv_format::crc::crc32(payload);
    let start = pts[0];
    let end = pts[pts.len() - 1];
    let header = BlockHeader {
        track_id,
        flags: FLAG_KEYFRAME_START as u8,
        compression: Compression::None,
        start_time_ns: start,
        end_time_ns: end,
        message_count: pts.len() as u32,
        uncompressed_size: size,
        stored_size: size,
        cell_table_offset: 0,
        cell_table_length: 0,
        secondary_index_offset: u64::from(BLOCK_HEADER_LENGTH),
        secondary_index_length: 0,
        payload_crc32: crc,
    };
    let offset = sh.offset;
    let length = u64::from(BLOCK_HEADER_LENGTH) + size;
    sh.pack.write_all(&header.encode())?;
    sh.pack.write_all(payload)?;
    sh.pack.sync_data()?;
    sh.offset += length;
    sh.writer.append(&IndexDelta::Gop(GopRecord {
        start_pts_ns: start,
        frame_count: pts.len() as u64,
        pack_path_id: 0,
        pack_offset: offset + u64::from(BLOCK_HEADER_LENGTH),
        byte_length: size,
    }));
    for ((pos, len, key), &time) in parsed.frames.iter().zip(&pts) {
        sh.writer.append(&IndexDelta::Frame {
            pts_ns: time,
            dts_ns: time,
            byte_offset: *pos,
            byte_length: *len,
            flags: if *key { FRAME_FLAG_KEYFRAME } else { 0 },
        });
    }
    sh.writer.append(&IndexDelta::Block(BlockRecord {
        track_id,
        pack_path_id: 0,
        pack_offset: offset,
        block_length: length,
        start_time_ns: start,
        end_time_ns: end,
        message_count: pts.len() as u64,
        uncompressed_size: size,
        stored_size: size,
        compression: Compression::None,
        flags: FLAG_KEYFRAME_START,
        crc32: crc,
    }));
    sh.start_ns = sh.start_ns.min(start);
    sh.end_ns = sh.end_ns.max(end);
    let start_ns = sh.start_ns;
    let end_ns = sh.end_ns;
    sh.writer.append(&IndexDelta::Time { start_ns, end_ns });
    sh.persist()?;
    sh.blocks.push(LiveBlock {
        pack_offset: offset,
        len: length as usize,
        channels: vec![id],
        end_ns: end,
    });
    Ok(())
}

/// Sealing and recovery run the same operation. The journal is in physical
/// write order; a seekable index is grouped by track. Ignore only the
/// uncommitted suffix after the last fully written block.
pub(super) fn seal(idx: &mut PackageIndex) -> Result<()> {
    type Entry = (BlockRecord, Option<(GopRecord, Vec<FrameRecord>)>);
    let mut groups: BTreeMap<u32, Vec<Entry>> = BTreeMap::new();
    let mut gops = std::mem::take(&mut idx.gops).into_iter();
    let mut frames = std::mem::take(&mut idx.frames).into_iter();
    for block in std::mem::take(&mut idx.blocks) {
        let extra = if block.track_id == TRACK_ID {
            None
        } else {
            let gop = gops.next().ok_or("missing GOP")?;
            let count = usize::try_from(block.message_count)?;
            if count == 0
                || count > 4096
                || gop.frame_count != block.message_count
                || gop.pack_offset
                    != block
                        .pack_offset
                        .checked_add(u64::from(BLOCK_HEADER_LENGTH))
                        .ok_or("GOP overflow")?
                || gop.byte_length != block.stored_size
                || gop.start_pts_ns != block.start_time_ns
            {
                return Err("damaged GOP index".into());
            }
            let entries: Vec<_> = frames.by_ref().take(count).collect();
            let mut cursor = 0;
            for (i, entry) in entries.iter().enumerate() {
                if entry.byte_offset != cursor
                    || entry.is_keyframe() != (i == 0)
                    || entry.byte_length == 0
                {
                    return Err("invalid GOP frame offset or keyframe".into());
                }
                cursor = cursor
                    .checked_add(entry.byte_length)
                    .ok_or("frame length overflow")?;
            }
            if entries.len() != count
                || cursor != gop.byte_length
                || entries[0].pts_ns != block.start_time_ns
                || entries[count - 1].pts_ns != block.end_time_ns
            {
                return Err("incomplete GOP frame table".into());
            }
            Some((gop, entries))
        };
        groups
            .entry(block.track_id)
            .or_default()
            .push((block, extra));
    }
    idx.tracks.retain(|t| groups.contains_key(&t.track_id));
    idx.channels.retain(|c| groups.contains_key(&c.track_id));
    for track in &mut idx.tracks {
        let id = track.track_id;
        let blocks = groups.remove(&id).ok_or("duplicate track")?;
        track.channel_ids = idx
            .channels
            .iter()
            .filter(|c| c.track_id == id)
            .map(|c| c.channel_id)
            .collect();
        if id != TRACK_ID {
            if track.kind != TrackKind::Video
                || track.channel_ids.len() != 1
                || id != u32::from(track.channel_ids[0])
            {
                return Err("invalid video channel".into());
            }
            let schema = idx
                .schemas
                .iter()
                .find(|s| u32::from(s.schema_id) == id)
                .ok_or("video schema missing")?;
            let mut config: Value = serde_json::from_slice(&schema.data)?;
            track.codec = config["codec"].as_str().ok_or("codec")?.into();
            track.extradata =
                STANDARD.decode(config["extradata"].take().as_str().ok_or("extradata")?)?;
            track.gop_ns = config["gopNs"].as_u64().ok_or("GOP length")?;
            track.codec_config = config.to_string();
            let first = blocks[0].0.start_time_ns;
            let last = blocks[blocks.len() - 1].0.end_time_ns;
            if last > first {
                let payload: u64 = blocks.iter().map(|b| b.0.stored_size).sum();
                track.declared_bitrate =
                    ((u128::from(payload) * 1_000_000_000) / u128::from(last - first)) as u64;
            }
        }
        track.block_first = idx.blocks.len() as u32;
        track.gop_first = idx.gops.len() as u32;
        track.frame_first = idx.frames.len() as u64;
        for (block, extra) in blocks {
            idx.blocks.push(block);
            if let Some((gop, entries)) = extra {
                idx.gops.push(gop);
                idx.frames.extend(entries);
            }
        }
        track.block_count = idx.blocks.len() as u32 - track.block_first;
        track.gop_count = idx.gops.len() as u32 - track.gop_first;
        track.frame_count = idx.frames.len() as u64 - track.frame_first;
    }
    if !groups.is_empty() {
        return Err("unknown video track".into());
    }
    Ok(())
}
