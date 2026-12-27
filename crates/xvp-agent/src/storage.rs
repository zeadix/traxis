//! Acknowledged blocks are durable before their journal entries. Recovery only
//! reads the original recording and publishes a new directory, manifest last.
use super::*;
use std::{
    fs::{self, File},
    io::{self, Read},
    path::Path,
};
use xv_format::{
    bytes::Reader, crc::extend_payload, stream_index::replay, BlockRecord, BLOCK_HEADER_LENGTH,
    FLAG_HAS_CELL_TABLE, FLAG_KEYFRAME_START, PACK_MAGIC,
};

fn invalid(e: impl std::fmt::Display) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, e.to_string())
}

pub fn create(dir: &Path) -> io::Result<(File, File)> {
    fs::create_dir_all(dir.join("tracks"))?;
    let journal = File::create_new(dir.join("live.xvidxs"))?;
    let mut pack = File::create_new(dir.join(PACK_PATH))?;
    pack.write_all(&PACK_MAGIC)?;
    pack.sync_all()?;
    // A flushed block is only recoverable if the directory entries of both
    // the pack and journal also survive an interruption.
    sync_layout(dir)?;
    Ok((pack, journal))
}

fn sync_layout(dir: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        File::open(dir.join("tracks"))?.sync_all()?;
        File::open(dir)?.sync_all()?;
        let parent = dir
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        File::open(parent)?.sync_all()?;
    }
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}

fn publish(dir: &Path, name: &str, bytes: &[u8]) -> io::Result<()> {
    let path = dir.join(name);
    let mut file = File::create_new(&path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

// Validate the journal against the pack before copying. Old state writers
// left both flags and CRC empty. Only repair that pair after checking the data.
fn verify_block(b: &mut BlockRecord, bytes: &[u8]) -> Result<()> {
    let h = BlockHeader::decode(bytes)?;
    let legacy = h.track_id == TRACK_ID
        && h.compression == Compression::None
        && b.flags == 0
        && b.crc32 == 0;
    if b.block_length != bytes.len() as u64
        || h.track_id != b.track_id
        || h.compression != b.compression
        || h.uncompressed_size != b.uncompressed_size
        || h.stored_size != b.stored_size
        || h.message_count == 0
        || u64::from(h.message_count) != b.message_count
        || h.start_time_ns != b.start_time_ns
        || h.end_time_ns != b.end_time_ns
        || h.start_time_ns > h.end_time_ns
        || (!legacy && (u64::from(h.flags) != b.flags || h.payload_crc32 != b.crc32))
    {
        return Err("block does not match journal".into());
    }
    let mut r = Reader::new(bytes);
    r.bytes(usize::from(BLOCK_HEADER_LENGTH))?;
    let table = r.bytes(usize::try_from(h.cell_table_length)?)?;
    let payload = r.bytes(usize::try_from(h.stored_size)?)?;
    let crc = if b.track_id == TRACK_ID {
        if u64::from(h.flags) != FLAG_HAS_CELL_TABLE
            || h.cell_table_offset != u64::from(BLOCK_HEADER_LENGTH)
            || h.secondary_index_offset != r.position() as u64
        {
            return Err("invalid state block layout".into());
        }
        let secondary = r.bytes(usize::try_from(h.secondary_index_length)?)?;
        verify_cells(&h, table, payload, secondary)?
    } else {
        if h.compression != Compression::None
            || h.uncompressed_size != h.stored_size
            || u64::from(h.flags) != FLAG_KEYFRAME_START
            || h.cell_table_offset != 0
            || !table.is_empty()
            || h.secondary_index_offset != u64::from(BLOCK_HEADER_LENGTH)
            || h.secondary_index_length != 0
        {
            return Err("invalid video block layout".into());
        }
        extend_payload(0, payload)
    };
    if r.remaining() != 0 || crc != h.payload_crc32 {
        return Err("block integrity check failed".into());
    }
    b.flags = u64::from(h.flags);
    b.crc32 = h.payload_crc32;
    Ok(())
}

// Iterate the two tables in lockstep with the actual message prefixes. This
// avoids allocating vectors from untrusted counts or retaining decoded cells.
fn verify_cells(h: &BlockHeader, table: &[u8], payload: &[u8], secondary: &[u8]) -> Result<u32> {
    let mut table = Reader::new(table);
    let mut payload = Reader::new(payload);
    let mut index = Reader::new(secondary);
    let mut decoded = Vec::new();
    let mut crc = 0;
    let mut remaining = h.uncompressed_size;
    let mut messages = u64::from(h.message_count);
    let mut delta = 0;
    let mut previous = h.start_time_ns;
    let count = table.uvarint()?;
    if count == 0
        || count > messages
        || (h.compression == Compression::Zstd && remaining > LIMIT as u64)
    {
        return Err("invalid cell count or block size".into());
    }
    for i in 0..count {
        let channel = table.u16()?;
        let n = table.uvarint()?;
        let start = h
            .start_time_ns
            .checked_add(table.uvarint()?)
            .ok_or("cell time overflow")?;
        let end = start
            .checked_add(table.uvarint()?)
            .ok_or("cell duration overflow")?;
        let size = table.uvarint()?;
        let stored = table.uvarint()?;
        if table.uvarint()? != delta
            || n == 0
            || n > messages
            || size > remaining
            || size < n * MESSAGE_PREFIX_LENGTH as u64
            || (i == 0 && start != h.start_time_ns)
        {
            return Err("invalid cell bounds".into());
        }
        delta = stored;
        messages -= n;
        remaining -= size;
        let bytes = payload.bytes(usize::try_from(stored)?)?;
        let raw = match h.compression {
            Compression::None => bytes,
            Compression::Zstd => {
                if zstd::zstd_safe::find_frame_compressed_size(bytes) != Ok(bytes.len()) {
                    return Err("invalid compressed cell".into());
                }
                decoded.clear();
                let mut decoder = zstd::stream::read::Decoder::with_buffer(bytes)?;
                decoder.window_log_max(27)?;
                decoder.take(size + 1).read_to_end(&mut decoded)?;
                &decoded
            }
            _ => return Err("unsupported recording compression".into()),
        };
        if raw.len() as u64 != size {
            return Err("cell length mismatch".into());
        }
        crc = extend_payload(crc, raw);
        let mut raw = Reader::new(raw);
        for j in 0..n {
            let offset = raw.position() as u64;
            let id = raw.u16()?;
            raw.u32()?; // sequence
            let time = raw.u64()?;
            raw.u64()?; // publish time
            let len = raw.len_prefixed_bytes()?.len() as u64;
            if id != channel
                || time < previous
                || (j == 0 && time != start)
                || index.uvarint()? != u64::from(id)
                || index.uvarint()? != time - h.start_time_ns
                || index.uvarint()? != i
                || index.uvarint()? != offset
                || index.uvarint()? != len
                || index.uvarint()? != 0
            {
                return Err("message does not match cell index".into());
            }
            previous = time;
        }
        if raw.remaining() != 0 || previous != end {
            return Err("cell extent mismatch".into());
        }
    }
    if table.remaining() != 0
        || payload.remaining() != 0
        || index.remaining() != 0
        || remaining != 0
        || messages != 0
        || previous != h.end_time_ns
    {
        return Err("incomplete cell block".into());
    }
    Ok(crc)
}

pub fn finish(dir: &Path, recovery: Option<&Path>) -> io::Result<()> {
    let mut idx = replay(&fs::read(dir.join("live.xvidxs"))?)
        .map_err(invalid)?
        .index;
    if idx.file_paths != [PACK_PATH] || idx.tracks.first().is_none_or(|t| t.track_id != TRACK_ID) {
        return Err(invalid("unexpected journal layout"));
    }
    let mut pack = File::open(dir.join(PACK_PATH))?;
    let mut offset = PACK_MAGIC.len() as u64;
    let mut messages = 0u64;
    let mut valid = 0;
    let mut copy = None;
    if let Some(dest) = recovery {
        fs::create_dir(dest)?;
        fs::create_dir(dest.join("tracks"))?;
        let mut file = File::create_new(dest.join(PACK_PATH))?;
        file.write_all(&PACK_MAGIC)?;
        copy = Some(file);
        // Early versions wrote a headerless live pack.
        let mut cursor = idx.blocks.first().map(|b| b.pack_offset).unwrap_or(offset);
        if cursor != 0 && cursor != offset {
            return Err(invalid("bad initial offset"));
        }
        if cursor != 0 {
            let mut magic = [0; PACK_MAGIC.len()];
            pack.read_exact(&mut magic)?;
            if magic != PACK_MAGIC {
                return Err(invalid("invalid pack magic"));
            }
        }
        let file_size = pack.metadata()?.len();
        let total = idx.blocks.len();
        for b in &mut idx.blocks {
            if b.pack_offset != cursor
                || b.pack_path_id != 0
                || !(u64::from(BLOCK_HEADER_LENGTH)..=256 * 1024 * 1024).contains(&b.block_length)
            {
                return Err(invalid("invalid block offset or length"));
            }
            let available = file_size.saturating_sub(cursor);
            if b.block_length > available {
                if valid + 1 != total {
                    return Err(invalid("truncated block before journal tail"));
                }
                // A corrupt journal length must not turn a complete final
                // block into a silently discarded interrupted write.
                if available >= u64::from(BLOCK_HEADER_LENGTH) {
                    let mut header = [0; BLOCK_HEADER_LENGTH as usize];
                    pack.read_exact(&mut header)?;
                    let h = BlockHeader::decode(&header).map_err(invalid)?;
                    if u64::from(BLOCK_HEADER_LENGTH)
                        .checked_add(h.cell_table_length)
                        .and_then(|v| v.checked_add(h.stored_size))
                        .and_then(|v| v.checked_add(h.secondary_index_length))
                        != Some(b.block_length)
                    {
                        return Err(invalid("damaged journal block length"));
                    }
                }
                break;
            }
            let mut buf = vec![0; b.block_length as usize];
            pack.read_exact(&mut buf)?;
            verify_block(b, &buf).map_err(invalid)?;
            copy.as_mut().unwrap().write_all(&buf)?;
            b.pack_offset = offset;
            offset += b.block_length;
            cursor += b.block_length;
            valid += 1;
        }
        if valid < idx.blocks.len() {
            eprintln!(
                "Incomplete tail: retained {valid} of {} blocks",
                idx.blocks.len()
            );
        }
        idx.blocks.truncate(valid);
    }
    if let Some(out) = copy {
        out.sync_all()?;
    }
    let dir = recovery.unwrap_or(dir);
    if idx.blocks.is_empty() {
        return Err(invalid("no complete blocks"));
    }
    video::seal(&mut idx).map_err(invalid)?;
    idx.start_time_ns = idx.blocks.iter().map(|b| b.start_time_ns).min().unwrap();
    idx.end_time_ns = idx.blocks.iter().map(|b| b.end_time_ns).max().unwrap();
    for b in &idx.blocks {
        messages += b.message_count;
    }
    let bytes = idx.encode().map_err(invalid)?;
    let channels:Vec<_>=idx.channels.iter().map(|c|serde_json::json!({
        "id":c.channel_id.to_string(),"topic":c.topic,"message_encoding":c.message_encoding,
        "schema_name":idx.schemas.iter().find(|s|s.schema_id==c.schema_id).map(|s|&s.name),"paths":[]
    })).collect();
    let manifest = serde_json::json!({
        "format_version":2,"generator_version":concat!("traxis-agent ",env!("CARGO_PKG_VERSION")),
        "index":{"size":bytes.len().to_string(),"path":"index.bin"},"shell":"dir",
        "time":{"start_ns":idx.start_time_ns.to_string(),"end_ns":idx.end_time_ns.to_string()},
        "message_count":messages.to_string(),"block_count":idx.blocks.len().to_string(),
        "pack_count":"1","track_count":idx.tracks.len().to_string(),"channels":channels,
        "package_bytes":(fs::metadata(dir.join(PACK_PATH))?.len()+bytes.len() as u64).to_string()
    });
    publish(dir, "index.bin", &bytes)?;
    publish(dir, ".build-complete", b"ok")?;
    publish(dir, "manifest.partial", &serde_json::to_vec(&manifest)?)?;
    fs::rename(dir.join("manifest.partial"), dir.join("manifest.json"))?;
    sync_layout(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(compression: Compression) -> (BlockRecord, Vec<u8>) {
        let mut builder = BlockBuilder::new(TRACK_ID);
        for (sequence, channel_id) in [3, 3, 2].into_iter().enumerate() {
            builder
                .push(MessageRecord {
                    channel_id,
                    sequence: sequence as u32,
                    log_time_ns: sequence as u64 + 10,
                    publish_time_ns: 1,
                    data: vec![channel_id as u8; 6000],
                })
                .unwrap();
        }
        let bytes = builder
            .finish(compression, |raw| {
                (compression == Compression::Zstd).then(|| zstd::bulk::compress(raw, 1).unwrap())
            })
            .unwrap();
        let h = BlockHeader::decode(&bytes).unwrap();
        let b = BlockRecord {
            track_id: TRACK_ID,
            pack_path_id: 0,
            pack_offset: 8,
            block_length: bytes.len() as u64,
            start_time_ns: 10,
            end_time_ns: 12,
            message_count: 3,
            uncompressed_size: h.uncompressed_size,
            stored_size: h.stored_size,
            compression,
            flags: u64::from(h.flags),
            crc32: h.payload_crc32,
        };
        (b, bytes)
    }

    #[test]
    fn legacy_blank_index_checksums_are_restored_after_verification() {
        let (mut b, bytes) = block(Compression::None);
        let expected = b.clone();
        b.flags = 0;
        b.crc32 = 0;
        verify_block(&mut b, &bytes).unwrap();
        assert_eq!(b, expected);
        b.crc32 ^= 1;
        assert!(verify_block(&mut b, &bytes).is_err());
    }

    #[test]
    fn compressed_cells_check_decoded_payload_secondary_table_and_declared_sizes() {
        let (mut b, bytes) = block(Compression::Zstd);
        verify_block(&mut b, &bytes).unwrap();
        let mut h = BlockHeader::decode(&bytes).unwrap();
        let start = usize::from(BLOCK_HEADER_LENGTH) + h.cell_table_length as usize;
        for pos in [usize::from(BLOCK_HEADER_LENGTH), start, bytes.len() - 1] {
            let mut bad = bytes.clone();
            bad[pos] ^= 1;
            assert!(verify_block(&mut b, &bad).is_err());
        }
        // Both journal and block header agree on the wrong CRC. Only decoding
        // the original bytes detects this.
        let mut bad = bytes.clone();
        h.payload_crc32 ^= 1;
        let mut forged = b.clone();
        forged.crc32 = h.payload_crc32;
        bad[..usize::from(BLOCK_HEADER_LENGTH)].copy_from_slice(&h.encode());
        assert!(verify_block(&mut forged, &bad).is_err());
        h = BlockHeader::decode(&bytes).unwrap();
        h.uncompressed_size = u64::MAX;
        forged = b.clone();
        forged.uncompressed_size = u64::MAX;
        bad[..usize::from(BLOCK_HEADER_LENGTH)].copy_from_slice(&h.encode());
        assert!(verify_block(&mut forged, &bad).is_err());
        h = BlockHeader::decode(&bytes).unwrap();
        h.cell_table_length = u64::MAX;
        bad[..usize::from(BLOCK_HEADER_LENGTH)].copy_from_slice(&h.encode());
        assert!(verify_block(&mut b, &bad).is_err());
        bad = bytes.clone();
        bad.push(0);
        b.block_length += 1;
        assert!(verify_block(&mut b, &bad).is_err());
    }
}
