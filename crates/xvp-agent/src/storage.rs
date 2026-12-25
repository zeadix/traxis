//! Acknowledged blocks are durable before their journal entries. Recovery only
//! reads the original recording and publishes a new directory, manifest last.
use super::*;
use std::{
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom},
    path::Path,
};
use xv_format::{stream_index::replay, PACK_MAGIC};

fn invalid(e: impl std::fmt::Display) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, e.to_string())
}

pub fn create(dir: &Path) -> io::Result<(File, File)> {
    fs::create_dir_all(dir.join("tracks"))?;
    let journal = File::create_new(dir.join("live.xvidxs"))?;
    let mut pack = File::create_new(dir.join(PACK_PATH))?;
    pack.write_all(&PACK_MAGIC)?;
    pack.sync_all()?;
    Ok((pack, journal))
}

fn publish(dir: &Path, name: &str, bytes: &[u8]) -> io::Result<()> {
    let path = dir.join(name);
    let mut file = File::create_new(&path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

pub fn finish(dir: &Path, recovery: Option<&Path>) -> io::Result<()> {
    let mut idx = replay(&fs::read(dir.join("live.xvidxs"))?)
        .map_err(invalid)?
        .index;
    if idx.file_paths != [PACK_PATH] || idx.tracks.len() != 1 || idx.tracks[0].track_id != TRACK_ID
    {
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
        pack.seek(SeekFrom::Start(cursor))?;
        for b in &mut idx.blocks {
            if b.pack_offset != cursor || b.pack_path_id != 0 || b.block_length > 256 * 1024 * 1024
            {
                return Err(invalid("invalid block offset or length"));
            }
            let mut buf = vec![0; b.block_length as usize];
            if let Err(e) = pack.read_exact(&mut buf) {
                if e.kind() == io::ErrorKind::UnexpectedEof {
                    break;
                }
                return Err(e);
            }
            let header = BlockHeader::decode(&buf).map_err(invalid)?;
            let start = 96u64
                .checked_add(header.cell_table_length)
                .ok_or_else(|| invalid("invalid cell table"))?;
            let end = start
                .checked_add(header.stored_size)
                .ok_or_else(|| invalid("invalid size"))?;
            let payload = buf
                .get(start as usize..end as usize)
                .ok_or_else(|| invalid("invalid block"))?;
            if header.compression != Compression::None
                || xv_format::crc::crc32(payload) != header.payload_crc32
                || header.message_count as u64 != b.message_count
                || header.start_time_ns != b.start_time_ns
                || header.end_time_ns != b.end_time_ns
            {
                return Err(invalid("block integrity check failed"));
            }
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
    idx.tracks[0].channel_ids = idx.channels.iter().map(|c| c.channel_id).collect();
    idx.tracks[0].block_count = idx.blocks.len() as u32;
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
        "pack_count":"1","track_count":"1","channels":channels,
        "package_bytes":(fs::metadata(dir.join(PACK_PATH))?.len()+bytes.len() as u64).to_string()
    });
    publish(dir, "index.bin", &bytes)?;
    publish(dir, ".build-complete", b"ok")?;
    publish(dir, "manifest.partial", &serde_json::to_vec(&manifest)?)?;
    fs::rename(dir.join("manifest.partial"), dir.join("manifest.json"))?;
    #[cfg(unix)]
    File::open(dir)?.sync_all()?;
    Ok(())
}
