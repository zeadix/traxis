//! 开发用「长录制尺子」：把一个短视频样本包在索引层重复 N 份，合成长度 ×N 的视频包。
//!
//! ```text
//! cargo run -p xv-format --example synth_long -- <样本包目录> <输出目录> <重复次数>
//! ```
//!
//! 做的是索引级复制：视频轨的块 / GOP / 帧条目按时间平移后复制 N 份，每一份引用自己的 pack
//! 路径；pack 文件用硬链接指向同一份物理数据（跨文件系统时退化为复制）。于是逻辑时长是
//! N 倍、磁盘占用只有一份——而对读取方来说每个副本都是独立的 pack（各自占内存、各自走缓存），
//! 正好用来量「长时间播放的内存增长」和「GOP 数变大后的查找开销」。
//!
//! 只保留视频轨（这是视频回放的尺子）；非视频轨、字典都不带。manifest 只含打开所需的
//! 最小字段（读取方只用它的 channels）。
use std::path::{Path, PathBuf};

use xv_format::index::PackageIndex;
use xv_format::TrackKind;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.len() != 3 {
        eprintln!("用法：cargo run -p xv-format --example synth_long -- <样本包目录> <输出目录> <重复次数>");
        std::process::exit(2);
    }
    let src = PathBuf::from(&args[0]);
    let out = PathBuf::from(&args[1]);
    let repeat: u64 = args[2]
        .parse()
        .unwrap_or_else(|_| panic!("重复次数须为正整数：{}", args[2]));
    assert!(repeat >= 1, "重复次数至少为 1");

    let index_bytes = std::fs::read(src.join("index.bin")).expect("读样本 index.bin");
    let idx = PackageIndex::decode(&index_bytes).expect("样本 index.bin 解码失败");
    let dur = idx
        .end_time_ns
        .checked_sub(idx.start_time_ns)
        .filter(|d| *d > 0)
        .expect("样本时长为 0，无法重复");
    let video: Vec<_> = idx
        .tracks
        .iter()
        .filter(|t| matches!(t.kind, TrackKind::Video | TrackKind::Image))
        .collect();
    assert!(!video.is_empty(), "样本里没有视频轨");

    std::fs::create_dir_all(out.join("tracks")).expect("建输出目录");
    let mut new = PackageIndex {
        source_file_size: idx.source_file_size,
        start_time_ns: idx.start_time_ns,
        end_time_ns: idx.start_time_ns + dur * repeat,
        ..Default::default()
    };

    for t in &video {
        assert_eq!(t.dict_id, 0, "视频轨带字典，本工具不处理");
        // 这条轨用到的全部源 pack（块表与 GOP 表里出现过的）
        let blocks = &idx.blocks[t.block_first as usize..(t.block_first + t.block_count) as usize];
        let gops = &idx.gops[t.gop_first as usize..(t.gop_first + t.gop_count) as usize];
        let mut src_packs: Vec<u64> = blocks.iter().map(|b| b.pack_path_id).collect();
        src_packs.extend(gops.iter().map(|g| g.pack_path_id));
        src_packs.sort_unstable();
        src_packs.dedup();
        // (源 pack 下标, 副本序号) -> 新文件路径表下标（要加上前面各轨已压入的路径数）
        let base = new.file_paths.len() as u64;
        let path_of = |src_id: u64, rep: u64| -> u64 {
            let k = src_packs
                .iter()
                .position(|p| *p == src_id)
                .expect("pack 不属于本轨") as u64;
            base + (k * repeat + rep) as u64
        };
        for pid in &src_packs {
            for rep in 0..repeat {
                let rel = &idx.file_paths[*pid as usize];
                let stem = Path::new(rel)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("pack");
                let name = format!("tracks/{stem}-r{rep:04}.bin");
                let dst = out.join(&name);
                if dst.exists() {
                    std::fs::remove_file(&dst).expect("删除旧 pack");
                }
                if std::fs::hard_link(src.join(rel), &dst).is_err() {
                    std::fs::copy(src.join(rel), &dst).expect("硬链接失败后复制也失败");
                }
                new.file_paths.push(name);
            }
        }

        let block_first = new.blocks.len() as u32;
        let gop_first = new.gops.len() as u32;
        let frame_first = new.frames.len() as u64;
        for rep in 0..repeat {
            let shift = dur * rep;
            for b in blocks {
                let mut b = b.clone();
                b.start_time_ns += shift;
                b.end_time_ns += shift;
                b.pack_path_id = path_of(b.pack_path_id, rep);
                new.blocks.push(b);
            }
            for (gi, g) in gops.iter().enumerate() {
                let mut g = g.clone();
                g.start_pts_ns += shift;
                g.pack_path_id = path_of(g.pack_path_id, rep);
                for f in &idx.frames[idx.gop_frame_range(t.gop_first as usize + gi)] {
                    let mut f = f.clone();
                    f.pts_ns += shift;
                    f.dts_ns += shift;
                    new.frames.push(f);
                }
                new.gops.push(g);
            }
        }
        new.tracks.push(xv_format::index::TrackRecord {
            track_id: t.track_id,
            kind: t.kind,
            channel_ids: t.channel_ids.clone(),
            block_first,
            block_count: (new.blocks.len() as u32 - block_first),
            gop_first,
            gop_count: new.gops.len() as u32 - gop_first,
            frame_first,
            frame_count: new.frames.len() as u64 - frame_first,
            block_target_ms: t.block_target_ms,
            declared_bitrate: t.declared_bitrate,
            gop_ns: t.gop_ns,
            codec: t.codec.clone(),
            codec_config: t.codec_config.clone(),
            extradata: t.extradata.clone(),
            dict_id: 0,
        });
    }

    // 通道：只留视频轨的；schema：只留这些通道引用到的（两者在源索引里都已升序）
    let track_ids: Vec<u32> = new.tracks.iter().map(|t| t.track_id).collect();
    new.channels = idx
        .channels
        .iter()
        .filter(|c| track_ids.contains(&c.track_id))
        .cloned()
        .collect();
    let schema_ids: Vec<u16> = new
        .channels
        .iter()
        .map(|c| c.schema_id)
        .filter(|s| *s != 0)
        .collect();
    new.schemas = idx
        .schemas
        .iter()
        .filter(|s| schema_ids.contains(&s.schema_id))
        .cloned()
        .collect();

    let encoded = new.encode().expect("索引编码失败");
    // 自检：编出来的能原样解回去
    assert_eq!(PackageIndex::decode(&encoded).expect("回读失败"), new);
    std::fs::write(out.join("index.bin"), &encoded).expect("写 index.bin");

    let manifest = format!(
        "{{\"format_version\":2,\"generator_version\":\"xv-format synth_long ×{repeat}（开发用长录制尺子）\",\
         \"source\":{{\"file_size\":\"0\",\"fast_hash\":\"\",\"full_sha256\":\"\"}},\
         \"index\":{{\"path\":\"index.bin\",\"size\":\"{}\",\"sha256\":\"\"}},\
         \"time\":{{\"start_ns\":\"{}\",\"end_ns\":\"{}\"}},\
         \"tracks\":[],\"channels\":[]}}\n",
        encoded.len(),
        new.start_time_ns,
        new.end_time_ns
    );
    std::fs::write(out.join("manifest.json"), manifest).expect("写 manifest.json");
    std::fs::write(out.join(".build-complete"), "ok").expect("写 .build-complete");

    let on_disk: u64 = src_packs_of(&idx, &video)
        .iter()
        .map(|p| std::fs::metadata(src.join(p)).map(|m| m.len()).unwrap_or(0))
        .sum();
    println!(
        "合成完成：{} 条视频轨 × {} 份 = 时长 {:.1} 分钟；GOP {} / 帧 {} / 块 {}；索引 {:.1} MB；pack 路径 {} 个（磁盘实际占用 {:.1} MB）",
        new.tracks.len(),
        repeat,
        (new.end_time_ns - new.start_time_ns) as f64 / 6e10,
        new.gops.len(),
        new.frames.len(),
        new.blocks.len(),
        encoded.len() as f64 / 1e6,
        new.file_paths.len(),
        on_disk as f64 / 1e6
    );
}

/// 视频轨实际用到的源 pack 相对路径（去重）。
fn src_packs_of(idx: &PackageIndex, video: &[&xv_format::index::TrackRecord]) -> Vec<String> {
    let mut ids: Vec<u64> = Vec::new();
    for t in video {
        ids.extend(
            idx.blocks[t.block_first as usize..(t.block_first + t.block_count) as usize]
                .iter()
                .map(|b| b.pack_path_id),
        );
        ids.extend(
            idx.gops[t.gop_first as usize..(t.gop_first + t.gop_count) as usize]
                .iter()
                .map(|g| g.pack_path_id),
        );
    }
    ids.sort_unstable();
    ids.dedup();
    ids.iter()
        .map(|p| idx.file_paths[*p as usize].clone())
        .collect()
}
