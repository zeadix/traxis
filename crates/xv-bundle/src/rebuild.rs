//! Recover a lost ZIP directory from intact, contiguous XVP store records.
//! No scanning for magic inside payloads. Never guess through damaged data.
use super::*;
use std::io::{Read, Seek, SeekFrom, Write};

pub fn rebuild_directory(input: &mut std::fs::File, output: &mut std::fs::File) -> Result<usize> {
    if output.metadata()?.len() != 0 {
        return Err(err("expected an empty temporary file"));
    }
    input.rewind()?;
    output.rewind()?;
    let end = input.metadata()?.len();
    let mut entries = Vec::new();
    let mut names = std::collections::HashSet::new();
    let mut buf = vec![0; 256 * 1024];
    let mut tail = Vec::new();
    let mut directory_bytes = 0u64;
    loop {
        let offset = input.stream_position()?;
        if offset == end {
            break;
        }
        let mut header = [0; 30];
        let prefix_size = (end - offset).min(4) as usize;
        input.read_exact(&mut header[..prefix_size])?;
        let signature = u32_at(&header, 0)?;
        if prefix_size < 4 || signature == SIG_CENTRAL {
            // A truncated central directory must agree with the regenerated prefix.
            // Otherwise an older sidecar generation could silently be restored.
            if end - offset > MAX_TAIL_WINDOW {
                return Err(err("directory too large or appended generations"));
            }
            input.seek(SeekFrom::Start(offset))?;
            input.take(MAX_TAIL_WINDOW + 1).read_to_end(&mut tail)?;
            break;
        }
        if signature != SIG_LOCAL {
            return Err(err("invalid local entry signature"));
        }
        input.read_exact(&mut header[4..])?;
        if u16_at(&header, 6)? != 0 || u16_at(&header, 8)? != 0 {
            return Err(err("unsupported ZIP flags or compression"));
        }
        let crc = u32_at(&header, 14)?;
        let size32 = u32_at(&header, 18)?;
        if size32 != u32_at(&header, 22)? {
            return Err(err("inconsistent store entry sizes"));
        }
        let name_len = u16_at(&header, 26)? as usize;
        let extra_len = u16_at(&header, 28)? as usize;
        directory_bytes += 46 + name_len as u64 + 28;
        if directory_bytes + 98 > MAX_TAIL_WINDOW {
            return Err(err("too many local entries"));
        }
        let mut name = vec![0; name_len];
        input.read_exact(&mut name)?;
        let name = String::from_utf8(name).map_err(|_| err("invalid entry name"))?;
        if name.contains(['\\', ':', '\0'])
            || name.split('/').any(|s| matches!(s, "" | "." | ".."))
            || !names.insert(name.clone())
        {
            return Err(err("invalid or duplicate entry name"));
        }
        let mut extra = vec![0; extra_len];
        input.read_exact(&mut extra)?;
        let size = if size32 == U32_MAX {
            if extra_len != 20
                || u16_at(&extra, 0)? != ZIP64_EXTRA_ID
                || u16_at(&extra, 2)? != 16
                || u64_at(&extra, 4)? != u64_at(&extra, 12)?
            {
                return Err(err("invalid local ZIP64 sizes"));
            }
            u64_at(&extra, 4)?
        } else {
            if extra_len != 0 {
                return Err(err("unexpected local extra data"));
            }
            u64::from(size32)
        };
        if size > end.saturating_sub(input.stream_position()?) {
            return Err(err("truncated entry"));
        }
        output.write_all(&header)?;
        output.write_all(name.as_bytes())?;
        output.write_all(&extra)?;
        let mut remaining = size;
        let mut actual = 0;
        while remaining > 0 {
            let n = remaining.min(buf.len() as u64) as usize;
            input.read_exact(&mut buf[..n])?;
            actual = xv_format::crc::extend_payload(actual, &buf[..n]);
            output.write_all(&buf[..n])?;
            remaining -= n as u64;
        }
        if actual != crc {
            return Err(err(format!("local CRC mismatch: {name}")));
        }
        entries.push(WriterEntry {
            name,
            crc,
            size,
            local_header_offset: offset,
        });
    }
    if !names.contains("index.bin") || !names.contains("manifest.json") {
        return Err(err("missing XVP metadata"));
    }
    let mut directory = Vec::new();
    write_central_directory(&mut directory, &entries, output.stream_position()?, false);
    if tail.len() >= directory.len() || !directory.starts_with(&tail) {
        return Err(err(
            "not a truncated XVP directory or contains appended sidecars",
        ));
    }
    output.write_all(&directory)?;
    Ok(entries.len())
}
