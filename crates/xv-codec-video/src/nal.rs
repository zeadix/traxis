//! Annex-B 码流解析：NAL 扫描、访问单元（AU）组装、GOP 切分、长度前缀重打包。
//!
//! 约定（规范 §3.3 / §4.10 扩展）：
//! - **GOP 切分以码流实际 IDR 为准**（不信任编码器参数）：首个 AU 必须是关键帧，
//!   否则报错（防静默错切）；
//! - 参数集 NAL（HEVC VPS/SPS/PPS=32/33/34；H.264 SPS/PPS=7/8）与 AUD 从 AU 中
//!   **剥离**，首次出现收集进 extradata（长度前缀 NAL 流）--喂 WebCodecs 时由播放侧
//!   转 hvcC/avcC；
//! - 重打包格式：每个 NAL `u32 长度 + NAL 字节`（去掉起始码与零填充）；
//! - 帧表 byte_offset/byte_length 相对 **GOP 负载起点**（解码端按 GOP 消费）。

/// 码流标准（由调用方按 ffmpeg 输出格式传入）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Codec {
    Hevc,
    Avc,
}

impl Codec {
    /// ffmpeg 裸流 muxer 名。
    pub fn ffmpeg_format(self) -> &'static str {
        match self {
            Self::Hevc => "hevc",
            Self::Avc => "h264",
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Hevc => "hevc",
            Self::Avc => "avc",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VideoError {
    /// 尾部残留非零字节（码流损坏）。
    TrailingGarbage { len: usize },
    /// 首个 AU 不是关键帧（GOP 结构非法，宁可报错不可静默错切）。
    FirstAuNotKeyframe,
    /// GOP 内非首 AU 出现关键帧（GOP 边界判定与切分逻辑冲突）。
    UnexpectedKeyframe { au_index: usize },
    /// 码流中没有参数集。
    MissingParameterSets,
}

impl std::fmt::Display for VideoError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::TrailingGarbage { len } => write!(f, "码流尾部残留 {len} 字节非零数据"),
            Self::FirstAuNotKeyframe => write!(f, "首个访问单元不是关键帧"),
            Self::UnexpectedKeyframe { au_index } => {
                write!(f, "访问单元 {au_index} 出现预期外关键帧")
            }
            Self::MissingParameterSets => write!(f, "码流缺少参数集（VPS/SPS/PPS 或 SPS/PPS）"),
        }
    }
}

/// 解析后的访问单元：NAL 字节范围集合（相对输入码流，含 NAL 头，不含起始码）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AccessUnit {
    /// (start, end) 切片，已剥离参数集/AUD。
    pub nal_ranges: Vec<(usize, usize)>,
    pub keyframe: bool,
}

/// 解析后的 GOP：起始 AU 为关键帧的 AU 序列。
#[derive(Clone, Debug)]
pub struct Gop {
    pub aus: Vec<AccessUnit>,
}

impl Gop {
    pub fn frame_count(&self) -> usize {
        self.aus.len()
    }
}

/// 解析结果：GOP 列表 + extradata（参数集，长度前缀 NAL 流）。
pub struct ParsedStream {
    pub gops: Vec<Gop>,
    /// VPS/SPS/PPS（或 SPS/PPS）按首次出现顺序拼接，每个 NAL 带 u32 长度前缀。
    pub extradata: Vec<u8>,
    /// 各 GOP 的重打包负载（帧字节，长度前缀 NAL）。
    pub gop_payloads: Vec<Vec<u8>>,
    /// 每帧 (byte_offset, byte_length, keyframe)——相对各自 GOP 负载。
    pub frames: Vec<(u64, u64, bool)>,
    /// 每帧所属 GOP 下标（与 frames 平行）。
    pub frame_gop_index: Vec<usize>,
    /// 首个条带是 B 帧的访问单元个数。帧表按「第 i 个访问单元 == 第 i 帧」写 pts，只对没有 B 帧
    /// 的码流成立（AU 序 == 显示序）；不为 0 时调用方必须报错（见 `VideoEncoder::finish`）。
    pub b_frames: usize,
}

/// 解析 Annex-B 码流并切分 GOP。
pub fn parse_annexb(es: &[u8], codec: Codec) -> Result<ParsedStream, VideoError> {
    let nals = scan_annexb(es)?;

    // ---- NAL 分类 ----
    let is_param = |t: u8| match codec {
        Codec::Hevc => matches!(t, 32..=34), // VPS/SPS/PPS
        Codec::Avc => matches!(t, 7 | 8),    // SPS/PPS
    };
    let is_aud = |t: u8| match codec {
        Codec::Hevc => t == 35,
        Codec::Avc => t == 9,
    };
    let is_vcl = |t: u8| match codec {
        Codec::Hevc => t < 32,
        Codec::Avc => t <= 5,
    };
    let is_keyframe = |t: u8| match codec {
        Codec::Hevc => matches!(t, 19..=21), // IDR_W_RADL / IDR_N_LP / CRA
        Codec::Avc => t == 5,
    };
    let nal_type = |bytes: &[u8]| -> Option<u8> {
        match codec {
            // HEVC：2 字节头，type = (b0 >> 1) & 0x3F
            Codec::Hevc => bytes.first().map(|b| (b >> 1) & 0x3F),
            // H.264：1 字节头，type = b0 & 0x1F
            Codec::Avc => bytes.first().map(|b| b & 0x1F),
        }
    };
    // HEVC VCL NAL 首个 slice 段标志（payload 首字节最高位）
    let first_slice_flag = |bytes: &[u8]| -> bool {
        match codec {
            Codec::Hevc => bytes.get(2).map(|b| b & 0x80 != 0).unwrap_or(true),
            Codec::Avc => bytes.get(1).map(|b| b & 0x80 != 0).unwrap_or(true),
        }
    };

    // ---- extradata：参数集首次出现 ----
    let mut extradata: Vec<u8> = Vec::new();
    let mut seen_params: Vec<u8> = Vec::new();
    for (start, end) in &nals {
        let t = nal_type(&es[*start..*end]).unwrap_or(255);
        if is_param(t) && !seen_params.contains(&t) {
            seen_params.push(t);
            extradata.extend_from_slice(&((end - start) as u32).to_le_bytes());
            extradata.extend_from_slice(&es[*start..*end]);
        }
    }
    if seen_params.is_empty() {
        return Err(VideoError::MissingParameterSets);
    }

    // ---- AU 组装 ----
    // 规则：
    // a) VCL NAL 带 first_slice 标志且当前 AU 已含 VCL -> 开新 AU；
    // b) 参数集/AUD 且当前 AU 已含 VCL -> 归属下一个 AU；
    // c) 其余（SEI 等）留在当前 AU。
    let mut aus: Vec<AccessUnit> = Vec::new();
    let mut current_vcl = false;
    let mut current_keyframe = false;
    let mut current: Vec<(usize, usize)> = Vec::new();

    for (start, end) in nals {
        let t = nal_type(&es[start..end]).unwrap_or(255);
        let new_au = if is_param(t) || is_aud(t) {
            current_vcl // 参数集/AUD 前置到下一个 AU
        } else if is_vcl(t) {
            current_vcl && first_slice_flag(&es[start..end])
        } else {
            false // SEI 等附属 NAL
        };
        if new_au {
            if !current.is_empty() {
                aus.push(AccessUnit {
                    nal_ranges: std::mem::take(&mut current),
                    keyframe: current_keyframe,
                });
            }
            current_vcl = false;
            current_keyframe = false;
        }
        if is_param(t) || is_aud(t) {
            continue; // 剥离
        }
        if is_vcl(t) {
            current_vcl = true;
            if is_keyframe(t) {
                current_keyframe = true;
            }
        }
        current.push((start, end));
    }
    if !current.is_empty() {
        aus.push(AccessUnit {
            nal_ranges: current,
            keyframe: current_keyframe,
        });
    }

    // ---- B 帧检出：每个访问单元看它的首个 VCL 条带 ----
    let b_frames = aus
        .iter()
        .filter(|au| {
            au.nal_ranges
                .iter()
                .find(|&&(s, _)| is_vcl(nal_type(&es[s..]).unwrap_or(255)))
                .is_some_and(|&(s, e)| slice_type(&es[s..e], codec) == Some(PictureType::B))
        })
        .count();

    // ---- GOP 切分 ----
    if aus.first().is_none_or(|au| !au.keyframe) {
        return Err(VideoError::FirstAuNotKeyframe);
    }
    let mut gops: Vec<Gop> = Vec::new();
    let mut current_gop: Vec<AccessUnit> = Vec::new();
    for au in aus {
        if au.keyframe && !current_gop.is_empty() {
            gops.push(Gop {
                aus: std::mem::take(&mut current_gop),
            });
        }
        current_gop.push(au);
    }
    if !current_gop.is_empty() {
        gops.push(Gop { aus: current_gop });
    }

    // ---- 重打包 + 帧记录 ----
    let mut gop_payloads = Vec::with_capacity(gops.len());
    let mut frames: Vec<(u64, u64, bool)> = Vec::new();
    let mut frame_gop_index = Vec::new();
    for (gi, gop) in gops.iter().enumerate() {
        let mut payload: Vec<u8> = Vec::new();
        let mut au_offsets: Vec<(u64, u64)> = Vec::new();
        for au in &gop.aus {
            let start = payload.len() as u64;
            for &(s, e) in &au.nal_ranges {
                payload.extend_from_slice(&((e - s) as u32).to_le_bytes());
                payload.extend_from_slice(&es[s..e]);
            }
            au_offsets.push((start, payload.len() as u64 - start));
        }
        for (i, (off, len)) in au_offsets.iter().enumerate() {
            frames.push((*off, *len, gop.aus[i].keyframe));
            frame_gop_index.push(gi);
        }
        gop_payloads.push(payload);
    }

    Ok(ParsedStream {
        gops,
        extradata,
        gop_payloads,
        frames,
        frame_gop_index,
        b_frames,
    })
}

/// VCL 条带的图像类型。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PictureType {
    I,
    P,
    B,
}

/// 读 VCL NAL 的条带类型。它就在条带头的开头，用不着参数集：
/// - AVC：`first_mb_in_slice`、`slice_type` 两个 ue(v)；
/// - HEVC：`first_slice_segment_in_pic_flag`（IRAP 后跟 `no_output_of_prior_pics_flag`）、
///   `slice_pic_parameter_set_id`、`slice_type`。非首个条带段在 pps_id 之后还有依赖 PPS 的字段，
///   读不了就返回 None（每幅图像的首个条带段总读得出来，调用方只看它）。
pub fn slice_type(nal: &[u8], codec: Codec) -> Option<PictureType> {
    let head = unescape_prefix(nal);
    let mut r = BitReader::new(&head);
    match codec {
        Codec::Hevc => {
            let h = r.bits(16)?; // forbidden(1) type(6) layer(6) tid+1(3)
            let first = r.bits(1)? == 1; // first_slice_segment_in_pic_flag
            if (16..=23).contains(&((h >> 9) & 0x3F)) {
                r.bits(1)?; // IRAP：no_output_of_prior_pics_flag
            }
            r.ue()?; // slice_pic_parameter_set_id
            if !first {
                return None; // 之后是依赖 PPS 的字段
            }
            match r.ue()? {
                0 => Some(PictureType::B),
                1 => Some(PictureType::P),
                2 => Some(PictureType::I),
                _ => None,
            }
        }
        Codec::Avc => {
            let h = r.bits(8)?;
            if h & 0x1F > 5 {
                return None;
            }
            r.ue()?; // first_mb_in_slice
            match r.ue()? % 5 {
                0 | 3 | 4 => Some(PictureType::P),
                1 => Some(PictureType::B),
                _ => Some(PictureType::I),
            }
        }
    }
}

/// NAL 开头若干字节去掉防竞争字节（`00 00 03` → `00 00`）。条带头用到的字段都在最前面，16 字节足够。
fn unescape_prefix(nal: &[u8]) -> Vec<u8> {
    let mut out: Vec<u8> = Vec::with_capacity(16);
    for &b in nal {
        if out.len() >= 16 {
            break;
        }
        if b == 3 && out.len() >= 2 && out[out.len() - 1] == 0 && out[out.len() - 2] == 0 {
            continue;
        }
        out.push(b);
    }
    out
}

struct BitReader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> BitReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    fn bits(&mut self, n: u32) -> Option<u32> {
        let mut v = 0u32;
        for _ in 0..n {
            let byte: u32 = (*self.data.get(self.pos >> 3)?).into();
            v = (v << 1) | ((byte >> (7 - (self.pos & 7))) & 1);
            self.pos += 1;
        }
        Some(v)
    }

    /// exp-golomb（ue(v)）；前导零超过 20 位按损坏处理。
    fn ue(&mut self) -> Option<u32> {
        let mut zeros = 0u32;
        while self.bits(1)? == 0 {
            zeros += 1;
            if zeros > 20 {
                return None;
            }
        }
        (1u32 << zeros)
            .checked_sub(1)?
            .checked_add(self.bits(zeros)?)
    }
}

/// Annex-B 扫描：返回 NAL（含头）的字节范围。
/// 规则：起始码 `00 00 01`（4 字节形态的前导零视为上一 NAL 的尾部填充）；
/// 首/尾起始码之外的残留必须全零，非零残留报错。
fn scan_annexb(es: &[u8]) -> Result<Vec<(usize, usize)>, VideoError> {
    // 1. 收集全部起始码位置（00 00 01）
    let mut starts: Vec<usize> = Vec::new();
    for i in 0..es.len().saturating_sub(2) {
        if es[i] == 0 && es[i + 1] == 0 && es[i + 2] == 1 {
            starts.push(i);
        }
    }
    if starts.is_empty() {
        return Err(VideoError::MissingParameterSets);
    }
    // 2. 首个起始码之前的字节必须全零
    if es[..starts[0]].iter().any(|&b| b != 0) {
        return Err(VideoError::TrailingGarbage { len: starts[0] });
    }
    // 3. 逐 NAL 边界：NAL k 起于 starts[k]+3，止于 starts[k+1] 前去掉前导零
    let mut nals = Vec::with_capacity(starts.len());
    for k in 0..starts.len() {
        let start = starts[k] + 3;
        let next_startcode = starts.get(k + 1).copied().unwrap_or(es.len());
        let mut end = next_startcode;
        // 下一起始码的前导零（4 字节起始码形态）属于填充：最多回退 1 个额外零
        while end > start && es[end - 1] == 0 {
            end -= 1;
        }
        if end > start {
            nals.push((start, end));
        }
    }
    // 4. 末 NAL 之后（相对其结束边界）不校验：尾部零填充已在循环内吸收；
    //    非零残留意味着损坏
    if let Some((_, end)) = nals.last() {
        if es[*end..].iter().any(|&b| b != 0) {
            return Err(VideoError::TrailingGarbage {
                len: es.len() - *end,
            });
        }
    }
    Ok(nals)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 构造 HEVC NAL：2 字节头（type 放在 b0 的 bit1..6）。
    fn hevc_nal(t: u8, payload: &[u8]) -> Vec<u8> {
        let mut out = vec![(t << 1) & 0x7E, 0x01];
        out.extend_from_slice(payload);
        out
    }

    /// VCL NAL 带 first_slice 标志（payload 首字节 0x80）。
    fn hevc_vcl(t: u8, first: bool, payload: &[u8]) -> Vec<u8> {
        let mut p = vec![if first { 0x80 } else { 0x00 }];
        p.extend_from_slice(payload);
        hevc_nal(t, &p)
    }

    fn annexb(nals: &[Vec<u8>], four_byte: bool) -> Vec<u8> {
        let mut out = Vec::new();
        for n in nals {
            if four_byte {
                out.push(0);
            }
            out.extend_from_slice(&[0, 0, 1]);
            out.extend_from_slice(n);
        }
        out
    }

    /// 条带类型只读条带头开头的 exp-golomb 字段，用不着参数集。
    #[test]
    fn slice_type_from_slice_header() {
        // AVC：first_mb_in_slice = ue(0)，slice_type = ue(7 | 0 | 1)
        assert_eq!(slice_type(&[0x65, 0x88], Codec::Avc), Some(PictureType::I));
        assert_eq!(slice_type(&[0x41, 0xC0], Codec::Avc), Some(PictureType::P));
        assert_eq!(slice_type(&[0x41, 0xA0], Codec::Avc), Some(PictureType::B));
        // HEVC：first_slice(1)、[IRAP: no_output(1)]、pps_id = ue(0)、slice_type = ue(2 | 1 | 0)
        assert_eq!(
            slice_type(&[0x26, 0x01, 0xAC], Codec::Hevc),
            Some(PictureType::I)
        ); // IDR_W_RADL(19)
        assert_eq!(
            slice_type(&[0x02, 0x01, 0xD8], Codec::Hevc),
            Some(PictureType::I)
        ); // TRAIL_R(1)
        assert_eq!(
            slice_type(&[0x02, 0x01, 0xD0], Codec::Hevc),
            Some(PictureType::P)
        );
        assert_eq!(
            slice_type(&[0x02, 0x01, 0xE0], Codec::Hevc),
            Some(PictureType::B)
        );
        // 非首个条带段（后面是依赖 PPS 的字段）、非 VCL、太短的 NAL：读不了
        assert_eq!(slice_type(&[0x02, 0x01, 0x40], Codec::Hevc), None);
        assert_eq!(slice_type(&[0x67, 0x12], Codec::Avc), None);
        assert_eq!(slice_type(&[], Codec::Avc), None);
    }

    /// B 帧检出：I、P、B 三个访问单元的码流计 1 个；没有 B 帧计 0。
    #[test]
    fn b_frames_counted() {
        let stream = |third: u8| {
            let nals = vec![
                vec![0x67u8, 0x12],
                vec![0x68, 0x12],
                vec![0x65, 0x88],
                vec![0x41, 0xC0],
                vec![0x41, third],
            ];
            annexb(&nals, false)
        };
        assert_eq!(parse_annexb(&stream(0xA0), Codec::Avc).unwrap().b_frames, 1);
        assert_eq!(parse_annexb(&stream(0xC0), Codec::Avc).unwrap().b_frames, 0);
    }

    #[test]
    fn hevc_two_gops() {
        // GOP0: IDR(19) + P 帧；GOP1: IDR + 2 P
        let nals = vec![
            hevc_nal(32, b"vps"),        // VPS
            hevc_nal(33, b"sps"),        // SPS
            hevc_nal(34, b"pps"),        // PPS
            hevc_vcl(19, true, b"idr0"), // AU0 keyframe
            hevc_nal(39, b"sei"),        // SEI（属 AU0）
            hevc_vcl(1, true, b"p0"),    // AU1
            hevc_vcl(19, true, b"idr1"), // AU2 keyframe -> 新 GOP
            hevc_vcl(1, true, b"p1"),    // AU3
            hevc_vcl(1, true, b"p2"),    // AU4
        ];
        let es = annexb(&nals, false);
        let parsed = parse_annexb(&es, Codec::Hevc).unwrap();

        assert_eq!(parsed.gops.len(), 2);
        assert_eq!(parsed.gops[0].frame_count(), 2);
        assert_eq!(parsed.gops[1].frame_count(), 3);
        assert_eq!(parsed.frames.len(), 5);

        // extradata：VPS/SPS/PPS 各一次（长度前缀）
        assert_eq!(parsed.extradata.len(), (4 + 5) * 3); // VPS/SPS/PPS 各 5 字节（2 头 + 3 payload）

        // 帧 0（keyframe）：含 IDR NAL + SEI，长度 = 4+7 + 4+4
        assert!(parsed.frames[0].2);
        assert_eq!(parsed.frames[0].1, (4 + 7) + (4 + 5)); // IDR NAL(2头+5) + SEI(2头+3)
        assert!(!parsed.frames[1].2);
        assert!(parsed.frames[2].2); // GOP1 首帧 keyframe
                                     // GOP 内偏移重置
        assert_eq!(parsed.frames[2].0, 0);

        // GOP payload 可被 xv-format::parse_nals 读回
        let n0 = xv_format::parse_nals(&parsed.gop_payloads[0]).unwrap();
        assert_eq!(n0.len(), 3); // GOP0 两帧共 3 NAL：IDR + SEI + P
                                 // 每帧字节
        let f0 =
            &parsed.gop_payloads[0][parsed.frames[0].0 as usize..][..parsed.frames[0].1 as usize];
        let f0_nals = xv_format::parse_nals(f0).unwrap();
        assert_eq!(f0_nals.len(), 2);
    }

    #[test]
    fn four_byte_startcodes() {
        let nals = vec![
            hevc_nal(32, b"v"),
            hevc_nal(33, b"s"),
            hevc_nal(34, b"p"),
            hevc_vcl(19, true, b"i"),
            hevc_vcl(1, true, b"p"),
        ];
        let es = annexb(&nals, true); // 00 00 00 01
        let parsed = parse_annexb(&es, Codec::Hevc).unwrap();
        assert_eq!(parsed.gops.len(), 1);
        assert_eq!(parsed.gops[0].frame_count(), 2);
    }

    #[test]
    fn h264_codec() {
        // H.264：1 字节头，IDR=5，SPS=7，PPS=8
        let mk = |t: u8, first: bool, p: &[u8]| {
            let mut out = vec![t & 0x1F];
            out.push(if first { 0x80 } else { 0x00 });
            out.extend_from_slice(p);
            out
        };
        let nals = vec![
            mk(7, true, b"sps"),
            mk(8, true, b"pps"),
            mk(5, true, b"idr"),
            mk(1, true, b"p"),
        ];
        let es = annexb(&nals, false);
        let parsed = parse_annexb(&es, Codec::Avc).unwrap();
        assert_eq!(parsed.gops.len(), 1);
        assert_eq!(parsed.gops[0].frame_count(), 2);
        assert!(parsed.frames[0].2);
        // extradata = SPS + PPS
        assert_eq!(parsed.extradata.len(), (4 + 5) * 2); // SPS/PPS 各 5 字节（1 头 + 4 payload）
    }

    #[test]
    fn first_au_not_keyframe_rejected() {
        let nals = vec![
            hevc_nal(32, b"v"),
            hevc_nal(33, b"s"),
            hevc_nal(34, b"p"),
            hevc_vcl(1, true, b"p"), // 无 IDR 开头
        ];
        let es = annexb(&nals, false);
        assert!(matches!(
            parse_annexb(&es, Codec::Hevc),
            Err(VideoError::FirstAuNotKeyframe)
        ));
    }

    #[test]
    fn missing_params_rejected() {
        let nals = vec![hevc_vcl(19, true, b"i"), hevc_vcl(1, true, b"p")];
        let es = annexb(&nals, false);
        assert!(matches!(
            parse_annexb(&es, Codec::Hevc),
            Err(VideoError::MissingParameterSets)
        ));
    }

    #[test]
    fn trailing_zero_padding_tolerated() {
        let nals = vec![
            hevc_nal(32, b"v"),
            hevc_nal(33, b"s"),
            hevc_nal(34, b"p"),
            hevc_vcl(19, true, b"i"),
        ];
        let mut es = annexb(&nals, false);
        es.extend_from_slice(&[0, 0, 0, 0]); // 尾部零填充
        assert!(parse_annexb(&es, Codec::Hevc).is_ok());
    }
}
