//! index.bin：主索引的编解码与查找（规范 §3）。
//!
//! 解码结果是**全绝对值**结构（pack_offset / start_time / pts 均已还原），
//! 增量编码只存在于字节流中，由 encode/decode 对称处理。

use crate::bytes::{put_str, put_u16, put_u32, put_u64, Reader};
use crate::error::{FormatError, Result};
use crate::types::*;
use crate::varint::{write_uvarint, zigzag_encode};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SchemaRecord {
    pub schema_id: u16,
    pub name: String,
    pub encoding: String,
    /// 原始 schema 数据（ros2msg 文本 / FileDescriptorSet 等），逐字节透传。
    pub data: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChannelRecord {
    pub channel_id: u16,
    pub topic: String,
    pub schema_id: u16,
    pub message_encoding: String,
    pub track_id: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrackRecord {
    pub track_id: u32,
    pub kind: TrackKind,
    pub channel_ids: Vec<u16>,
    pub block_first: u32,
    pub block_count: u32,
    pub gop_first: u32,
    pub gop_count: u32,
    pub frame_first: u64,
    pub frame_count: u64,
    pub block_target_ms: u32,
    pub declared_bitrate: u64,
    pub gop_ns: u64,
    pub codec: String,
    pub codec_config: String,
    /// avcC/hvcC 等解码器配置（视频轨）；空 = 无。
    pub extradata: Vec<u8>,
    pub dict_id: u32,
}

impl TrackRecord {
    pub fn new(track_id: u32, kind: TrackKind) -> Self {
        Self {
            track_id,
            kind,
            channel_ids: Vec::new(),
            block_first: 0,
            block_count: 0,
            gop_first: 0,
            gop_count: 0,
            frame_first: 0,
            frame_count: 0,
            block_target_ms: match kind {
                TrackKind::State => 2000,
                _ => 500,
            },
            declared_bitrate: 0,
            gop_ns: 0,
            codec: String::new(),
            codec_config: String::new(),
            extradata: Vec::new(),
            dict_id: 0,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BlockRecord {
    pub track_id: u32,
    pub pack_path_id: u64,
    /// pack 内绝对字节偏移。
    pub pack_offset: u64,
    /// 块总字节数（头 + cell 表 + 负载 + 二级索引）。
    pub block_length: u64,
    pub start_time_ns: u64,
    pub end_time_ns: u64,
    pub message_count: u64,
    pub uncompressed_size: u64,
    pub stored_size: u64,
    pub compression: Compression,
    pub flags: u64,
    pub crc32: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GopRecord {
    pub start_pts_ns: u64,
    pub frame_count: u64,
    pub pack_path_id: u64,
    /// pack 内绝对偏移（GOP 负载起点）。
    pub pack_offset: u64,
    pub byte_length: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FrameRecord {
    pub pts_ns: u64,
    pub dts_ns: u64,
    /// GOP 负载内偏移。
    pub byte_offset: u64,
    pub byte_length: u64,
    pub flags: u8,
}

impl FrameRecord {
    pub fn is_keyframe(&self) -> bool {
        self.flags & FRAME_FLAG_KEYFRAME != 0
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DictRecord {
    pub dict_id: u32,
    pub file_path_id: u64,
    pub length: u64,
}

/// 解码后的完整包索引（全绝对值）。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PackageIndex {
    pub source_file_size: u64,
    pub start_time_ns: u64,
    pub end_time_ns: u64,
    pub schemas: Vec<SchemaRecord>,
    pub channels: Vec<ChannelRecord>,
    pub tracks: Vec<TrackRecord>,
    pub blocks: Vec<BlockRecord>,
    pub gops: Vec<GopRecord>,
    pub frames: Vec<FrameRecord>,
    pub dicts: Vec<DictRecord>,
    pub file_paths: Vec<String>,
}

impl PackageIndex {
    pub fn encode(&self) -> Result<Vec<u8>> {
        let mut body = Vec::new();
        self.encode_body(&mut body)?;

        let mut out = Vec::with_capacity(INDEX_HEADER_LENGTH as usize + body.len());
        out.extend_from_slice(&INDEX_MAGIC);
        put_u16(&mut out, FORMAT_VERSION);
        put_u16(&mut out, INDEX_HEADER_LENGTH);
        put_u64(&mut out, self.source_file_size);
        put_u64(&mut out, self.start_time_ns);
        put_u64(&mut out, self.end_time_ns);
        put_u32(&mut out, self.tracks.len() as u32);
        put_u32(&mut out, self.blocks.len() as u32);
        put_u32(&mut out, self.channels.len() as u32);
        put_u32(&mut out, self.schemas.len() as u32);
        put_u64(&mut out, self.gops.len() as u64);
        put_u64(&mut out, self.frames.len() as u64);
        put_u32(&mut out, self.dicts.len() as u32);
        put_u64(&mut out, INDEX_HEADER_LENGTH as u64 + body.len() as u64);
        debug_assert_eq!(out.len(), INDEX_HEADER_LENGTH as usize);
        out.extend_from_slice(&body);
        Ok(out)
    }

    pub fn decode(bytes: &[u8]) -> Result<Self> {
        let mut r = Reader::new(bytes);
        if r.bytes(8)? != INDEX_MAGIC {
            return Err(FormatError::InvalidMagic);
        }
        let version = r.u16()?;
        if version != FORMAT_VERSION {
            return Err(FormatError::UnsupportedVersion(version));
        }
        let header_length = r.u16()?;
        if header_length != INDEX_HEADER_LENGTH {
            return Err(FormatError::BadHeaderLength {
                expected: INDEX_HEADER_LENGTH,
                found: header_length,
            });
        }
        let source_file_size = r.u64()?;
        let start_time_ns = r.u64()?;
        let end_time_ns = r.u64()?;
        let track_count = r.u32()?;
        let block_count = r.u32()?;
        let channel_count = r.u32()?;
        let schema_count = r.u32()?;
        let gop_count = r.u64()?;
        let frame_count = r.u64()?;
        let dict_count = r.u32()?;
        let index_length = r.u64()?;
        if index_length != bytes.len() as u64 {
            return Err(FormatError::LengthMismatch {
                expected: index_length,
                found: bytes.len() as u64,
            });
        }

        let mut idx = Self {
            source_file_size,
            start_time_ns,
            end_time_ns,
            // 容量上限防御：损坏的计数字段不允许触发巨量分配，实际数量以解析为准
            schemas: Vec::with_capacity(schema_count.min(4096) as usize),
            channels: Vec::with_capacity(channel_count.min(4096) as usize),
            tracks: Vec::with_capacity(track_count.min(4096) as usize),
            blocks: Vec::with_capacity(block_count.min(4096) as usize),
            gops: Vec::with_capacity(gop_count.min(4096) as usize),
            frames: Vec::with_capacity(frame_count.min(4096) as usize),
            dicts: Vec::with_capacity(dict_count.min(4096) as usize),
            file_paths: Vec::new(),
        };
        idx.decode_body(&mut r)?;
        idx.validate()?;
        Ok(idx)
    }

    // ---------------------------------------------------------------- encode

    fn encode_body(&self, out: &mut Vec<u8>) -> Result<()> {
        // ---- schema 表 ----
        put_u32(out, self.schemas.len() as u32);
        for s in &self.schemas {
            put_u16(out, s.schema_id);
            put_str(out, &s.name);
            put_str(out, &s.encoding);
            put_u32(out, s.data.len() as u32);
            out.extend_from_slice(&s.data);
        }
        // ---- channel 表 ----
        put_u32(out, self.channels.len() as u32);
        for c in &self.channels {
            put_u16(out, c.channel_id);
            put_str(out, &c.topic);
            put_u16(out, c.schema_id);
            put_str(out, &c.message_encoding);
            put_u32(out, c.track_id);
        }
        // ---- track 表 ----
        put_u32(out, self.tracks.len() as u32);
        for t in &self.tracks {
            put_u32(out, t.track_id);
            out.push(t.kind.code());
            write_uvarint(out, t.channel_ids.len() as u64);
            for &cid in &t.channel_ids {
                put_u16(out, cid);
            }
            put_u32(out, t.block_first);
            put_u32(out, t.block_count);
            put_u32(out, t.gop_first);
            put_u32(out, t.gop_count);
            put_u64(out, t.frame_first);
            put_u64(out, t.frame_count);
            put_u32(out, t.block_target_ms);
            write_uvarint(out, t.declared_bitrate);
            put_u64(out, t.gop_ns);
            put_str(out, &t.codec);
            put_str(out, &t.codec_config);
            put_u32(out, t.extradata.len() as u32);
            out.extend_from_slice(&t.extradata);
            put_u32(out, t.dict_id);
        }
        // ---- block 表（轨内增量）----
        put_u32(out, self.blocks.len() as u32);
        let mut prev: Option<&BlockRecord> = None;
        for b in &self.blocks {
            put_u32(out, b.track_id);
            write_uvarint(out, b.pack_path_id);
            let same_track = prev.is_some_and(|p| p.track_id == b.track_id);
            let same_pack = prev.is_some_and(|p| p.pack_path_id == b.pack_path_id);
            let offset = if same_track && same_pack {
                b.pack_offset
                    .checked_sub(prev.unwrap().pack_offset)
                    .ok_or_else(|| inconsistent("block pack_offset out of order"))?
            } else {
                b.pack_offset
            };
            write_uvarint(out, offset);
            write_uvarint(out, b.block_length);
            let start = if same_track {
                b.start_time_ns
                    .checked_sub(prev.unwrap().end_time_ns)
                    .ok_or_else(|| inconsistent("block start_time out of order"))?
            } else {
                b.start_time_ns
            };
            write_uvarint(out, start);
            write_uvarint(
                out,
                b.end_time_ns
                    .checked_sub(b.start_time_ns)
                    .ok_or_else(|| inconsistent("block end before start"))?,
            );
            write_uvarint(out, b.message_count);
            write_uvarint(out, b.uncompressed_size);
            write_uvarint(out, b.stored_size);
            out.push(b.compression.code());
            write_uvarint(out, b.flags);
            put_u32(out, b.crc32);
            prev = Some(b);
        }
        // ---- GOP 表（按轨分组连续；轨内 start_pts 增量）----
        put_u32(out, self.gops.len() as u32);
        let mut gop_pos = 0usize;
        for t in &self.tracks {
            let mut prev_start: Option<u64> = None;
            for _ in 0..t.gop_count {
                let g = self
                    .gops
                    .get(gop_pos)
                    .ok_or_else(|| inconsistent("track gop_count exceeds gop entries"))?;
                let start = match prev_start {
                    Some(p) => g
                        .start_pts_ns
                        .checked_sub(p)
                        .ok_or_else(|| inconsistent("gop start_pts out of order"))?,
                    None => g.start_pts_ns,
                };
                write_uvarint(out, start);
                write_uvarint(out, g.frame_count);
                write_uvarint(out, g.pack_path_id);
                write_uvarint(out, g.pack_offset);
                write_uvarint(out, g.byte_length);
                prev_start = Some(g.start_pts_ns);
                gop_pos += 1;
            }
        }
        if gop_pos != self.gops.len() {
            return Err(inconsistent("gop entries not covered by track gop_counts"));
        }
        // ---- 帧条目区（轨道 -> GOP -> 帧顺序消费）----
        let mut frame_pos = 0usize;
        for t in &self.tracks {
            for gi in 0..t.gop_count as usize {
                let g = &self.gops[t.gop_first as usize + gi];
                let mut prev_pts: Option<u64> = None;
                let mut prev_offset: u64 = 0;
                for _ in 0..g.frame_count {
                    let f = self
                        .frames
                        .get(frame_pos)
                        .ok_or_else(|| inconsistent("gop frame_count exceeds frame entries"))?;
                    match prev_pts {
                        None => write_uvarint(
                            out,
                            f.pts_ns
                                .checked_sub(g.start_pts_ns)
                                .ok_or_else(|| inconsistent("first frame pts before gop start"))?,
                        ),
                        Some(p) => write_uvarint(
                            out,
                            f.pts_ns
                                .checked_sub(p)
                                .ok_or_else(|| inconsistent("frame pts out of order"))?,
                        ),
                    }
                    write_uvarint(out, zigzag_encode(f.dts_ns as i64 - f.pts_ns as i64));
                    if prev_pts.is_some() {
                        write_uvarint(
                            out,
                            f.byte_offset
                                .checked_sub(prev_offset)
                                .ok_or_else(|| inconsistent("frame byte_offset out of order"))?,
                        );
                    }
                    write_uvarint(out, f.byte_length);
                    out.push(f.flags);
                    prev_pts = Some(f.pts_ns);
                    prev_offset = f.byte_offset;
                    frame_pos += 1;
                }
            }
        }
        if frame_pos != self.frames.len() {
            return Err(inconsistent(
                "frame entries not covered by gop frame_counts",
            ));
        }
        // ---- dict 表 ----
        put_u32(out, self.dicts.len() as u32);
        for d in &self.dicts {
            put_u32(out, d.dict_id);
            write_uvarint(out, d.file_path_id);
            write_uvarint(out, d.length);
        }
        // ---- 文件路径表 ----
        write_uvarint(out, self.file_paths.len() as u64);
        for p in &self.file_paths {
            put_str(out, p);
        }
        Ok(())
    }

    // ---------------------------------------------------------------- decode

    fn decode_body(&mut self, r: &mut Reader<'_>) -> Result<()> {
        // ---- schema 表 ----
        let n = r.u32()? as usize;
        for _ in 0..n {
            self.schemas.push(SchemaRecord {
                schema_id: r.u16()?,
                name: r.str()?,
                encoding: r.str()?,
                data: r.len_prefixed_bytes()?.to_vec(),
            });
        }
        // ---- channel 表 ----
        let n = r.u32()? as usize;
        for _ in 0..n {
            self.channels.push(ChannelRecord {
                channel_id: r.u16()?,
                topic: r.str()?,
                schema_id: r.u16()?,
                message_encoding: r.str()?,
                track_id: r.u32()?,
            });
        }
        // ---- track 表 ----
        let n = r.u32()? as usize;
        for _ in 0..n {
            let track_id = r.u32()?;
            let kind = TrackKind::from_code(r.u8()?)?;
            let channel_n = r.uvarint()? as usize;
            if channel_n > (1 << 20) {
                return Err(inconsistent("channel_ids count unreasonably large"));
            }
            let mut channel_ids = Vec::with_capacity(channel_n.min(4096));
            for _ in 0..channel_n {
                channel_ids.push(r.u16()?);
            }
            self.tracks.push(TrackRecord {
                track_id,
                kind,
                channel_ids,
                block_first: r.u32()?,
                block_count: r.u32()?,
                gop_first: r.u32()?,
                gop_count: r.u32()?,
                frame_first: r.u64()?,
                frame_count: r.u64()?,
                block_target_ms: r.u32()?,
                declared_bitrate: r.uvarint()?,
                gop_ns: r.u64()?,
                codec: r.str()?,
                codec_config: r.str()?,
                extradata: r.len_prefixed_bytes()?.to_vec(),
                dict_id: r.u32()?,
            });
        }
        // ---- block 表（轨内增量还原）----
        let n = r.u32()? as usize;
        let mut prev: Option<BlockRecord> = None;
        for _ in 0..n {
            let track_id = r.u32()?;
            let pack_path_id = r.uvarint()?;
            let offset_field = r.uvarint()?;
            let block_length = r.uvarint()?;
            let start_field = r.uvarint()?;
            let duration = r.uvarint()?;

            let (pack_offset, prev_end) = match &prev {
                Some(p) if p.track_id == track_id => {
                    let pack_offset = if p.pack_path_id == pack_path_id {
                        p.pack_offset
                            .checked_add(offset_field)
                            .ok_or_else(|| inconsistent("pack_offset overflow"))?
                    } else {
                        offset_field // pack 滚动：绝对偏移
                    };
                    (pack_offset, p.end_time_ns)
                }
                _ => (offset_field, 0), // 轨内首条：offset 与 start 均为绝对值
            };
            let start_time_ns = prev_end
                .checked_add(start_field)
                .ok_or_else(|| inconsistent("start_time overflow"))?;
            let end_time_ns = start_time_ns
                .checked_add(duration)
                .ok_or_else(|| inconsistent("end_time overflow"))?;

            let block = BlockRecord {
                track_id,
                pack_path_id,
                pack_offset,
                block_length,
                start_time_ns,
                end_time_ns,
                message_count: r.uvarint()?,
                uncompressed_size: r.uvarint()?,
                stored_size: r.uvarint()?,
                compression: Compression::from_code(r.u8()?)?,
                flags: r.uvarint()?,
                crc32: r.u32()?,
            };
            prev = Some(block.clone());
            self.blocks.push(block);
        }
        // ---- GOP 表（按轨分组消费：轨内 start_pts 增量，轨内首条绝对）----
        let n = r.u32()? as usize;
        let mut gop_read = 0usize;
        for t in &self.tracks {
            let mut prev_start: Option<u64> = None;
            for _ in 0..t.gop_count {
                if gop_read >= n {
                    return Err(inconsistent("track gop_counts exceed gop table entries"));
                }
                let start_field = r.uvarint()?;
                let frame_count = r.uvarint()?;
                let pack_path_id = r.uvarint()?;
                let pack_offset = r.uvarint()?;
                let byte_length = r.uvarint()?;
                let start_pts_ns = match prev_start {
                    Some(p) => p
                        .checked_add(start_field)
                        .ok_or_else(|| inconsistent("gop start_pts overflow"))?,
                    None => start_field,
                };
                self.gops.push(GopRecord {
                    start_pts_ns,
                    frame_count,
                    pack_path_id,
                    pack_offset,
                    byte_length,
                });
                prev_start = Some(start_pts_ns);
                gop_read += 1;
            }
        }
        if gop_read != n {
            return Err(inconsistent(
                "gop table entries not covered by track gop_counts",
            ));
        }
        // ---- 帧条目区（轨道 -> GOP -> 帧）----
        let mut frame_pos: u64 = 0;
        for t in &self.tracks {
            for gi in 0..t.gop_count as usize {
                let gop_idx = t.gop_first as usize + gi;
                let (gop_start, frame_count) = match self.gops.get(gop_idx) {
                    Some(g) => (g.start_pts_ns, g.frame_count),
                    None => return Err(inconsistent("track gop range out of bounds")),
                };
                let mut prev_pts: Option<u64> = None;
                let mut prev_offset: u64 = 0;
                for _ in 0..frame_count {
                    let pts_field = r.uvarint()?;
                    let dts_delta = r.zigzag()?;
                    let offset_field = match prev_pts {
                        None => 0, // GOP 首帧 byte_offset 隐含为 0
                        Some(_) => r.uvarint()?,
                    };
                    let byte_length = r.uvarint()?;
                    let flags = r.u8()?;
                    let pts_ns = match prev_pts {
                        None => gop_start
                            .checked_add(pts_field)
                            .ok_or_else(|| inconsistent("frame pts overflow"))?,
                        Some(p) => p
                            .checked_add(pts_field)
                            .ok_or_else(|| inconsistent("frame pts overflow"))?,
                    };
                    let byte_offset = prev_offset
                        .checked_add(offset_field)
                        .ok_or_else(|| inconsistent("frame byte_offset overflow"))?;
                    self.frames.push(FrameRecord {
                        pts_ns,
                        dts_ns: (dts_delta.wrapping_add(pts_ns as i64)) as u64,
                        byte_offset,
                        byte_length,
                        flags,
                    });
                    prev_pts = Some(pts_ns);
                    prev_offset = byte_offset;
                    frame_pos += 1;
                }
            }
        }
        if frame_pos != self.frames.len() as u64 {
            return Err(inconsistent(
                "frame entries not covered by gop frame_counts",
            ));
        }
        // ---- dict 表 ----
        let n = r.u32()? as usize;
        for _ in 0..n {
            self.dicts.push(DictRecord {
                dict_id: r.u32()?,
                file_path_id: r.uvarint()?,
                length: r.uvarint()?,
            });
        }
        // ---- 文件路径表 ----
        let n = r.uvarint()? as usize;
        if n > (1 << 20) {
            return Err(inconsistent("file path count unreasonably large"));
        }
        for _ in 0..n {
            self.file_paths.push(r.str()?);
        }
        Ok(())
    }

    // ---------------------------------------------------------------- 校验与查找

    /// 结构一致性校验（解码后与外部构造后都必须通过）。
    pub fn validate(&self) -> Result<()> {
        let sum_gops: u64 = self.tracks.iter().map(|t| t.gop_count as u64).sum();
        if sum_gops != self.gops.len() as u64 {
            return Err(inconsistent("sum(track.gop_count) != gop entries"));
        }
        let sum_track_frames: u64 = self.tracks.iter().map(|t| t.frame_count).sum();
        if sum_track_frames != self.frames.len() as u64 {
            return Err(inconsistent("sum(track.frame_count) != frame entries"));
        }
        let gop_frame_total: u64 = self.gops.iter().map(|g| g.frame_count).sum();
        if gop_frame_total != self.frames.len() as u64 {
            return Err(inconsistent("sum(gop.frame_count) != frame entries"));
        }
        // 每轨的块/GOP 区间必须落在数组内且 track_id 匹配
        for t in &self.tracks {
            let block_end = t.block_first as u64 + t.block_count as u64;
            if block_end > self.blocks.len() as u64 {
                return Err(inconsistent("track block range out of bounds"));
            }
            for b in &self.blocks[t.block_first as usize..block_end as usize] {
                if b.track_id != t.track_id {
                    return Err(inconsistent("block in track range has foreign track_id"));
                }
            }
            let gop_end = t.gop_first as u64 + t.gop_count as u64;
            if gop_end > self.gops.len() as u64 {
                return Err(inconsistent("track gop range out of bounds"));
            }
        }
        // 通道引用的轨道存在（或为未入轨哨兵）
        for c in &self.channels {
            if c.track_id != UNASSIGNED_TRACK
                && !self.tracks.iter().any(|t| t.track_id == c.track_id)
            {
                return Err(inconsistent("channel references unknown track"));
            }
        }
        Ok(())
    }

    /// 轨道的块切片（时间有序）。
    pub fn track_blocks(&self, track: &TrackRecord) -> &[BlockRecord] {
        let s = track.block_first as usize;
        let e = s + track.block_count as usize;
        &self.blocks[s..e]
    }

    /// 二分查找：轨道内时间 t 所在（或下一个）块的数组下标。
    /// 返回 Err 仅当轨道无块。
    pub fn find_block_index(&self, track: &TrackRecord, t: u64) -> Result<usize> {
        let blocks = self.track_blocks(track);
        if blocks.is_empty() {
            return Err(FormatError::InconsistentIndex("track has no blocks".into()));
        }
        let mut lo = 0usize;
        let mut hi = blocks.len();
        while lo < hi {
            let mid = (lo + hi) / 2;
            if blocks[mid].start_time_ns <= t {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        // lo = 第一个 start > t 的块；目标块是 lo-1
        Ok(lo.saturating_sub(1))
    }

    /// 二分查找：轨道内 pts 所在（或下一个）GOP 的数组下标。
    pub fn find_gop_index(&self, track: &TrackRecord, pts: u64) -> Result<usize> {
        let s = track.gop_first as usize;
        let e = s + track.gop_count as usize;
        if s >= e {
            return Err(FormatError::InconsistentIndex("track has no gops".into()));
        }
        let gops = &self.gops[s..e];
        let mut lo = 0usize;
        let mut hi = gops.len();
        while lo < hi {
            let mid = (lo + hi) / 2;
            if gops[mid].start_pts_ns <= pts {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        Ok(lo.saturating_sub(1))
    }

    /// GOP 首帧在帧条目区的绝对下标（按需从 track.frame_first + 前序 GOP 帧数推导）。
    /// GOP 下标为全局下标（gops 数组下标）。
    pub fn gop_frame_first(&self, gop_global_index: usize) -> u64 {
        for t in &self.tracks {
            let start = t.gop_first as usize;
            let end = start + t.gop_count as usize;
            if gop_global_index < start {
                break; // GOP 按轨分组有序，越界即不存在
            }
            if gop_global_index < end {
                let mut acc = t.frame_first;
                for g in &self.gops[start..gop_global_index] {
                    acc += g.frame_count;
                }
                return acc;
            }
        }
        self.frames.len() as u64
    }

    /// GOP 的帧条目切片范围（全局下标）。
    pub fn gop_frame_range(&self, gop_global_index: usize) -> std::ops::Range<usize> {
        let start = self.gop_frame_first(gop_global_index) as usize;
        let count = self
            .gops
            .get(gop_global_index)
            .map(|g| g.frame_count as usize)
            .unwrap_or(0);
        start..start + count
    }
}

fn inconsistent(msg: &str) -> FormatError {
    FormatError::InconsistentIndex(msg.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_index() -> PackageIndex {
        let mut idx = PackageIndex {
            source_file_size: 699_205_295,
            start_time_ns: 1_000_000_000_000,
            end_time_ns: 1_060_000_000_000,
            ..Default::default()
        };
        idx.schemas.push(SchemaRecord {
            schema_id: 1,
            name: "sensor_msgs/msg/Image".into(),
            encoding: "ros2msg".into(),
            data: b"uint32 height\n".to_vec(),
        });
        idx.channels.push(ChannelRecord {
            channel_id: 7,
            topic: "/camera/front".into(),
            schema_id: 1,
            message_encoding: "cdr".into(),
            track_id: 0,
        });
        idx.channels.push(ChannelRecord {
            channel_id: 8,
            topic: "/diagnostics".into(),
            schema_id: 1,
            message_encoding: "cdr".into(),
            track_id: 1,
        });

        let mut video = TrackRecord::new(0, TrackKind::Video);
        video.channel_ids = vec![7];
        video.codec = "hevc".into();
        video.codec_config = r#"{"crf":24}"#.into();
        video.extradata = vec![0x01, 0x02, 0x03, 0x04];
        video.block_first = 0;
        video.block_count = 2;
        video.gop_first = 0;
        video.gop_count = 2;
        video.frame_first = 0;
        video.frame_count = 4;
        video.gop_ns = 1_000_000_000;
        video.declared_bitrate = 4_000_000;

        let mut state = TrackRecord::new(1, TrackKind::State);
        state.channel_ids = vec![8];
        state.block_first = 2;
        state.block_count = 1;
        state.dict_id = 5;
        state.codec = "zstd-dict".into();

        idx.tracks = vec![video, state];

        // 块表：轨 0 两个块（同 pack，偏移/时间增量），轨 1 一个块（异 pack，绝对偏移）
        idx.blocks.push(BlockRecord {
            track_id: 0,
            pack_path_id: 0,
            pack_offset: 8,
            block_length: 1000,
            start_time_ns: 1_000_000_000_000,
            end_time_ns: 1_005_000_000_000,
            message_count: 50,
            uncompressed_size: 800,
            stored_size: 500,
            compression: Compression::None,
            flags: FLAG_KEYFRAME_START,
            crc32: 0xdeadbeef,
        });
        idx.blocks.push(BlockRecord {
            track_id: 0,
            pack_path_id: 0,
            pack_offset: 1008,
            block_length: 900,
            start_time_ns: 1_005_000_000_000,
            end_time_ns: 1_010_000_000_000,
            message_count: 45,
            uncompressed_size: 700,
            stored_size: 400,
            compression: Compression::None,
            flags: 0,
            crc32: 0x1,
        });
        idx.blocks.push(BlockRecord {
            track_id: 1,
            pack_path_id: 1,
            pack_offset: 8, // 新 pack：绝对
            block_length: 64,
            start_time_ns: 1_000_000_000_000, // 新轨：绝对
            end_time_ns: 1_002_000_000_000,
            message_count: 20,
            uncompressed_size: 32,
            stored_size: 16,
            compression: Compression::ZstdDict,
            flags: FLAG_HAS_CELL_TABLE,
            crc32: 0x2,
        });

        // GOP 表：轨 0 两个 GOP（增量），轨 1 无 GOP
        idx.gops.push(GopRecord {
            start_pts_ns: 1_000_000_000_000,
            frame_count: 2,
            pack_path_id: 0,
            pack_offset: 8,
            byte_length: 600,
        });
        idx.gops.push(GopRecord {
            start_pts_ns: 1_005_000_000_000,
            frame_count: 2,
            pack_path_id: 0,
            pack_offset: 1008,
            byte_length: 500,
        });

        // 帧条目区：4 帧
        for (i, (pts, offset, len)) in [
            (1_000_000_000_000u64, 0u64, 300u64),
            (1_000_100_000_000, 300, 300),
            (1_005_000_000_000, 0, 250),
            (1_005_100_000_000, 250, 250),
        ]
        .into_iter()
        .enumerate()
        {
            idx.frames.push(FrameRecord {
                pts_ns: pts,
                dts_ns: pts, // dts == pts
                byte_offset: offset,
                byte_length: len,
                flags: if i % 2 == 0 { FRAME_FLAG_KEYFRAME } else { 0 },
            });
        }

        idx.dicts.push(DictRecord {
            dict_id: 5,
            file_path_id: 2,
            length: 1128,
        });
        idx.file_paths = vec![
            "tracks/track-000-pack-00000.bin".into(),
            "tracks/track-001-pack-00000.bin".into(),
            "dicts/dict-001.zdict".into(),
        ];
        idx
    }

    #[test]
    fn round_trip() {
        let idx = sample_index();
        let bytes = idx.encode().unwrap();
        let decoded = PackageIndex::decode(&bytes).unwrap();
        assert_eq!(decoded, idx);
    }

    #[test]
    fn determinism() {
        let idx = sample_index();
        assert_eq!(idx.encode().unwrap(), idx.encode().unwrap());
    }

    #[test]
    fn truncation_and_bad_magic() {
        let bytes = sample_index().encode().unwrap();
        for cut in 0..bytes.len() {
            assert!(
                PackageIndex::decode(&bytes[..cut]).is_err(),
                "cut at {cut} must fail"
            );
        }
        let mut bad = bytes.clone();
        bad[0] = b'Y';
        assert!(matches!(
            PackageIndex::decode(&bad),
            Err(FormatError::InvalidMagic)
        ));

        let mut bad_len = bytes.clone();
        let last = bad_len.len();
        bad_len.truncate(last - 1); // index_length 不匹配
        assert!(matches!(
            PackageIndex::decode(&bad_len),
            Err(FormatError::LengthMismatch { .. })
        ));
    }

    #[test]
    fn lookups() {
        let idx = sample_index();
        let t0 = &idx.tracks[0];
        assert_eq!(idx.find_block_index(t0, 1_000_000_000_000).unwrap(), 0);
        assert_eq!(idx.find_block_index(t0, 1_006_000_000_000).unwrap(), 1);
        assert_eq!(idx.find_gop_index(t0, 1_005_000_000_000).unwrap(), 1);
        assert_eq!(idx.gop_frame_first(0), 0);
        assert_eq!(idx.gop_frame_first(1), 2);
        let t1 = &idx.tracks[1];
        assert_eq!(idx.find_block_index(t1, 1_000_000_000_000).unwrap(), 0);
    }

    #[test]
    fn corrupt_index_length_rejected() {
        let mut bytes = sample_index().encode().unwrap();
        // 头部 72 处的 index_length 改成错误值
        let wrong = bytes.len() as u64 + 7;
        bytes[72..80].copy_from_slice(&wrong.to_le_bytes());
        assert!(PackageIndex::decode(&bytes).is_err());
    }
}
