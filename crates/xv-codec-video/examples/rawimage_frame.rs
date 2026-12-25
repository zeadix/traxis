//! 把一段相机画面交给 ffmpeg 编码，看压缩比。
//!
//!     cargo run -p xv-codec-video --example rawimage_frame -- [录制.mcap [通道 id] [最多几帧]]
//!
//! 不给文件时用程序里现算的画面（640x360 yuv420p，一条向右移动的亮带，40 帧），不需要任何录制就能跑。
//! 给了 MCAP 就读它的消息：不给通道 id 时取第一条解得出来的 RawImage 消息所在的通道，
//! 给了就只读那个通道。需要 PATH 上有 ffmpeg。

use std::path::Path;
use xv_codec_video::encoder::{EncodeParams, VideoEncoder, VideoInput};
use xv_codec_video::RawImage;

const WIDTH: u32 = 640;
const HEIGHT: u32 = 360;

fn main() {
    let mut args = std::env::args().skip(1);
    let frames: Vec<RawImage> = match args.next() {
        Some(path) => {
            let channel: u16 = args.next().and_then(|s| s.parse().ok()).unwrap_or(0);
            let max: usize = args.next().and_then(|s| s.parse().ok()).unwrap_or(40);
            read_from_mcap(Path::new(&path), channel, max)
        }
        None => moving_band_frames(40),
    };
    let first = &frames[0];
    let raw_bytes: usize = frames.iter().map(|f| f.data.len()).sum();
    eprintln!(
        "{} 帧 {}x{} {}，原始 {} 字节",
        frames.len(),
        first.width,
        first.height,
        first.encoding,
        raw_bytes
    );

    let pix_fmt = first.ffmpeg_pix_fmt().unwrap();
    let params = EncodeParams {
        gop_frames: 20,
        crf: 24,
        preset: "medium".into(),
        ..Default::default()
    };
    let input = VideoInput::Raw {
        pix_fmt: pix_fmt.into(),
    };
    let mut enc = VideoEncoder::spawn(first.width, first.height, 10, &input, &params).unwrap();
    for f in &frames {
        enc.push_frame(&f.data).unwrap();
    }
    let (parsed, _) = enc.finish().unwrap();
    let encoded: usize = parsed.gop_payloads.iter().map(|p| p.len()).sum();
    eprintln!(
        "CRF 24 编码后 {} 字节（{:.1}x），{} 个图像组",
        encoded,
        raw_bytes as f64 / encoded as f64,
        parsed.gop_payloads.len()
    );
}

/// 现算的画面：横向渐变的底，上面一条随帧号向右移动的亮带。
fn moving_band_frames(count: usize) -> Vec<RawImage> {
    let (w, h) = (WIDTH as usize, HEIGHT as usize);
    (0..count)
        .map(|i| {
            let mut data = vec![0u8; w * h * 3 / 2];
            let (y, uv) = data.split_at_mut(w * h);
            for row in 0..h {
                for col in 0..w {
                    let band = (col as i32 - i as i32 * 8).rem_euclid(w as i32) < 48;
                    let bright = 128 + (row % 256) as i32 / 4;
                    y[row * w + col] = if band && (100..260).contains(&row) {
                        235
                    } else {
                        bright.clamp(16, 235) as u8
                    };
                }
            }
            uv.fill(128);
            RawImage {
                width: WIDTH,
                height: HEIGHT,
                encoding: "yuv420p".into(),
                step: WIDTH,
                data,
            }
        })
        .collect()
}

/// 读 MCAP 里一条 RawImage 通道开头的若干帧。`channel` 为 0 表示第一条解得出来的消息所在的通道。
fn read_from_mcap(path: &Path, channel: u16, max: usize) -> Vec<RawImage> {
    let mut out: Vec<RawImage> = Vec::new();
    let mut found: Option<u16> = if channel == 0 { None } else { Some(channel) };
    for m in xv_mcap::MessageStream::open(path).unwrap() {
        let m = m.unwrap();
        if let Some(id) = found {
            if m.channel_id != id {
                continue;
            }
        }
        match RawImage::parse(&m.data) {
            Ok(img) => {
                found = Some(m.channel_id);
                out.push(img);
            }
            Err(e) => {
                if channel != 0 {
                    panic!("通道 {channel} 的消息不是能解的 RawImage：{e:?}");
                }
            }
        }
        if out.len() >= max {
            break;
        }
    }
    let id = found.unwrap_or_else(|| panic!("{} 里没有解得出来的 RawImage 消息", path.display()));
    eprintln!("通道 {id}：读到 {} 帧", out.len());
    out
}
