//! ffmpeg 编码器子进程封装：rawvideo 帧管道进 -> Annex-B 裸 ES 出。
//!
//! 关键决策：
//! - **B 帧关闭**（x265 `bframes=0`、libx264 `-bf 0`）：保证 AU 序 == 显示序 == 输入帧序，
//!   帧表 pts 直接取输入消息 log_time，无需 ES 时间戳重排。这是一条被校验的后置条件：
//!   `finish` 数码流里的 B 条带，不为零就报错——AVC 路径曾漏传 `-bf 0`（libx264 默认开 B 帧），
//!   帧表时间戳按解码顺序写下去整体错位，播放时 seek 落点偏 3 帧、帧时间戳乱序；
//! - **GOP 双重约束**（`keyint=min-keyint=gop_frames` + `scenecut=0`）：
//!   关键帧仅在整数倍 GOP 处出现；GOP 切分仍以码流实际 IDR 为准（nal.rs）；
//! - stdout 由独立线程持续排空（避免管道写满死锁）；
//! - 每视频轨一个子进程（转换器并行多轨时进程数 = 轨道数）；
//! - **最大宽度**（N6）：`EncodeParams::max_width`，超出时等比缩到上限；输出宽高取偶数
//!   （yuv420p 的要求，奇数尺寸的源不经这一步编码器直接报错）。不设上限且源本来就是偶数时
//!   不加滤镜，产物与从前逐字节相同；
//! - 输入两种形态（N6）：原始像素（rawvideo 管道），或压缩图片流（sensor_msgs/CompressedImage，
//!   ffmpeg 的 image2pipe 解码后再编码）。
//!
//! ffmpeg 可执行文件在哪（安装包不捆绑 ffmpeg）：`set_ffmpeg_program` 设的 > 环境变量 `XV_FFMPEG` >
//! PATH 上的 `ffmpeg`。桌面版的批量转换面板与命令行的 `--ffmpeg` 都走这一处。

use crate::nal::{parse_annexb, Codec, ParsedStream, VideoError};
use std::ffi::OsString;
use std::io::{Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, RwLock};

/// 运行中设的 ffmpeg 路径（桌面版批量转换面板传来；命令行用环境变量就够了）。
static FFMPEG_PROGRAM: RwLock<Option<OsString>> = RwLock::new(None);

/// 指定 ffmpeg 可执行文件。传空串等于清除，回到环境变量 / PATH。
pub fn set_ffmpeg_program(program: impl Into<OsString>) {
    let program = program.into();
    *FFMPEG_PROGRAM.write().unwrap_or_else(|e| e.into_inner()) =
        (!program.is_empty()).then_some(program);
}

/// 实际去启动的那个 ffmpeg：`set_ffmpeg_program` 设的 > 环境变量 `XV_FFMPEG` > PATH 上的 `ffmpeg`。
pub fn ffmpeg_program() -> OsString {
    resolve_ffmpeg_program(
        FFMPEG_PROGRAM
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone(),
        std::env::var_os("XV_FFMPEG"),
    )
}

/// 上面那条优先级，拆成纯函数好测（不去动那个全局量——别的测试正拿它启动 ffmpeg）；空串当没设。
fn resolve_ffmpeg_program(set: Option<OsString>, env: Option<OsString>) -> OsString {
    set.into_iter()
        .chain(env)
        .find(|p| !p.is_empty())
        .unwrap_or_else(|| "ffmpeg".into())
}

/// 转码参数。
#[derive(Clone, Debug)]
pub struct EncodeParams {
    pub codec: Codec,
    /// 恒定质量因子（HEVC 16-35；18 视觉无损 ~ 28 高压缩）。
    pub crf: u32,
    /// x265 preset（ultrafast..veryslow）。
    pub preset: String,
    /// GOP 帧数（帧率 * GOP 秒数）。
    pub gop_frames: u32,
    /// 输出像素格式（默认 yuv420p，uyvy422 自动转换）。
    pub pix_fmt: String,
    /// 输出最大宽度（像素）：超出时等比缩小。None = 不缩放（只把宽高取成偶数）。
    pub max_width: Option<u32>,
}

impl Default for EncodeParams {
    fn default() -> Self {
        Self {
            codec: Codec::Hevc,
            crf: 24,
            preset: "medium".into(),
            gop_frames: 20, // 10fps * 2s
            pix_fmt: "yuv420p".into(),
            max_width: None,
        }
    }
}

#[derive(Debug)]
pub enum EncoderError {
    Spawn(String),
    Io(std::io::Error),
    Video(VideoError),
    /// ffmpeg 退出码非零（stderr 摘要在消息中）。
    FfmpegFailed(String),
    /// 输出帧数与输入帧数不一致（CFR 丢帧/复制，帧表映射将错位）。
    FrameCountMismatch {
        input: usize,
        output: usize,
    },
    /// 码流里有 B 帧：帧表按「第 i 个访问单元 == 第 i 帧」写 pts，只对没有 B 帧的码流成立。
    BFramesDetected {
        count: usize,
        total: usize,
    },
    /// 这条轨的输入转不了（像素格式 / 图片格式不认识，或者和首帧不一致）。
    UnsupportedInput(String),
}

impl std::fmt::Display for EncoderError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Spawn(m) => write!(f, "无法启动 ffmpeg：{m}"),
            Self::Io(e) => write!(f, "ffmpeg IO 错误：{e}"),
            Self::Video(e) => write!(f, "码流解析错误：{e}"),
            Self::FfmpegFailed(m) => write!(f, "ffmpeg 失败：{m}"),
            Self::BFramesDetected { count, total } => write!(
                f,
                "码流含 {count} 个 B 帧（共 {total} 帧）：B 帧会让帧表时间戳错位，检查编码参数（HEVC 需要 bframes=0，AVC 需要 -bf 0）"
            ),
            Self::UnsupportedInput(what) => write!(f, "视频输入转不了：{what}"),
            Self::FrameCountMismatch { input, output } => {
                write!(f, "帧数不一致：输入 {input}，输出 {output}")
            }
        }
    }
}

impl From<VideoError> for EncoderError {
    fn from(e: VideoError) -> Self {
        Self::Video(e)
    }
}

impl From<std::io::Error> for EncoderError {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e)
    }
}

/// 一路视频的编码会话：`push_frame` 喂原始帧，`finish` 收码流并切分 GOP。
pub struct VideoEncoder {
    child: Child,
    frame_size: usize,
    codec: Codec,
    es: Arc<Mutex<Vec<u8>>>,
    /// reader 线程句柄（finish 时 join）。
    reader: Option<std::thread::JoinHandle<()>>,
    input_frames: usize,
}

/// 编码器的输入形态。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum VideoInput {
    /// 原始像素，ffmpeg rawvideo 管道进：`pix_fmt` 是 ffmpeg 的像素格式名（见 `RawImage::ffmpeg_pix_fmt`）。
    /// 进来的每帧必须正好是 `width × height` 按该格式算出的字节数。
    Raw { pix_fmt: String },
    /// 压缩图片流（sensor_msgs/CompressedImage）：ffmpeg 按 `codec`（mjpeg / png）解码后再编码。
    /// 进来的每个 blob 是一张图片；宽高由解码器决定，`spawn` 传入的宽高只用来决定要不要缩放。
    Images { codec: String },
}

impl VideoInput {
    fn is_images(&self) -> bool {
        matches!(self, VideoInput::Images { .. })
    }
}

impl VideoEncoder {
    /// 建编码器。`width` / `height` 是源尺寸（Images 输入传第一张图片的尺寸，未知就传 0）。
    pub fn spawn(
        width: u32,
        height: u32,
        framerate: u32,
        input: &VideoInput,
        params: &EncodeParams,
    ) -> Result<Self, EncoderError> {
        let gop = params.gop_frames.max(1);
        let x265_opts = format!(
            "keyint={}:min-keyint={}:scenecut=0:bframes=0:repeat-headers=1",
            gop, gop
        );
        // x265 私有选项经 -x265-params；libx264 的 keyint 等是编码器公共选项，直接传
        let (opts_flag, opts_name): (&str, String) = match params.codec {
            Codec::Hevc => ("-x265-params", x265_opts),
            Codec::Avc => ("-g", gop.to_string()),
        };
        let program = ffmpeg_program();
        let mut cmd = Command::new(&program);
        cmd.arg("-hide_banner")
            .arg("-loglevel")
            .arg("error")
            .arg("-nostdin");
        // 输入：rawvideo 管道，或者压缩图片流
        let frame_size = match input {
            VideoInput::Raw { pix_fmt } => {
                cmd.arg("-f")
                    .arg("rawvideo")
                    .arg("-pixel_format")
                    .arg(pix_fmt)
                    .arg("-video_size")
                    .arg(format!("{width}x{height}"));
                Some(frame_size_bytes(pix_fmt, width, height))
            }
            VideoInput::Images { codec } => {
                cmd.arg("-f").arg("image2pipe").arg("-c:v").arg(codec);
                None
            }
        };
        // 缩放：宽度超过上限，或者宽高是奇数。图片流事先不知道解码出来的尺寸，一律过一遍
        //（`min` 保证不超上限，`-2` 保持宽高比且高度为偶数）。上限取偶数；None 或 0 = 不限。
        // scale 表达式里的逗号要转义
        let limit = match params.max_width {
            Some(w) if w > 1 => Some(w & !1),
            _ => None,
        };
        let scale = limit.is_some_and(|l| l < width)
            || width % 2 == 1
            || height % 2 == 1
            || input.is_images();
        let max_w = limit.unwrap_or(u32::MAX);
        let mut child = cmd
            .arg("-framerate")
            .arg(framerate.to_string())
            .arg("-i")
            .arg("pipe:0");
        if scale {
            child = child
                .arg("-vf")
                .arg(format!("scale='min(trunc(iw/2)*2\\,{max_w})':-2"));
        }
        let mut child = child
            // 输出：编码参数
            .arg("-c:v")
            .arg(match params.codec {
                Codec::Hevc => "libx265",
                Codec::Avc => "libx264",
            })
            .arg("-preset")
            .arg(&params.preset)
            .arg("-crf")
            .arg(params.crf.to_string())
            .arg("-pix_fmt")
            .arg(&params.pix_fmt)
            .arg(opts_flag)
            .arg(&opts_name)
            // AVC 公共选项：B 帧关闭（libx264 默认 bframes=3）、关键帧最小间隔与场景切换关闭（保证 GOP 对齐）
            .args(match params.codec {
                Codec::Avc => vec![
                    "-bf".to_string(),
                    "0".to_string(),
                    "-keyint_min".to_string(),
                    gop.to_string(),
                    "-sc_threshold".to_string(),
                    "0".to_string(),
                ],
                Codec::Hevc => vec![],
            })
            .arg("-f")
            .arg(params.codec.ffmpeg_format())
            .arg("pipe:1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| {
                EncoderError::Spawn(format!(
                    "{e}（找不到或启动不了 {}。装了 ffmpeg 却不在 PATH 上：命令行用 --ffmpeg 或环境变量 XV_FFMPEG 指定，桌面版在批量转换面板里填可执行文件的路径）",
                    program.to_string_lossy()
                ))
            })?;

        // stdout 排空线程（防止管道缓冲写满导致死锁）
        let mut stdout = child.stdout.take().expect("stdout piped");
        let es = Arc::new(Mutex::new(Vec::new()));
        let es_clone = Arc::clone(&es);
        let reader = std::thread::spawn(move || {
            let mut buf = [0u8; 1 << 20];
            loop {
                match stdout.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => es_clone.lock().unwrap().extend_from_slice(&buf[..n]),
                }
            }
        });

        Ok(Self {
            child,
            frame_size: frame_size.unwrap_or(0),
            codec: params.codec,
            es,
            reader: Some(reader),
            input_frames: 0,
        })
    }

    /// 喂一帧：原始像素（长度必须等于 宽*高*每像素字节数），或者一张压缩图片（任意长度）。
    pub fn push_frame(&mut self, frame: &[u8]) -> Result<(), EncoderError> {
        if self.frame_size > 0 && frame.len() != self.frame_size {
            return Err(EncoderError::Io(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                format!(
                    "帧尺寸不匹配：期望 {} 字节，得到 {}",
                    self.frame_size,
                    frame.len()
                ),
            )));
        }
        let stdin = self.child.stdin.as_mut().expect("stdin piped");
        stdin.write_all(frame)?;
        stdin.flush()?;
        self.input_frames += 1;
        Ok(())
    }

    /// 关闭输入，等待 ffmpeg 结束，取回并解析 ES。
    /// 返回 (解析结果, ffmpeg stderr)。
    pub fn finish(mut self) -> Result<(ParsedStream, String), EncoderError> {
        drop(self.child.stdin.take()); // EOF 触发编码收尾
        let reader = self.reader.take().expect("reader 线程");
        reader
            .join()
            .map_err(|_| EncoderError::FfmpegFailed("reader 线程崩溃".into()))?;

        let mut stderr = String::new();
        if let Some(mut err) = self.child.stderr.take() {
            let mut buf = Vec::new();
            err.read_to_end(&mut buf).ok();
            stderr = String::from_utf8_lossy(&buf).into_owned();
        }
        let status = self.child.wait()?;
        if !status.success() {
            return Err(EncoderError::FfmpegFailed(format!(
                "exit={}；stderr: {}",
                status.code().unwrap_or(-1),
                stderr.chars().take(2000).collect::<String>()
            )));
        }

        let es = Arc::try_unwrap(self.es)
            .map_err(|_| EncoderError::FfmpegFailed("ES 缓冲仍被引用".into()))?
            .into_inner()
            .unwrap();
        let parsed = parse_annexb(&es, self.codec)?;

        // 帧数守恒（B 帧关闭下 AU 数 == 输入帧数）
        let total_aus: usize = parsed.gops.iter().map(|g| g.frame_count()).sum();
        if total_aus != self.input_frames {
            return Err(EncoderError::FrameCountMismatch {
                input: self.input_frames,
                output: total_aus,
            });
        }
        check_display_order(&parsed)?;
        Ok((parsed, stderr))
    }
}

/// 显示序守恒：帧表把第 i 个访问单元当作第 i 帧写 pts，码流里有 B 帧就不成立
/// （解码器按显示序出帧，时间戳却按解码序贴的）。宁可转换失败，不可静默错位。
fn check_display_order(parsed: &ParsedStream) -> Result<(), EncoderError> {
    let total: usize = parsed.gops.iter().map(|g| g.frame_count()).sum();
    if parsed.b_frames > 0 {
        return Err(EncoderError::BFramesDetected {
            count: parsed.b_frames,
            total,
        });
    }
    Ok(())
}

/// rawvideo 管道只认紧凑排列的帧。紧排格式的 `step` 是每行的字节数，可以带行末填充（驱动按对齐
/// 要求留的）：`step` 大于每行像素的字节数时把填充去掉；本来就紧凑的原样借用（不拷贝）。
/// 平面格式（yuv420p / nv12）的 `step` 约定是平均每行字节数（总字节 / 高），没有行距可去：
/// 数据正好是一整帧就原样送。
/// 其余返回 None——不认的像素格式、step 比像素还窄、数据不够——调用方回退 zstd 轨。
pub fn packed_frame<'a>(
    pix_fmt: &str,
    width: u32,
    height: u32,
    step: u32,
    data: &'a [u8],
) -> Option<std::borrow::Cow<'a, [u8]>> {
    let Some(row) = packed_row_bytes(pix_fmt, width) else {
        return (data.len() == frame_size_bytes(pix_fmt, width, height)).then(|| data.into());
    };
    let (stride, h) = (step as usize, height as usize);
    if stride == row {
        return Some(data.into());
    }
    if stride < row || data.len() < stride * h {
        return None;
    }
    let mut out = Vec::with_capacity(row * h);
    for y in 0..h {
        out.extend_from_slice(&data[y * stride..y * stride + row]);
    }
    Some(out.into())
}

/// 紧排格式每个像素行的字节数（不含行末填充）；平面格式返回 None。
fn packed_row_bytes(pix_fmt: &str, width: u32) -> Option<usize> {
    let w = width as usize;
    Some(match pix_fmt {
        "gray" => w,
        "gray16le" | "gray16be" => w * 2,
        "uyvy422" => w * 2,
        "rgb24" | "bgr24" => w * 3,
        "rgba" | "bgra" => w * 4,
        _ => return None,
    })
}

/// rawvideo 每帧字节数，按 ffmpeg 的行主序布局（`av_image_get_buffer_size`）：平面取整到采样比，
/// 奇数尺寸的 yuv420p 色度是 `ceil(w/2) × ceil(h/2)`——按 `w*h*3/2` 截断算会让帧长不齐、流错位，
/// 末帧残缺被丢（帧数守恒校验会拦下，但原因很隐蔽）。
fn frame_size_bytes(pix_fmt: &str, width: u32, height: u32) -> usize {
    let (w, h) = (width as usize, height as usize);
    let (cw, ch) = (w.div_ceil(2), h.div_ceil(2));
    match pix_fmt {
        "gray" => w * h,
        "gray16le" | "gray16be" => w * h * 2,
        "yuv420p" | "nv12" => w * h + 2 * cw * ch,
        "uyvy422" => w * h * 2,
        "yuv422p" => w * h + 2 * w * ch,
        "rgb24" | "bgr24" => w * h * 3,
        "rgba" | "bgra" => w * h * 4,
        _ => w * h * 3, // 保守默认
    }
}

#[cfg(test)]
mod frame_size_tests {
    use super::frame_size_bytes;

    /// 偶数尺寸与从前的算法相同（产物逐字节不变的前提）
    #[test]
    fn even_dimensions_unchanged() {
        assert_eq!(frame_size_bytes("yuv420p", 480, 270), 480 * 270 * 3 / 2);
        assert_eq!(frame_size_bytes("nv12", 1920, 1080), 1920 * 1080 * 3 / 2);
        assert_eq!(frame_size_bytes("uyvy422", 1920, 1080), 1920 * 1080 * 2);
        assert_eq!(frame_size_bytes("rgb24", 1920, 1080), 1920 * 1080 * 3);
    }

    /// 奇数尺寸按 ffmpeg 的布局：481×271 的 yuv420p 是 481×271 + 2 × 241×136 = 195903 字节
    /// （实测 ffmpeg rawvideo 对这个尺寸就按 195903 切帧；按截断的 195526 喂进去会错位）
    #[test]
    fn odd_dimensions_round_chroma_up() {
        assert_eq!(
            frame_size_bytes("yuv420p", 481, 271),
            481 * 271 + 2 * 241 * 136
        );
        assert_eq!(frame_size_bytes("yuv420p", 481, 271), 195903);
        assert_eq!(
            frame_size_bytes("yuv422p", 481, 271),
            481 * 271 + 2 * 481 * 136
        );
    }

    /// 行末有填充的帧（驱动按对齐要求留的）：去掉填充再送编码器；紧凑的帧不拷贝。
    #[test]
    fn padded_rows_are_stripped() {
        use super::packed_frame;
        use std::borrow::Cow;
        // 3 像素宽的 gray，行距 4（每行末尾 1 字节填充），2 行
        let padded = [1u8, 2, 3, 0xFF, 4, 5, 6, 0xFF];
        let stripped = packed_frame("gray", 3, 2, 4, &padded).unwrap();
        assert_eq!(stripped.as_ref(), &[1, 2, 3, 4, 5, 6]);
        assert!(matches!(
            packed_frame("gray", 3, 2, 3, &[1, 2, 3, 4, 5, 6]),
            Some(Cow::Borrowed(_))
        ));
        // rgb24：行距按像素字节数算，不是按像素数
        let wide = vec![7u8; (3 * 3 + 8) * 2];
        assert_eq!(packed_frame("rgb24", 3, 2, 17, &wide).unwrap().len(), 18);
        // 平面格式：step 是平均每行字节数，不去填充；数据正好一整帧（4×2 的 yuv420p 是 12 字节）才认
        assert!(matches!(
            packed_frame("yuv420p", 4, 2, 6, &[0; 12]),
            Some(Cow::Borrowed(_))
        ));
        assert!(packed_frame("yuv420p", 4, 2, 6, &[0; 11]).is_none());
        // 不认的布局：不认识的像素格式、step 比像素窄、数据不够
        assert!(packed_frame("xyz", 4, 2, 8, &[0; 16]).is_none());
        assert!(packed_frame("gray", 4, 2, 3, &[0; 8]).is_none());
        assert!(packed_frame("gray", 3, 2, 4, &[0; 7]).is_none());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// ffmpeg 在哪：运行中设的 > 环境变量 XV_FFMPEG > PATH 上的 ffmpeg
    #[test]
    fn ffmpeg_program_precedence() {
        let set = Some(OsString::from("/opt/ffmpeg/bin/ffmpeg"));
        let env = Some(OsString::from("/usr/local/bin/ffmpeg"));
        assert_eq!(
            resolve_ffmpeg_program(set.clone(), env.clone()),
            "/opt/ffmpeg/bin/ffmpeg"
        );
        assert_eq!(
            resolve_ffmpeg_program(None, env.clone()),
            "/usr/local/bin/ffmpeg"
        );
        // 空串当没设
        assert_eq!(
            resolve_ffmpeg_program(Some("".into()), env),
            "/usr/local/bin/ffmpeg"
        );
        assert_eq!(
            resolve_ffmpeg_program(Some("".into()), Some("".into())),
            "ffmpeg"
        );
        assert_eq!(resolve_ffmpeg_program(None, None), "ffmpeg");
    }

    fn ffmpeg_available() -> bool {
        Command::new(ffmpeg_program())
            .arg("-version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }

    /// 生成渐变 + 移动方块测试帧（有真实运动，避免编码器输出全跳过帧）。
    fn test_frame(index: usize, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let mut frame = vec![0u8; w * h * 3 / 2];
        for y in 0..h {
            for x in 0..w {
                let base = ((x + y + index * 3) % 256) as u8;
                frame[y * w + x] = base;
                let bx = (index * 4) % (w / 2).max(1);
                let by = (index * 2) % (h / 2).max(1);
                if x >= bx && x < bx + 16 && y >= by && y < by + 16 {
                    frame[y * w + x] = 255 - base;
                }
            }
        }
        frame[w * h..].fill(128);
        frame
    }

    /// AVC 路径的回归：libx264 默认开 B 帧，不传 `-bf 0` 时输出 I B B B P…，
    /// 帧表时间戳整体错位（样例上实测 seek 落点偏 3 帧）。
    #[test]
    fn avc_transcode_has_no_b_frames() {
        if !ffmpeg_available() {
            eprintln!("跳过：ffmpeg 不可用");
            return;
        }
        let width = 128u32;
        let height = 96u32;
        let mut enc = VideoEncoder::spawn(
            width,
            height,
            10,
            &VideoInput::Raw {
                pix_fmt: "yuv420p".into(),
            },
            &EncodeParams {
                codec: Codec::Avc,
                gop_frames: 10,
                crf: 28,
                preset: "veryfast".into(),
                ..Default::default()
            },
        )
        .unwrap();
        for i in 0..25 {
            enc.push_frame(&test_frame(i, width, height)).unwrap();
        }
        // finish 里有显示序校验：带 B 帧会在那里报 BFramesDetected
        let (parsed, _stderr) = enc.finish().unwrap();
        assert_eq!(parsed.b_frames, 0);
        assert_eq!(
            parsed.gops.iter().map(|g| g.frame_count()).sum::<usize>(),
            25
        );
    }

    /// 检出 B 条带的码流必须被拒：I、P、B 三个访问单元的合成码流（参数集放个占位 NAL）。
    #[test]
    fn b_frames_rejected() {
        // AVC：first_mb_in_slice = ue(0)，slice_type = ue(7 | 0 | 1)
        let mut es = vec![0, 0, 1, 0x67, 0x12, 0, 0, 1, 0x68, 0x12];
        for nal in [[0x65u8, 0x88], [0x41, 0xC0], [0x41, 0xA0]] {
            es.extend_from_slice(&[0, 0, 1]);
            es.extend_from_slice(&nal);
        }
        let parsed = parse_annexb(&es, Codec::Avc).unwrap();
        assert_eq!(parsed.b_frames, 1);
        match check_display_order(&parsed) {
            Err(EncoderError::BFramesDetected { count, total }) => {
                assert_eq!((count, total), (1, 3))
            }
            other => panic!("应报 BFramesDetected，得到 {other:?}"),
        }
    }

    #[test]
    fn hevc_gop_aligned_transcode() {
        if !ffmpeg_available() {
            eprintln!("跳过：ffmpeg 不可用");
            return;
        }
        let width = 128u32;
        let height = 96u32;
        let mut enc = VideoEncoder::spawn(
            width,
            height,
            10,
            &VideoInput::Raw {
                pix_fmt: "yuv420p".into(),
            },
            &EncodeParams {
                gop_frames: 10,
                crf: 28,
                preset: "veryfast".into(), // 测试提速
                ..Default::default()
            },
        )
        .unwrap();

        let frames: Vec<Vec<u8>> = (0..25).map(|i| test_frame(i, width, height)).collect();
        for f in &frames {
            enc.push_frame(f).unwrap();
        }
        let (parsed, _stderr) = enc.finish().unwrap();

        // 帧数守恒（B 帧关闭：AU 数 == 输入帧数）
        let total: usize = parsed.gops.iter().map(|g| g.frame_count()).sum();
        assert_eq!(total, 25);

        // GOP 对齐：25 帧 / GOP 10 -> 3 个 GOP（10 + 10 + 5）
        assert_eq!(parsed.gops.len(), 3, "GOP 数应 = ceil(25/10)");
        assert_eq!(parsed.gops[0].frame_count(), 10);
        assert_eq!(parsed.gops[1].frame_count(), 10);
        assert_eq!(parsed.gops[2].frame_count(), 5);

        // 每个 GOP 首帧是关键帧
        for (gi, g) in parsed.gops.iter().enumerate() {
            assert!(g.aus[0].keyframe, "GOP {gi} 首帧必须是关键帧");
        }

        // extradata 含 VPS/SPS/PPS（长度前缀 NAL）
        assert!(!parsed.extradata.is_empty());

        // 压缩有效性
        let es_size: usize = parsed.gop_payloads.iter().map(|p| p.len()).sum();
        let raw_size: usize = frames.iter().map(|f| f.len()).sum();
        assert!(
            es_size < raw_size / 2,
            "压缩后 {es_size} 应显著小于原始 {raw_size}"
        );
    }

    #[test]
    fn frame_size_validation() {
        if !ffmpeg_available() {
            eprintln!("跳过：ffmpeg 不可用");
            return;
        }
        let mut enc = VideoEncoder::spawn(
            64,
            48,
            10,
            &VideoInput::Raw {
                pix_fmt: "yuv420p".into(),
            },
            &EncodeParams::default(),
        )
        .unwrap();
        let bad = vec![0u8; 100]; // 错误尺寸
        assert!(enc.push_frame(&bad).is_err());
        let result = enc.finish();
        match result {
            Ok((parsed, _)) => {
                let total: usize = parsed.gops.iter().map(|g| g.frame_count()).sum();
                assert_eq!(total, 0);
            }
            Err(EncoderError::Video(VideoError::MissingParameterSets)) => {}
            Err(EncoderError::FfmpegFailed(_)) => {}
            Err(other) => panic!("意外的错误：{other}"),
        }
    }

    #[test]
    fn uyvy_input_transcode() {
        if !ffmpeg_available() {
            eprintln!("跳过：ffmpeg 不可用");
            return;
        }
        // UYVY 输入（车载相机常见的打包格式）：128x96 = 128*96*2 = 24576 字节/帧
        let width = 128u32;
        let height = 96u32;
        let mut enc = VideoEncoder::spawn(
            width,
            height,
            10,
            &VideoInput::Raw {
                pix_fmt: "uyvy422".into(),
            },
            &EncodeParams {
                gop_frames: 10,
                crf: 28,
                preset: "veryfast".into(),
                ..Default::default()
            },
        )
        .unwrap();
        for i in 0..12 {
            // UYVY：Y/U/V 交织
            let mut frame = vec![0u8; (width * height * 2) as usize];
            for (j, b) in frame.iter_mut().enumerate() {
                *b = match j % 4 {
                    0 | 2 => ((i * 7 + j) % 256) as u8, // U/Y 位置的 Y 分量之一
                    1 => 128,
                    _ => ((i * 13 + j) % 256) as u8,
                };
            }
            enc.push_frame(&frame).unwrap();
        }
        let (parsed, _) = enc.finish().unwrap();
        let total: usize = parsed.gops.iter().map(|g| g.frame_count()).sum();
        assert_eq!(total, 12);
        assert_eq!(parsed.gops.len(), 2); // ceil(12/10)
    }
}
