//! xv-codec-video：视频转码支撑（M2）。
//!
//! - `pb`：极简 protobuf wire 扫描（无 schema 依赖）；
//! - `rawimage`：foxglove.RawImage 解析（宽高/编码/step/data，真实字段布局经语料逆向）；
//! - `sensor_image`：sensor_msgs/Image 与 CompressedImage 解析（ROS 2 CDR / ROS 1），产出同一个 RawImage；
//! - `nal`：Annex-B 扫描、AU 组装、GOP 切分（以实际 IDR 为准）、长度前缀重打包；
//! - `encoder`：ffmpeg 子进程封装（rawvideo 进 -> 裸 ES 出，B 帧关闭保证
//!   AU 序 == 显示序 == 输入序）。

pub mod encoder;
pub mod nal;
pub mod pb;
pub mod rawimage;
pub mod sensor_image;

pub use nal::{parse_annexb, AccessUnit, Codec, Gop, ParsedStream, VideoError};
pub use rawimage::{RawImage, RawImageError};

pub const CRATE_VERSION: &str = env!("CARGO_PKG_VERSION");
