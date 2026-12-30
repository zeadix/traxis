//! xv-rosmsg：ROS1/ROS2 消息定义解析 + 表驱动解码。
//!
//! 设计目标：**不为每个消息类型生成代码**，而是解析 `.msg` 得到字段布局表，
//! 运行时按表解码。这样任意 ROS 消息（含用户自定义）都能解，无需预置类型库。
//!
//! 支持两种线格式：
//! - `Wire::Cdr`（ROS2，含封装头与 4/8 字节对齐）
//! - `Wire::Ros1`（ROS1 bag 序列化，无对齐）

pub mod bag;
pub mod chunk;
#[cfg(feature = "sqlite")]
pub mod db3;
pub mod decode;
pub mod message;
pub mod msg;

pub use bag::{BagConnection, BagReader, BagRecord};
pub use chunk::{decompress, parse_chunk, Compression};
#[cfg(feature = "sqlite")]
pub use db3::{Db3Message, Db3MessageDefinition, Db3Reader, Db3Topic};
pub use decode::{Decoder, Wire};
pub use message::{
    decode_message, parse_ros_definition, path_number, value_number, wire_of, Definition,
};
pub use msg::{
    parse_msg, parse_msg_in, short_name, ArraySpec, Dialect, Field, FieldType, MessageDef, Prim,
    TypeRegistry,
};

#[cfg(not(target_arch = "wasm32"))]
mod idl;
#[cfg(not(target_arch = "wasm32"))]
mod xcdr;
#[cfg(not(target_arch = "wasm32"))]
pub use idl::IdlDecoder;
