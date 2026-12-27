//! xv-bundle：XVP 单文件 bundle（zip-store，ZIP64）读写与寻址适配。
//! 规范：docs/format-spec.md §1.2、§4.10。
//!
//! - 容器层**永不压缩**（store 方法）：压缩只存在于格式内部最小单元（cell/GOP），
//!   因此支持 Range 随机访问与 mmap 零解压。
//! - 时间戳固定为 1980-01-01，写入顺序由调用方决定（确定性）。
//! - 远程流式加载：先取尾部（EOCD/EOCD64 + 中央目录），再按条目偏移取数据；
//!   打开共 3 次小请求，绝无"全量下载再解压"。
//!
//! ZIP 细节遵循 APPNOTE：中央目录 32 位字段为 0xFFFFFFFF 标记时，
//! 对应 8 字节字段按固定顺序出现在 ZIP64 extra（id 0x0001）中。

#[cfg(not(target_arch = "wasm32"))]
mod local;
#[cfg(not(target_arch = "wasm32"))]
pub use local::LocalPackage;
mod rebuild;
pub use rebuild::rebuild_directory;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use xv_format::bytes::{put_u16, put_u32, put_u64, Reader};
use xv_format::crc::crc32;
use xv_format::{FormatError, PackResolver, PackageIndex, Result};

pub const SIG_LOCAL: u32 = 0x0403_4b50;
pub const SIG_CENTRAL: u32 = 0x0201_4b50;
pub const SIG_EOCD: u32 = 0x0605_4b50;
pub const SIG_EOCD64: u32 = 0x0606_4b50;
pub const SIG_EOCD64_LOCATOR: u32 = 0x0706_4b50;

const ZIP64_EXTRA_ID: u16 = 0x0001;
/// DOS 日期 1980-01-01（确定性：构建时间不进字节流）。
const DOS_DATE_EPOCH: u16 = 0x0021;
/// version made by：Unix (3) / 规范 3.0。
const VERSION_MADE_BY: u16 = 0x031E;
const U32_MAX: u32 = 0xFFFF_FFFF;

fn err(msg: impl Into<String>) -> FormatError {
    FormatError::InconsistentIndex(msg.into())
}

fn u16_at(bytes: &[u8], pos: usize) -> Result<u16> {
    let b = bytes.get(pos..pos + 2).ok_or(FormatError::UnexpectedEof)?;
    Ok(u16::from_le_bytes([b[0], b[1]]))
}

fn u32_at(bytes: &[u8], pos: usize) -> Result<u32> {
    let b = bytes.get(pos..pos + 4).ok_or(FormatError::UnexpectedEof)?;
    Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
}

fn u64_at(bytes: &[u8], pos: usize) -> Result<u64> {
    let b = bytes.get(pos..pos + 8).ok_or(FormatError::UnexpectedEof)?;
    Ok(u64::from_le_bytes([
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
    ]))
}

fn read_u64_stream(bytes: &[u8], pos: &mut usize) -> Result<u64> {
    let v = u64_at(bytes, *pos)?;
    *pos += 8;
    Ok(v)
}

// ---------------------------------------------------------------- 写入

struct WriterEntry {
    name: String,
    crc: u32,
    size: u64,
    local_header_offset: u64,
}

/// 单文件 bundle 写入器（内存版；转换器的文件直写版在 xv-convert 中封装）。
/// 无数据描述符（尺寸写入前已知，确定性优先）。
pub struct BundleWriter {
    buf: Vec<u8>,
    entries: Vec<WriterEntry>,
    force_zip64: bool,
}

impl Default for BundleWriter {
    fn default() -> Self {
        Self::new()
    }
}

impl BundleWriter {
    pub fn new() -> Self {
        Self::with_options(false)
    }

    /// `force_zip64`：即使未超界也写 EOCD64 与 ZIP64 extra（测试大包路径用）。
    pub fn with_options(force_zip64: bool) -> Self {
        Self {
            buf: Vec::new(),
            entries: Vec::new(),
            force_zip64,
        }
    }

    /// 追加一个条目（store，不压缩）。
    pub fn add(&mut self, name: &str, data: &[u8]) -> Result<()> {
        let e = write_local_entry(&mut self.buf, name, data)?;
        self.entries.push(e);
        Ok(())
    }

    pub fn entry_count(&self) -> usize {
        self.entries.len()
    }

    /// 写中央目录 + EOCD（必要时 ZIP64），返回 bundle 字节。
    pub fn finish(mut self) -> Result<Vec<u8>> {
        let cd_offset = self.buf.len() as u64;
        write_central_directory(&mut self.buf, &self.entries, cd_offset, self.force_zip64);
        Ok(self.buf)
    }
}

/// Write local headers and payloads directly to the destination. Only the directory,
/// one I/O buffer, and a single local header need to remain resident.
pub struct StreamWriter<W> {
    out: W,
    entries: Vec<WriterEntry>,
    names: std::collections::HashSet<String>,
    buffer: Vec<u8>,
}

impl<W: std::io::Write + std::io::Seek> StreamWriter<W> {
    pub fn new(out: W) -> Self {
        Self {
            out,
            entries: Vec::new(),
            names: std::collections::HashSet::new(),
            buffer: vec![0; 256 * 1024],
        }
    }

    pub fn add(&mut self, name: &str, mut input: impl std::io::Read, size: u64) -> Result<()> {
        use std::io::SeekFrom;
        if !self.names.insert(name.to_string()) {
            return Err(err("duplicate bundle entry"));
        }
        let offset = self.out.stream_position()?;
        let mut header = Vec::new();
        write_local_header(&mut header, name, size, 0)?;
        self.out.write_all(&header)?;
        let mut crc = 0;
        let mut remaining = size;
        while remaining != 0 {
            let count = remaining.min(self.buffer.len() as u64) as usize;
            input.read_exact(&mut self.buffer[..count])?;
            crc = xv_format::crc::extend_payload(crc, &self.buffer[..count]);
            self.out.write_all(&self.buffer[..count])?;
            remaining -= count as u64;
        }
        if input.read(&mut self.buffer[..1])? != 0 {
            return Err(err("source grew while bundling"));
        }
        let end = self.out.stream_position()?;
        self.out.seek(SeekFrom::Start(offset + 14))?;
        self.out.write_all(&crc.to_le_bytes())?;
        self.out.seek(SeekFrom::Start(end))?;
        self.entries.push(WriterEntry {
            name: name.to_string(),
            crc,
            size,
            local_header_offset: offset,
        });
        Ok(())
    }

    pub fn finish(mut self) -> Result<W> {
        let mut tail = Vec::new();
        write_central_directory(&mut tail, &self.entries, self.out.stream_position()?, false);
        self.out.write_all(&tail)?;
        self.out.flush()?;
        Ok(self.out)
    }
}

fn write_local_header(buf: &mut Vec<u8>, name: &str, size: u64, crc: u32) -> Result<()> {
    if name.len() > u16::MAX as usize {
        return Err(err("bundle entry name too long"));
    }
    let big = size >= u32::MAX as u64;
    put_u32(buf, SIG_LOCAL);
    put_u16(buf, if big { 45 } else { 20 });
    put_u16(buf, 0);
    put_u16(buf, 0);
    put_u16(buf, 0);
    put_u16(buf, DOS_DATE_EPOCH);
    put_u32(buf, crc);
    put_u32(buf, if big { U32_MAX } else { size as u32 });
    put_u32(buf, if big { U32_MAX } else { size as u32 });
    put_u16(buf, name.len() as u16);
    put_u16(buf, if big { 20 } else { 0 });
    buf.extend_from_slice(name.as_bytes());
    if big {
        put_u16(buf, ZIP64_EXTRA_ID);
        put_u16(buf, 16);
        put_u64(buf, size);
        put_u64(buf, size);
    }
    Ok(())
}

fn write_local_entry(buf: &mut Vec<u8>, name: &str, data: &[u8]) -> Result<WriterEntry> {
    let local_header_offset = buf.len() as u64;
    let crc = crc32(data);
    let size = data.len() as u64;
    write_local_header(buf, name, size, crc)?;
    buf.extend_from_slice(data);
    Ok(WriterEntry {
        name: name.to_string(),
        crc,
        size,
        local_header_offset,
    })
}

/// 中央目录 + EOCD（必要时 ZIP64）接在 `buf` 末尾；`cd_offset` 是目录在**文件里**的起点
///（`buf` 可以只是要接到文件末尾的那一段）。
fn write_central_directory(
    buf: &mut Vec<u8>,
    entries: &[WriterEntry],
    cd_offset: u64,
    force_zip64: bool,
) {
    let cd_start = buf.len();
    for e in entries {
        write_central_entry(buf, e, force_zip64);
    }
    let cd_size = buf.len() as u64 - cd_start as u64;

    let need_zip64 = force_zip64
        || entries.len() >= u16::MAX as usize
        || cd_size >= u32::MAX as u64
        || cd_offset >= u32::MAX as u64;
    if need_zip64 {
        let z64_offset = cd_offset + cd_size;
        put_u32(buf, SIG_EOCD64);
        put_u64(buf, 44); // 记录长度（不含 sig + 本字段）
        put_u16(buf, VERSION_MADE_BY);
        put_u16(buf, 45); // version needed 4.5
        put_u32(buf, 0); // disk
        put_u32(buf, 0); // cd 所在 disk
        put_u64(buf, entries.len() as u64);
        put_u64(buf, entries.len() as u64);
        put_u64(buf, cd_size);
        put_u64(buf, cd_offset);
        put_u32(buf, SIG_EOCD64_LOCATOR);
        put_u32(buf, 0);
        put_u64(buf, z64_offset);
        put_u32(buf, 1); // 总 disk 数
    }
    put_u32(buf, SIG_EOCD);
    put_u16(buf, 0); // disk
    put_u16(buf, 0); // cd 所在 disk
    put_u16(
        buf,
        if need_zip64 {
            0xFFFF
        } else {
            entries.len() as u16
        },
    );
    put_u16(
        buf,
        if need_zip64 {
            0xFFFF
        } else {
            entries.len() as u16
        },
    );
    put_u32(buf, if need_zip64 { U32_MAX } else { cd_size as u32 });
    put_u32(
        buf,
        if need_zip64 {
            U32_MAX
        } else {
            cd_offset as u32
        },
    );
    put_u16(buf, 0); // comment len
}

fn write_central_entry(buf: &mut Vec<u8>, e: &WriterEntry, force_zip64: bool) {
    let needs_z64 =
        force_zip64 || e.size >= u32::MAX as u64 || e.local_header_offset >= u32::MAX as u64;
    put_u32(buf, SIG_CENTRAL);
    put_u16(buf, VERSION_MADE_BY);
    put_u16(buf, if needs_z64 { 45 } else { 20 });
    put_u16(buf, 0); // flags
    put_u16(buf, 0); // method：store
    put_u16(buf, 0); // time
    put_u16(buf, DOS_DATE_EPOCH);
    put_u32(buf, e.crc);
    // 压缩/未压缩大小（store 下相同）
    if needs_z64 {
        put_u32(buf, U32_MAX);
        put_u32(buf, U32_MAX);
    } else {
        put_u32(buf, e.size as u32);
        put_u32(buf, e.size as u32);
    }
    put_u16(buf, e.name.len() as u16);
    put_u16(buf, if needs_z64 { 28 } else { 0 }); // extra len
    put_u16(buf, 0); // comment len
    put_u16(buf, 0); // disk start
    put_u16(buf, 0); // internal attrs
    put_u32(buf, 0); // external attrs
    if needs_z64 {
        put_u32(buf, U32_MAX);
    } else {
        put_u32(buf, e.local_header_offset as u32);
    }
    buf.extend_from_slice(e.name.as_bytes());
    if needs_z64 {
        put_u16(buf, ZIP64_EXTRA_ID);
        put_u16(buf, 24); // 3 x u64
        put_u64(buf, e.size); // 未压缩
        put_u64(buf, e.size); // 压缩（store 相同）
        put_u64(buf, e.local_header_offset);
    }
}

// ---------------------------------------------------------------- 读取

/// 中央目录中的条目（全部为绝对值）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BundleEntry {
    pub name: String,
    pub crc32: u32,
    pub size: u64,
    pub local_header_offset: u64,
    /// 条目数据起始偏移（本地头 + 30 + 名长 + extra 长解析而来）。
    pub data_offset: u64,
}

/// 已解析的 bundle（借用底层数据；本地 = mmap 切片，远程 = 已下载的尾部+条目缓冲）。
pub struct BundleReader<'a> {
    bytes: &'a [u8],
    entries: Vec<BundleEntry>,
    by_name: HashMap<String, usize>,
}

impl<'a> BundleReader<'a> {
    /// 解析中央目录并建立名字索引。
    pub fn parse(bytes: &'a [u8]) -> Result<Self> {
        let entries = parse_central_dir(bytes)?;
        let by_name = entries
            .iter()
            .enumerate()
            .map(|(i, e)| (e.name.clone(), i))
            .collect();
        Ok(Self {
            bytes,
            entries,
            by_name,
        })
    }

    pub fn entries(&self) -> &[BundleEntry] {
        &self.entries
    }

    pub fn entry(&self, name: &str) -> Option<&BundleEntry> {
        self.by_name.get(name).map(|&i| &self.entries[i])
    }

    pub fn entry_data(&self, name: &str) -> Result<&'a [u8]> {
        let e = self
            .entry(name)
            .ok_or_else(|| err(format!("bundle entry {name:?} not found")))?;
        self.entry_slice(e, 0, e.size)
    }

    /// 条目内区间读取（偏移相对条目数据起点；不允许读穿条目边界）。
    pub fn entry_slice(&self, e: &BundleEntry, offset: u64, len: u64) -> Result<&'a [u8]> {
        let start = e.data_offset as usize + offset as usize;
        let end = start
            .checked_add(len as usize)
            .ok_or_else(|| err("read length overflow"))?;
        if end > e.data_offset as usize + e.size as usize {
            return Err(FormatError::UnexpectedEof);
        }
        self.bytes.get(start..end).ok_or(FormatError::UnexpectedEof)
    }

    pub fn read_range(&self, name: &str, offset: u64, len: u64) -> Result<&'a [u8]> {
        let e = self
            .entry(name)
            .ok_or_else(|| err(format!("bundle entry {name:?} not found")))?;
        self.entry_slice(e, offset, len)
    }

    /// 校验全部条目的 CRC（`xvdata validate` 用）。返回条目数。
    pub fn verify_all(&self) -> Result<usize> {
        for e in &self.entries {
            let data = self.entry_slice(e, 0, e.size)?;
            let actual = crc32(data);
            if actual != e.crc32 {
                return Err(FormatError::PayloadCrcMismatch {
                    expected: e.crc32,
                    found: actual,
                });
            }
        }
        Ok(self.entries.len())
    }
}

/// `bytes` 相对整个文件的位置：决定 EOCD 里的偏移怎么换算成切片下标。
#[derive(Clone, Copy, PartialEq, Eq)]
enum Layout {
    /// `bytes` 就是整个文件：偏移字段直接是下标
    Whole,
    /// `bytes` 是文件尾部的一段（远程打开只取了末尾）：偏移字段是文件内的绝对偏移
    Tail,
}

/// 从整个文件解析中央目录条目列表（本地 / mmap）。
pub fn parse_central_dir(bytes: &[u8]) -> Result<Vec<BundleEntry>> {
    parse_cd(bytes, Layout::Whole)
}

/// 从文件**尾部的切片**解析中央目录（远程打开：只取了文件末尾一段）。
///
/// EOCD / ZIP64 定位器里的偏移是文件内的绝对偏移，只在切片恰好从文件头开始时等于切片下标——
/// 曾经直接当 下标用，超过首个尾部窗口的 bundle 一律「central directory exceeds EOCD position」。
/// 这里先推出切片在文件里的起点，再把绝对偏移换算进切片：
///
///  - 有 ZIP64 定位器：它记着 ZIP64 EOCD 记录的绝对偏移，而该记录紧挨在定位器之前；
///  - 没有：中央目录紧挨在 EOCD 之前。
///
/// 中央目录没完整落进切片时报 `InconsistentIndex("central directory not in tail")`，调用方应加大窗口再取。
/// 条目的本地文件头不在切片里：数据起点按本写入器的约定算（30 字节头 + 名字，大条目另有 20 字节 ZIP64 长度字段）。
pub fn parse_central_dir_tail(bytes: &[u8]) -> Result<Vec<BundleEntry>> {
    parse_cd(bytes, Layout::Tail)
}

fn parse_cd(bytes: &[u8], layout: Layout) -> Result<Vec<BundleEntry>> {
    // 1. 从尾部向前找 EOCD 签名（含最大注释 65535 + 22 头）。
    //    找不到按「数据不够」报：文件被截断时尾部的这条记录最先丢（一致性向量 bundle-truncated）
    let eocd_pos = find_eocd(bytes).ok_or(FormatError::UnexpectedEof)?;

    // 2. EOCD 字段
    let p = eocd_pos + 4;
    let entries_total = u16_at(bytes, p + 6)?;
    let cd_size_field = u32_at(bytes, p + 8)?;
    let cd_offset_field = u32_at(bytes, p + 12)?;
    let comment_len = u16_at(bytes, p + 16)? as usize;
    if eocd_pos + 22 + comment_len > bytes.len() {
        return Err(FormatError::UnexpectedEof);
    }

    // 3. ZIP64（locator 位于 EOCD 前 20 字节）
    let mut entries = entries_total as u64;
    let mut cd_size = cd_size_field as u64;
    let mut cd_offset = cd_offset_field as u64;
    // 切片起点在文件里的绝对偏移（整文件为 0）
    let mut base = 0u64;
    let has_marker =
        entries_total == 0xFFFF || cd_size_field == U32_MAX || cd_offset_field == U32_MAX;
    match eocd_pos.checked_sub(20) {
        Some(loc) if u32_at(bytes, loc)? == SIG_EOCD64_LOCATOR => {
            let z64 = match layout {
                Layout::Whole => u64_at(bytes, loc + 8)? as usize,
                // 记录紧挨在定位器之前：12 字节头 + 扩展数据区（本写入器固定 44 字节，更长的按自述长度回退）
                Layout::Tail => zip64_record_in_tail(bytes, loc)?,
            };
            if z64.saturating_add(56) > eocd_pos || u32_at(bytes, z64)? != SIG_EOCD64 {
                return Err(err("invalid zip64 EOCD"));
            }
            entries = u64_at(bytes, z64 + 32)?;
            cd_size = u64_at(bytes, z64 + 40)?;
            cd_offset = u64_at(bytes, z64 + 48)?;
            if layout == Layout::Tail {
                base = u64_at(bytes, loc + 8)?
                    .checked_sub(z64 as u64)
                    .ok_or_else(|| err("invalid zip64 EOCD"))?;
            }
        }
        _ if has_marker => return Err(err("zip64 markers present but no zip64 EOCD locator")),
        _ => {
            if layout == Layout::Tail {
                base = cd_offset
                    .checked_add(cd_size)
                    .and_then(|end| end.checked_sub(eocd_pos as u64))
                    .ok_or_else(|| err("central directory exceeds EOCD position"))?;
            }
        }
    }
    if entries > (1 << 22) {
        return Err(err("entry count unreasonably large"));
    }

    // 4. 中央目录边界（换算成切片内的下标）
    let cd_end_abs = cd_offset
        .checked_add(cd_size)
        .ok_or_else(|| err("cd size overflow"))?;
    let cd_start = match layout {
        Layout::Whole => {
            if cd_end_abs > eocd_pos as u64 {
                return Err(err("central directory exceeds EOCD position"));
            }
            cd_offset as usize
        }
        Layout::Tail => {
            if cd_offset < base {
                return Err(err("central directory not in tail"));
            }
            if cd_end_abs - base > eocd_pos as u64 {
                return Err(err("central directory exceeds EOCD position"));
            }
            (cd_offset - base) as usize
        }
    };

    // 5. 逐条解析（条目数来自文件，不按它一次预留：损坏的文件可能报一个巨大的数）
    let mut pos = cd_start;
    let mut out = Vec::with_capacity(entries.min(4096) as usize);
    for _ in 0..entries {
        out.push(parse_central_entry(bytes, &mut pos, layout)?);
    }
    if pos != cd_start + (cd_size as usize) {
        return Err(err("central directory length mismatch"));
    }
    Ok(out)
}

/// 尾部切片里 ZIP64 EOCD 记录的位置：它紧挨在定位器（`loc`）之前。
fn zip64_record_in_tail(bytes: &[u8], loc: usize) -> Result<usize> {
    let probe = loc
        .checked_sub(56)
        .ok_or_else(|| err("central directory not in tail"))?;
    if u32_at(bytes, probe)? != SIG_EOCD64 {
        return Err(err("invalid zip64 EOCD"));
    }
    // 记录 = 12 字节头 + 扩展数据区（u64，紧随签名）
    let ext = u64_at(bytes, probe + 4)?;
    if ext == 44 {
        return Ok(probe);
    }
    let start = ext
        .checked_add(12)
        .and_then(|n| loc.checked_sub(n as usize))
        .ok_or_else(|| err("invalid zip64 EOCD"))?;
    if u32_at(bytes, start)? != SIG_EOCD64 {
        return Err(err("invalid zip64 EOCD"));
    }
    Ok(start)
}

fn find_eocd(bytes: &[u8]) -> Option<usize> {
    if bytes.len() < 22 {
        return None;
    }
    let scan_start = bytes.len().saturating_sub(65_557);
    let mut i = bytes.len() - 22;
    loop {
        if u32_at(bytes, i).ok() == Some(SIG_EOCD) {
            return Some(i);
        }
        if i <= scan_start {
            return None;
        }
        i -= 1;
    }
}

fn parse_central_entry(bytes: &[u8], pos: &mut usize, layout: Layout) -> Result<BundleEntry> {
    let mut r = Reader::new(&bytes[*pos..]);
    if r.u32()? != SIG_CENTRAL {
        return Err(FormatError::InvalidMagic);
    }
    r.u16()?; // version made by
    r.u16()?; // version needed
    r.u16()?; // flags
    let method = r.u16()?;
    if method != 0 {
        return Err(err("bundle entries must use store (no compression)"));
    }
    r.u16()?; // time
    r.u16()?; // date
    let crc = r.u32()?;
    let comp_field = r.u32()?;
    let uncomp_field = r.u32()?;
    let name_len = r.u16()? as usize;
    let extra_len = r.u16()? as usize;
    let comment_len = r.u16()? as usize;
    r.u16()?; // disk start
    r.u16()?; // internal attrs
    r.u32()?; // external attrs
    let offset_field = r.u32()?;
    let name_bytes = r.bytes(name_len)?;
    let name = String::from_utf8(name_bytes.to_vec())
        .map_err(|_| err("bundle entry name is not utf-8"))?;
    let extra = r.bytes(extra_len)?.to_vec();
    r.bytes(comment_len)?;

    let (size, local_header_offset) =
        resolve_zip64(&extra, uncomp_field, comp_field, offset_field)?;
    let data_offset = match layout {
        Layout::Whole => resolve_data_offset(bytes, local_header_offset, name_len)?,
        // 本地文件头不在尾部切片里：按本写入器的约定算（30 字节头 + 名字，大条目另有 20 字节 ZIP64 长度字段）
        Layout::Tail => local_header_offset
            .checked_add(30 + name_len as u64 + if size >= U32_MAX as u64 { 20 } else { 0 })
            .ok_or_else(|| err("entry data offset overflow"))?,
    };
    *pos += r.position();
    Ok(BundleEntry {
        name,
        crc32: crc,
        size,
        local_header_offset,
        data_offset,
    })
}

/// 按 APPNOTE：只有中央目录字段为标记值时，对应 8 字节字段才出现在 ZIP64 extra 中。
fn resolve_zip64(extra: &[u8], uncomp: u32, comp: u32, offset: u32) -> Result<(u64, u64)> {
    let uncomp_m = uncomp == U32_MAX;
    let comp_m = comp == U32_MAX;
    let offset_m = offset == U32_MAX;
    if !(uncomp_m || comp_m || offset_m) {
        return Ok((uncomp as u64, offset as u64));
    }
    let mut p = 0usize;
    while p + 4 <= extra.len() {
        let id = u16_at(extra, p)?;
        let sz = u16_at(extra, p + 2)? as usize;
        let data_start = p + 4;
        if data_start + sz > extra.len() {
            return Err(err("malformed extra field"));
        }
        if id == ZIP64_EXTRA_ID {
            let mut q = data_start;
            let mut size = uncomp as u64;
            let mut off = offset as u64;
            if uncomp_m {
                size = read_u64_stream(extra, &mut q)?;
            }
            if comp_m {
                let _ = read_u64_stream(extra, &mut q)?;
            }
            if offset_m {
                off = read_u64_stream(extra, &mut q)?;
            }
            return Ok((size, off));
        }
        p = data_start + sz;
    }
    Err(err("zip64 markers present but no zip64 extra field"))
}

/// 读取本地文件头以确定条目数据起始偏移（并校验签名/方法/名长一致性）。
fn resolve_data_offset(bytes: &[u8], local_offset: u64, expected_name_len: usize) -> Result<u64> {
    let lo = local_offset as usize;
    if lo.saturating_add(30) > bytes.len() {
        return Err(FormatError::UnexpectedEof);
    }
    if u32_at(bytes, lo)? != SIG_LOCAL {
        return Err(FormatError::InvalidMagic);
    }
    if u16_at(bytes, lo + 8)? != 0 {
        return Err(err("bundle local header must use store (no compression)"));
    }
    let name_len = u16_at(bytes, lo + 26)? as usize;
    let extra_len = u16_at(bytes, lo + 28)? as usize;
    if name_len != expected_name_len {
        return Err(err("central/local entry name length mismatch"));
    }
    Ok((lo + 30 + name_len + extra_len) as u64)
}

// ---------------------------------------------------------------- 寻址适配

/// Bundle 外壳的 PackResolver：包路径（index.file_paths）-> zip 条目 -> 偏移切片。
pub struct BundleResolver<'a> {
    reader: BundleReader<'a>,
    file_paths: Vec<String>,
}

impl<'a> BundleResolver<'a> {
    pub fn new(reader: BundleReader<'a>, index: &PackageIndex) -> Self {
        Self {
            reader,
            file_paths: index.file_paths.clone(),
        }
    }
}

impl PackResolver for BundleResolver<'_> {
    fn read_at(&mut self, file_path_id: u64, offset: u64, len: u64) -> Result<Vec<u8>> {
        let path = self
            .file_paths
            .get(file_path_id as usize)
            .ok_or_else(|| err(format!("file_path_id {file_path_id} out of range")))?;
        Ok(self.reader.read_range(path, offset, len)?.to_vec())
    }

    fn describe(&self) -> String {
        format!(
            "bundle resolver ({} entries, {} file paths)",
            self.reader.entries().len(),
            self.file_paths.len()
        )
    }
}

// ---------------------------------------------------------------- sidecar（随包文件）

/// 随包 sidecar 的约定名字。目录包里放在包目录下；单文件包里是 bundle 根上的同名条目
///（条目名与目录包路径一一对应）。
pub const SIDECARS: [&str; 3] = ["annotations.json", "layout.json", "robot.urdf"];

/// 读文件末尾时的窗口上限（与 Web 端远程打开一致）。
const MAX_TAIL_WINDOW: u64 = 8 * 1024 * 1024;
/// sidecar 按整个读出来的上限。
const MAX_SIDECAR_BYTES: u64 = 64 * 1024 * 1024;

fn io(e: std::io::Error) -> FormatError {
    FormatError::Io(e)
}

/// 读 bundle 文件末尾的中央目录。窗口从 64KiB 起（与远程打开的口径一致），目录没完整落进去就放大。
pub fn read_file_entries(file: &mut std::fs::File) -> Result<Vec<BundleEntry>> {
    use std::io::{Read, Seek, SeekFrom};
    let len = file.metadata().map_err(io)?.len();
    let mut window = 65_536u64;
    loop {
        let start = len.saturating_sub(window);
        let mut tail = vec![0u8; (len - start) as usize];
        file.seek(SeekFrom::Start(start)).map_err(io)?;
        file.read_exact(&mut tail).map_err(io)?;
        match parse_central_dir_tail(&tail) {
            Ok(entries) => return Ok(entries),
            Err(FormatError::InconsistentIndex(m))
                if m.contains("not in tail") && window < MAX_TAIL_WINDOW =>
            {
                window *= 4
            }
            Err(e) => return Err(e),
        }
    }
}

/// 读出文件里的一个条目并核对 CRC。sidecar 都很小，按整个读（上限 64MiB）。
pub fn read_file_entry(file: &mut std::fs::File, entry: &BundleEntry) -> Result<Vec<u8>> {
    use std::io::{Read, Seek, SeekFrom};
    if entry.size > MAX_SIDECAR_BYTES {
        return Err(err(format!(
            "bundle entry {:?} is too large to read as a whole",
            entry.name
        )));
    }
    let mut buf = vec![0u8; entry.size as usize];
    file.seek(SeekFrom::Start(entry.data_offset)).map_err(io)?;
    file.read_exact(&mut buf).map_err(io)?;
    let found = crc32(&buf);
    if found != entry.crc32 {
        return Err(FormatError::PayloadCrcMismatch {
            expected: entry.crc32,
            found,
        });
    }
    Ok(buf)
}

/// 改 sidecar 的结果。
#[derive(Debug)]
pub struct PatchReport {
    /// 上次写入被中断：这次先把文件截回了改动前的长度（那次改动没有生效，需要的话重新做）
    pub rolled_back: bool,
    pub entries_before: usize,
    pub entries_after: usize,
}

/// 写入记号：与 bundle 同目录，内容是改动前的文件长度。
fn journal_path(bundle: &Path) -> PathBuf {
    let mut name = bundle.file_name().unwrap_or_default().to_os_string();
    name.push(".journal");
    bundle.with_file_name(name)
}

/// 改单文件包里的 sidecar：`add` 的条目接在文件末尾（同名的旧条目被替换），`remove` 的从目录里去掉。
///
/// 只写文件尾部：新的本地条目 + 一份新的中央目录 + EOCD——多大的包都只写几 KB。旧的中央目录与
/// 被替换下来的旧版本留在文件里成为死数据（读者只认最后一份目录）。新结构接在旧 EOCD 之后、
/// 新 EOCD 最后才落盘：写到一半被打断，文件仍是改动前的内容；随包留一个记号文件
///（`<包>.journal`，内容 = 改动前的文件长度），下次再改时先把文件截回去。
pub fn patch_bundle_file(
    path: &Path,
    add: &[(&str, &[u8])],
    remove: &[&str],
) -> Result<PatchReport> {
    use std::io::{Seek, SeekFrom, Write};
    let journal = journal_path(path);
    let mut file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .map_err(io)?;
    let mut rolled_back = false;
    if let Ok(text) = std::fs::read_to_string(&journal) {
        if let Ok(old_len) = text.trim().parse::<u64>() {
            let len = file.metadata().map_err(io)?.len();
            if len >= old_len {
                file.set_len(old_len).map_err(io)?;
                file.sync_all().map_err(io)?;
                rolled_back = true;
            }
        }
        let _ = std::fs::remove_file(&journal);
    }
    let old = read_file_entries(&mut file)?;
    for (name, _) in add {
        if add.iter().filter(|(n, _)| *n == *name).count() > 1 {
            return Err(err(format!("duplicate sidecar name {name:?}")));
        }
    }
    // 新目录 = 旧条目（去掉被移除 / 被替换的，顺序不变）+ 新条目
    let mut kept: Vec<WriterEntry> = old
        .iter()
        .filter(|e| !remove.contains(&e.name.as_str()) && !add.iter().any(|(n, _)| *n == e.name))
        .map(|e| WriterEntry {
            name: e.name.clone(),
            crc: e.crc32,
            size: e.size,
            local_header_offset: e.local_header_offset,
        })
        .collect();
    if add.is_empty() && kept.len() == old.len() {
        return Ok(PatchReport {
            rolled_back,
            entries_before: old.len(),
            entries_after: old.len(),
        });
    }
    let base = file.metadata().map_err(io)?.len();
    let mut tail = Vec::new();
    for (name, data) in add {
        let mut e = write_local_entry(&mut tail, name, data)?;
        e.local_header_offset += base; // 从「tail 里的起点」换成文件里的绝对偏移
        kept.push(e);
    }
    let cd_offset = base + tail.len() as u64;
    write_central_directory(&mut tail, &kept, cd_offset, false);

    // 记号先落盘：此后无论在哪一步中断，下次都能截回这里
    {
        let mut j = std::fs::File::create(&journal).map_err(io)?;
        j.write_all(base.to_string().as_bytes()).map_err(io)?;
        j.sync_all().map_err(io)?;
    }
    file.seek(SeekFrom::End(0)).map_err(io)?;
    file.write_all(&tail).map_err(io)?;
    file.sync_all().map_err(io)?;
    let _ = std::fs::remove_file(&journal);

    // 自检：按远程打开的口径再读一遍末尾
    let after = read_file_entries(&mut file)?;
    if after.len() != kept.len() {
        return Err(err("central directory mismatch after patch"));
    }
    Ok(PatchReport {
        rolled_back,
        entries_before: old.len(),
        entries_after: after.len(),
    })
}

pub const CRATE_VERSION: &str = env!("CARGO_PKG_VERSION");

#[cfg(test)]
mod stream_tests {
    use super::*;
    #[test]
    fn tail_uses_absolute_zip64_locator_and_large_local_extra() {
        let size = u32::MAX as u64;
        let name = "tracks/a";
        let mut header = Vec::new();
        write_local_header(&mut header, name, size, 123).unwrap();
        assert_eq!(header.len(), 30 + name.len() + 20);
        let cd_offset = header.len() as u64 + size;
        let mut tail = Vec::new();
        write_central_directory(
            &mut tail,
            &[WriterEntry {
                name: name.into(),
                size,
                crc: 123,
                local_header_offset: 0,
            }],
            cd_offset,
            false,
        );
        let entry = parse_central_dir_tail(&tail).unwrap().pop().unwrap();
        assert_eq!(entry.size, size);
        assert_eq!(entry.data_offset, header.len() as u64);
    }
    #[test]
    fn streaming_matches_memory_and_rejects_length_drift() {
        let data = vec![2; 512 * 1024 + 3];
        let name = "tracks/data.bin";
        let mut native = StreamWriter::new(std::io::Cursor::new(vec![]));
        native
            .add(name, data.as_slice(), data.len() as u64)
            .unwrap();
        assert!(native
            .add(name, data.as_slice(), data.len() as u64)
            .is_err());
        let mut memory = BundleWriter::new();
        memory.add(name, &data).unwrap();
        assert_eq!(
            native.finish().unwrap().into_inner(),
            memory.finish().unwrap()
        );
        for len in [1, 4] {
            let mut invalid = StreamWriter::new(std::io::Cursor::new(vec![]));
            assert!(invalid.add(name, &b"abc"[..], len).is_err());
        }
    }
}
