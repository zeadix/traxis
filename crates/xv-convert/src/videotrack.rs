//! 视频轨构建器：视频消息 -> ffmpeg 编码 -> GOP 块 + 帧表 + GOP 表。
//!
//! - 帧率从 Pass 1 统计估计（(count-1)/duration，四舍五入，最小 1）；
//! - 帧数守恒校验失败即报错（pts 映射的前提）；
//! - 每个 GOP 一个块（seek 最优：单请求取整 GOP）；
//! - 输入两种形态（N6）：原始像素（foxglove.RawImage / sensor_msgs/Image），或压缩图片流
//!   （sensor_msgs/CompressedImage，ffmpeg 解码后再编码）；
//! - 不可转码的输入（未知像素格式 / 图片格式，或者和首帧不一致）由调用方回退到 zstd 轨。

use crate::packwriter::PackFileWriter;
use crate::trackbuilder::BlockDraft;
use xv_codec_video::encoder::{packed_frame, EncodeParams, VideoEncoder, VideoInput};
use xv_codec_video::sensor_image::image_codec;
use xv_codec_video::RawImage;
use xv_format::types::*;
use xv_format::{BlockHeader, FrameRecord, GopRecord, MESSAGE_PREFIX_LENGTH};

/// 送到视频轨构建器的一「帧」：原始像素，或者一张压缩图片（JPEG / PNG 字节）。
pub enum VideoFrame {
    Raw(RawImage),
    Image(Vec<u8>),
}

/// 视频轨的输入形态，由首帧决定；后续帧必须和它一致（像素格式 / 图片格式变了就回退 zstd）。
enum Input {
    Raw { pix_fmt: &'static str },
    Images { codec: String },
}

impl Input {
    /// 记进 codec_config 的 in_pix_fmt：原始像素的格式名，或图片流的解码器名
    fn name(&self) -> &str {
        match self {
            Input::Raw { pix_fmt } => pix_fmt,
            Input::Images { codec } => codec,
        }
    }
}

/// 帧率估计：从 Pass 1 的通道统计。
pub fn estimate_framerate(message_count: u64, first_ns: u64, last_ns: u64) -> u32 {
    if message_count < 2 || last_ns <= first_ns {
        return 1;
    }
    let dur_s = (last_ns - first_ns) as f64 / 1e9;
    let fps = (message_count - 1) as f64 / dur_s;
    (fps.round() as u32).clamp(1, 240)
}

/// 视频轨构建器。`finish` 前必须持续 `push`（全局 log_time 序）。
pub struct VideoTrackBuilder {
    encoder: VideoEncoder,
    /// 每输入帧的 pts（= 消息 log_time；AU i == 输入帧 i）。
    pts: Vec<u64>,
    track_id: u32,
    /// 转码参数（记录进 TrackRecord.codec_config）。
    params: EncodeParams,
    framerate: u32,
    /// 原始输入字节（manifest 压缩率统计用）。
    raw_bytes: u64,
    input: Input,
}

/// 转码结果（block/gop/frame 草稿 + 元数据）。
pub struct VideoResult {
    pub blocks: Vec<BlockDraft>,
    pub gops: Vec<GopRecord>,
    pub frames: Vec<FrameRecord>,
    pub extradata: Vec<u8>,
    pub codec: &'static str,
    pub codec_config: String,
    pub gop_ns: u64,
    pub frame_count: u64,
    pub first_time_ns: u64,
    pub last_time_ns: u64,
    pub raw_bytes: u64,
    pub es_bytes: u64,
}

impl VideoTrackBuilder {
    pub fn new(
        track_id: u32,
        first: &VideoFrame,
        framerate: u32,
        params: EncodeParams,
    ) -> Result<Self, xv_codec_video::encoder::EncoderError> {
        use xv_codec_video::encoder::EncoderError;
        // 输入形态由首帧决定：原始像素的格式名，或图片流的解码器名
        let (width, height, input, encoder_input) = match first {
            VideoFrame::Raw(img) => {
                let pix_fmt = img.ffmpeg_pix_fmt().ok_or_else(|| {
                    EncoderError::UnsupportedInput(format!("像素格式 {:?}", img.encoding))
                })?;
                (
                    img.width,
                    img.height,
                    Input::Raw { pix_fmt },
                    VideoInput::Raw {
                        pix_fmt: pix_fmt.into(),
                    },
                )
            }
            VideoFrame::Image(bytes) => {
                let codec = image_codec(bytes)
                    .ok_or_else(|| EncoderError::UnsupportedInput("不是 JPEG / PNG 图片".into()))?;
                (
                    0,
                    0,
                    Input::Images {
                        codec: codec.into(),
                    },
                    VideoInput::Images {
                        codec: codec.into(),
                    },
                )
            }
        };
        let encoder = VideoEncoder::spawn(width, height, framerate, &encoder_input, &params)?;
        Ok(Self {
            encoder,
            pts: Vec::new(),
            track_id,
            params,
            framerate,
            raw_bytes: 0,
            input,
        })
    }

    /// 返回 false 表示该消息不可转码（调用方应回退 zstd 轨并自行缓冲）。
    pub fn push(
        &mut self,
        frame: &VideoFrame,
        log_time_ns: u64,
    ) -> Result<bool, xv_codec_video::encoder::EncoderError> {
        let data: std::borrow::Cow<[u8]> = match (frame, &self.input) {
            // 原始像素：行末有填充的先去掉（rawvideo 只认紧凑排列）；布局不认得（平面格式带填充、
            // 数据被截断）就回退 zstd
            (VideoFrame::Raw(img), Input::Raw { pix_fmt })
                if img.ffmpeg_pix_fmt() == Some(pix_fmt) =>
            {
                match packed_frame(pix_fmt, img.width, img.height, img.step, &img.data) {
                    Some(d) => d,
                    None => return Ok(false),
                }
            }
            (VideoFrame::Image(bytes), Input::Images { codec })
                if image_codec(bytes) == Some(codec.as_str()) =>
            {
                bytes.into()
            }
            // 像素格式 / 图片格式和首帧不一致：这条轨其余消息走 zstd
            _ => return Ok(false),
        };
        self.encoder.push_frame(&data)?;
        self.pts.push(log_time_ns);
        self.raw_bytes += data.len() as u64;
        Ok(true)
    }

    pub fn input_frames(&self) -> usize {
        self.pts.len()
    }

    /// 完成编码并写入 pack（F3：pack 写入器由调用方给定——文件 staging 或内存库）。
    pub fn finish_with_pack(
        self,
        pack: PackFileWriter,
        _pack_target: u64,
    ) -> Result<VideoResult, xv_format::FormatError> {
        self.finish_indexed(pack, None)
    }

    pub(crate) fn finish_indexed(
        self,
        pack: PackFileWriter,
        mut pages: Option<&mut crate::video_pages::VideoPages>,
    ) -> Result<VideoResult, xv_format::FormatError> {
        let track_id = self.track_id;
        let (parsed, _) = self
            .encoder
            .finish()
            .map_err(|e| xv_format::FormatError::InconsistentIndex(format!("视频编码失败：{e}")))?;

        let frame_total: usize = parsed.gops.iter().map(|g| g.frame_count()).sum();
        if frame_total != self.pts.len() {
            return Err(xv_format::FormatError::InconsistentIndex(format!(
                "视频帧数守恒失败：输入 {}，编码 {}（track {track_id}）",
                self.pts.len(),
                frame_total
            )));
        }

        let mut pack = pack;
        let mut blocks = Vec::new();
        let mut gops = Vec::new();
        let mut frames = Vec::new();

        // 全局帧计数（pts 下标）
        let mut frame_index = 0usize;
        let mut es_bytes: u64 = 0;

        for (gi, gop) in parsed.gops.iter().enumerate() {
            let gop_pts: Vec<u64> = (frame_index..frame_index + gop.frame_count())
                .map(|i| self.pts[i])
                .collect();
            let payload = &parsed.gop_payloads[gi];
            es_bytes += payload.len() as u64;

            // 块 = 块头 + GOP 负载（无 cell 表、无二级索引）
            let mut header = BlockHeader {
                track_id,
                flags: FLAG_KEYFRAME_START as u8,
                compression: Compression::None,
                start_time_ns: *gop_pts.first().unwrap_or(&0),
                end_time_ns: *gop_pts.last().unwrap_or(&0),
                message_count: gop.frame_count() as u32,
                uncompressed_size: payload.len() as u64,
                stored_size: payload.len() as u64,
                cell_table_offset: 0,
                cell_table_length: 0,
                secondary_index_offset: BLOCK_HEADER_LENGTH as u64,
                secondary_index_length: 0,
                payload_crc32: xv_format::crc::crc32(payload),
            };
            header.secondary_index_offset = BLOCK_HEADER_LENGTH as u64;
            let mut block = header.encode().to_vec();
            block.extend_from_slice(payload);

            let (pack_path, pack_offset) = pack
                .append_block(&block)
                .map_err(xv_format::FormatError::Io)?;
            if let Some(index) = &mut pages {
                index.observe(
                    &pack_path,
                    pack_offset + BLOCK_HEADER_LENGTH as u64,
                    payload,
                );
            }
            blocks.push(BlockDraft {
                pack_path,
                pack_offset,
                block_length: block.len() as u64,
                start_time_ns: header.start_time_ns,
                end_time_ns: header.end_time_ns,
                message_count: gop.frame_count() as u64,
                uncompressed_size: payload.len() as u64,
                stored_size: payload.len() as u64,
                compression: Compression::None,
                flags: FLAG_KEYFRAME_START,
                crc32: header.payload_crc32,
            });
            gops.push(GopRecord {
                start_pts_ns: header.start_time_ns,
                frame_count: gop.frame_count() as u64,
                pack_path_id: 0, // 装配阶段统一映射
                pack_offset: pack_offset + BLOCK_HEADER_LENGTH as u64,
                byte_length: payload.len() as u64,
            });
            // 帧条目：byte_offset/length 来自解析结果（GOP 相对），pts 来自消息
            for (j, (off, len, key)) in parsed
                .frames
                .iter()
                .skip(frame_index)
                .take(gop.frame_count())
                .enumerate()
            {
                frames.push(FrameRecord {
                    pts_ns: gop_pts[j],
                    dts_ns: gop_pts[j],
                    byte_offset: *off,
                    byte_length: *len,
                    flags: if *key { FRAME_FLAG_KEYFRAME } else { 0 },
                });
            }
            frame_index += gop.frame_count();
        }
        pack.finish().map_err(xv_format::FormatError::Io)?;

        let gop_ns = (self.params.gop_frames as u64) * 1_000_000_000 / self.framerate as u64;
        // 0 与 None 一样是不限（记进 codec_config 时归一）
        let max_width = match self.params.max_width {
            Some(w) if w > 1 => w.to_string(),
            _ => "null".into(),
        };
        let codec_config = format!(
            r#"{{"codec":"{}","crf":{},"preset":"{}","gop_frames":{},"pix_fmt":"{}","in_pix_fmt":"{}","max_width":{},"ffmpeg":"{}"}}"#,
            self.params.codec.as_str(),
            self.params.crf,
            self.params.preset,
            self.params.gop_frames,
            self.params.pix_fmt,
            self.input.name(),
            max_width,
            "subprocess"
        );
        let _ = MESSAGE_PREFIX_LENGTH;

        Ok(VideoResult {
            blocks,
            gops,
            frames,
            extradata: parsed.extradata,
            codec: self.params.codec.as_str(),
            codec_config,
            gop_ns,
            frame_count: frame_index as u64,
            first_time_ns: self.pts.first().copied().unwrap_or(0),
            last_time_ns: self.pts.last().copied().unwrap_or(0),
            raw_bytes: self.raw_bytes,
            es_bytes,
        })
    }
}

/// 视频路径能处理的消息来源（N6）。解析见 `parse_video_frame`。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VideoSource {
    /// foxglove.RawImage（protobuf）
    FoxgloveRawImage,
    /// sensor_msgs/Image（ROS 2 CDR / ROS 1）
    SensorImage,
    /// sensor_msgs/CompressedImage：只在 `--jpeg-policy transcode` 时转码（调用方判断）
    CompressedImage,
}

/// 这条通道的消息属于哪种视频来源；不是视频消息返回 None。
pub fn video_source(schema_name: &str, message_encoding: &str) -> Option<VideoSource> {
    if is_video_capable(schema_name, message_encoding) {
        return Some(VideoSource::FoxgloveRawImage);
    }
    let lower = schema_name.to_ascii_lowercase();
    if message_encoding.eq_ignore_ascii_case("protobuf") {
        return None;
    }
    if xv_codec_video::sensor_image::is_sensor_image_schema(schema_name) {
        return Some(VideoSource::SensorImage);
    }
    if lower.contains("sensor_msgs") && lower.ends_with("compressedimage") {
        return Some(VideoSource::CompressedImage);
    }
    None
}

/// 把一条视频消息解成送到编码器的「帧」。解不了（数据截断、格式不认识）由调用方回退 zstd。
pub fn parse_video_frame(
    source: VideoSource,
    message_encoding: &str,
    data: &[u8],
) -> Result<VideoFrame, xv_codec_video::RawImageError> {
    use xv_codec_video::sensor_image as si;
    match source {
        VideoSource::FoxgloveRawImage => RawImage::parse(data).map(VideoFrame::Raw),
        VideoSource::SensorImage => {
            let wire = si::wire_of(message_encoding, data)
                .ok_or(xv_codec_video::RawImageError::Truncated("CDR 封装头"))?;
            si::parse_sensor_image(data, wire).map(VideoFrame::Raw)
        }
        VideoSource::CompressedImage => {
            let wire = si::wire_of(message_encoding, data)
                .ok_or(xv_codec_video::RawImageError::Truncated("CDR 封装头"))?;
            si::parse_sensor_compressed_image(data, wire).map(|c| VideoFrame::Image(c.data))
        }
    }
}

/// 判定通道是否可走视频转码路径（M2：foxglove.RawImage / protobuf）。
/// sensor_msgs/Image 与 CompressedImage 也能进视频轨，见 `video_source`。
pub fn is_video_capable(schema_name: &str, message_encoding: &str) -> bool {
    let schema = schema_name.to_ascii_lowercase();
    (schema.contains("rawimage") || schema.contains("image"))
        && message_encoding.eq_ignore_ascii_case("protobuf")
}
