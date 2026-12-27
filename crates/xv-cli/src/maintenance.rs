//! Read-only range benchmark and no-clobber recovery of truncated single files.
use crate::cli::CliError;
use std::{fs::File, path::Path, time::Instant};
use xv_cli::{package::Package, validate};

pub fn repair(args: &[String]) -> Result<String, CliError> {
    let [source, flag, dest] = args else {
        return Err(CliError::usage("repair <file.xvp> -o <new.xvp>"));
    };
    if !matches!(flag.as_str(), "-o" | "--output") {
        return Err(CliError::usage("repair <file.xvp> -o <new.xvp>"));
    }
    let dest = Path::new(dest);
    if dest.try_exists().map_err(io)? {
        return Err(CliError::data("output already exists"));
    }
    let mut input = File::open(source).map_err(io)?;
    if !input.metadata().map_err(io)?.is_file() {
        return Err(CliError::data("expected an XVP file"));
    }
    let mut temp =
        tempfile::NamedTempFile::new_in(dest.parent().unwrap_or(Path::new("."))).map_err(io)?;
    let entries = xv_bundle::rebuild_directory(&mut input, temp.as_file_mut())
        .map_err(|e| CliError::data(e.to_string()))?;
    temp.as_file().sync_all().map_err(io)?;
    let report = validate::validate_path(temp.path(), None)?;
    if !report.errors.is_empty() || report.crc_checked != report.blocks {
        return Err(CliError::data(format!(
            "recovered file did not pass validation: {:?}",
            report.errors
        )));
    }
    temp.persist_noclobber(dest).map_err(|e| io(e.error))?;
    Ok(format!(
        "OK {} entries, {} blocks verified",
        entries, report.blocks
    ))
}

fn io(e: std::io::Error) -> CliError {
    CliError::data(e.to_string())
}

pub fn benchmark(args: &[String]) -> Result<String, CliError> {
    let [path] = args else {
        return Err(CliError::usage("benchmark <pkg-dir|pkg.xvp>"));
    };
    let path = Path::new(path);
    let start = Instant::now();
    let package = Package::open(path)?;
    let open = start.elapsed();
    let index = package.index("")?;
    let ready = start.elapsed();
    let mut timings = Vec::new();
    let mut bytes = 0;
    let samples = index.blocks.len().min(64);
    // Interleave the first and second halves of an evenly spaced sample.
    // Include both ends and read at most 4 MiB in addition to the index.
    for i in 0..samples {
        let ordinal = if i % 2 == 0 {
            i / 2
        } else {
            samples - 1 - i / 2
        };
        let pos = ordinal * (index.blocks.len() - 1) / samples.saturating_sub(1).max(1);
        let b = &index.blocks[pos];
        let name = index
            .file_paths
            .get(b.pack_path_id as usize)
            .ok_or_else(|| CliError::data("invalid pack reference"))?;
        let t = Instant::now();
        let payload = package.read(name, Some((b.pack_offset, b.block_length.min(65536))))?;
        timings.push(t.elapsed().as_nanos() as u64);
        let header =
            xv_format::BlockHeader::decode(&payload).map_err(|e| CliError::data(e.to_string()))?;
        if header.track_id != b.track_id {
            return Err(CliError::data("track mismatch"));
        }
        bytes += payload.len();
    }
    timings.sort_unstable();
    let percentile = |p: usize| {
        timings
            .get((samples * p).div_ceil(100).saturating_sub(1))
            .copied()
    };
    Ok(serde_json::json!({
        "version":1,"bundle":path.is_file(),"open_ns":open.as_nanos() as u64,
        "index_ready_ns":ready.as_nanos() as u64,"blocks":index.blocks.len(),
        "tracks":index.tracks.len(),"sample_count":samples,"sample_bytes":bytes,
        "read_p50_ns":percentile(50),"read_p95_ns":percentile(95),"read_max_ns":timings.last()
    })
    .to_string())
}
