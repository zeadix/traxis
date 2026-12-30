//! xvdata 命令行工具。
//!
//! 命令一览、帮助、补全与错误的种类在 cli.rs（那张表是唯一来源）；校验与一致性向量在库部分
//! （src/lib.rs）。退出码：成功 0；用法错误 2；数据错误 1。

mod cli;
mod cloud_preview;
mod cloud_text;
mod ext;
mod maintenance;
mod redaction;
mod redaction_binary;

use cli::{CliError, Handled};
use std::path::Path;
use std::process::ExitCode;
use xv_cli::{conformance, validate};
use xv_convert::{convert_mcap_to_xvp, ConvertOptions, Shell};

/// 数据错误（退出码 1）：命令行没问题，是数据或环境的问题。
macro_rules! data {
    ($($arg:tt)*) => {
        CliError::data(format!($($arg)*))
    };
}

const EXIT_DATA: u8 = 1;
const EXIT_USAGE: u8 = 2;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args_os()
        .skip(1)
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    if args.first().is_some_and(|arg| arg == "__cloud-poster") {
        return match cloud_preview::run(&args[1..]) {
            Ok(()) => ExitCode::SUCCESS,
            Err(_) => ExitCode::from(EXIT_DATA),
        };
    }
    if args.first().is_some_and(|arg| arg == "__cloud-text") {
        return match cloud_text::run(&args[1..]) {
            Ok(()) => ExitCode::SUCCESS,
            Err(_) => ExitCode::from(EXIT_DATA),
        };
    }
    // 补全的内部入口：xvdata __complete <命令名之后、当前词之前的各个词…>
    if args.first().map(String::as_str) == Some("__complete") {
        let words: Vec<&str> = args[1..].iter().map(String::as_str).collect();
        for c in cli::candidates(&words) {
            println!("{c}");
        }
        return ExitCode::SUCCESS;
    }
    // 文档站的入口：xvdata __commands 把命令表打成一行 JSON（不进帮助）
    if args.first().map(String::as_str) == Some("__commands") {
        println!("{}", cli::table_json());
        return ExitCode::SUCCESS;
    }
    let cmd = match cli::entry(&args) {
        Ok(cmd) => cmd,
        Err(Handled::Print(text)) => {
            println!("{text}");
            return ExitCode::SUCCESS;
        }
        Err(Handled::Usage(text)) => {
            eprintln!("xvdata: {text}");
            return ExitCode::from(EXIT_USAGE);
        }
    };
    match run(cmd.name, &args[1..]) {
        Ok(msg) => {
            if !msg.is_empty() {
                println!("{msg}");
            }
            ExitCode::SUCCESS
        }
        Err(CliError::Usage(msg)) => {
            eprintln!("xvdata: {msg}");
            eprintln!("运行 `xvdata {} --help` 看用法。", cmd.name);
            ExitCode::from(EXIT_USAGE)
        }
        Err(CliError::Data(msg)) => {
            eprintln!("xvdata: {msg}");
            ExitCode::from(EXIT_DATA)
        }
    }
}

fn run(name: &str, args: &[String]) -> Result<String, CliError> {
    match name {
        "convert" => cmd_convert(args),
        "bundle" => {
            let [src, flag, dest] = args else {
                return Err(CliError::usage("bundle <pkg-dir> -o <file.xvp>"));
            };
            if !matches!(flag.as_str(), "-o" | "--output") {
                return Err(CliError::usage("缺少 -o 输出路径"));
            }
            let src = Path::new(src);
            let verified = validate::validate_dir(src)?;
            if !verified.errors.is_empty() || verified.crc_checked != verified.blocks {
                return Err(data!("源包校验失败：{:?}", verified.errors));
            }
            xv_convert::write_bundle(src, Path::new(dest)).map_err(|e| data!("封装失败：{e}"))?;
            Ok(format!("已封装：{dest}"))
        }
        "convert-batch" => cmd_convert_batch(args),
        "inspect" => cmd_inspect(args),
        "export" => cmd_export(args),
        "export-mcap" => cmd_export_mcap(args),
        "mcp" => cmd_mcp(args),
        "serve" => cmd_serve(args),
        "precompress" => cmd_precompress(args),
        "sidecar" => cmd_sidecar(args),
        "verify" | "validate" => cmd_validate(args),
        "repair" => maintenance::repair(args),
        "benchmark" => maintenance::benchmark(args),
        "completion" => cmd_completion(args),
        "ext" => cmd_ext(args),
        other => unreachable!("entry 只放行 COMMANDS 里的命令：{other}"),
    }
}

/// `xvdata ext <pack|validate|list|install|remove> …`：打包与校验在本机完成；
/// list / install 可以对着一份静态注册表（本机路径或 http(s) 地址），装进扩展目录并维护目录里的 index.json。
fn cmd_ext(args: &[String]) -> Result<String, CliError> {
    let sub = args.first().ok_or_else(|| {
        CliError::usage("缺少子命令（pack | validate | list | install | remove）")
    })?;
    let mut positional: Vec<String> = Vec::new();
    let mut output: Option<String> = None;
    let mut registry: Option<String> = None;
    let mut dir: Option<String> = None;
    let mut sha: Option<String> = None;
    let mut i = 1;
    while i < args.len() {
        let take = |i: usize, what: &str| -> Result<String, CliError> {
            args.get(i + 1)
                .cloned()
                .ok_or_else(|| CliError::usage(format!("{what} 后面要跟一个值")))
        };
        match args[i].as_str() {
            "-o" | "--output" => {
                output = Some(take(i, "--output")?);
                i += 2;
            }
            "--registry" => {
                registry = Some(take(i, "--registry")?);
                i += 2;
            }
            "--dir" => {
                dir = Some(take(i, "--dir")?);
                i += 2;
            }
            "--sha256" => {
                sha = Some(take(i, "--sha256")?);
                i += 2;
            }
            a if a.starts_with('-') => {
                return Err(CliError::usage(format!("ext 不认识选项 {a}")));
            }
            a => {
                positional.push(a.to_string());
                i += 1;
            }
        }
    }
    let dir_path = || match &dir {
        Some(d) => PathBuf::from(d),
        None => ext::default_dir(),
    };
    match sub.as_str() {
        "pack" => {
            let src = positional
                .first()
                .ok_or_else(|| CliError::usage("pack 要给一个目录（里面有 manifest.json）"))?;
            let src_path = Path::new(src);
            let out = match &output {
                Some(o) => PathBuf::from(o),
                // 默认 <名字>-<版本>.xvext，落在当前目录（与安装目录里的文件名是同一个约定）
                None => {
                    let (name, version) =
                        ext::peek_name_version(src_path).map_err(CliError::Data)?;
                    PathBuf::from(format!("{name}-{version}.xvext"))
                }
            };
            let r = ext::pack(src_path, &out).map_err(CliError::Data)?;
            let file_name = r
                .out
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            Ok(format!(
                "打包完成：{} {}，{} 个条目，{:.1} KB → {}\nsha256：{}\n注册表条目：{{ \"name\": \"{}\", \"version\": \"{}\", \"url\": \"<地址>/{}\", \"sha256\": \"{}\" }}",
                r.name,
                r.version,
                r.entries,
                r.bytes as f64 / 1024.0,
                r.out.display(),
                r.sha256,
                r.name,
                r.version,
                file_name,
                r.sha256
            ))
        }
        "validate" => {
            let file = positional
                .first()
                .ok_or_else(|| CliError::usage("validate 要给一个 .xvext 文件"))?;
            let bytes = std::fs::read(file).map_err(|e| data!("读取失败 {file}：{e}"))?;
            let (info, entry_len) = ext::validate(&bytes).map_err(CliError::Data)?;
            Ok(format!(
                "OK {}\n{}",
                file,
                ext::describe(&info, entry_len, &ext::sha256_hex(&bytes))
            ))
        }
        "list" => {
            let mut out = String::new();
            if let Some(reg) = &registry {
                let entries = ext::read_registry(reg).map_err(CliError::Data)?;
                let have = ext::installed(&dir_path()).map_err(CliError::Data)?;
                for e in &entries {
                    let name = e.get("name").and_then(|v| v.as_str()).unwrap_or("");
                    let version = e.get("version").and_then(|v| v.as_str()).unwrap_or("?");
                    let title = e.get("title").and_then(|v| v.as_str()).unwrap_or("");
                    let mark = match have.get(name) {
                        Some((v, _, _)) if v == version => "  已安装",
                        Some(_) => "  已安装另一个版本",
                        None => "",
                    };
                    out.push_str(&format!("{} {}  {}{}\n", name, version, title, mark));
                }
                if entries.is_empty() {
                    out.push_str("注册表是空的\n");
                }
            } else {
                let have = ext::installed(&dir_path()).map_err(CliError::Data)?;
                for (name, (version, _, info)) in &have {
                    out.push_str(&format!(
                        "{} {}  {}（{}）\n",
                        name,
                        version,
                        info.title(),
                        if info.permissions.is_empty() {
                            "无".to_string()
                        } else {
                            info.permissions.join("、")
                        }
                    ));
                }
                if have.is_empty() {
                    out.push_str(&format!(
                        "{} 里没有扩展（--registry <url> 看注册表里有什么）\n",
                        dir_path().display()
                    ));
                }
            }
            Ok(out.trim_end().to_string())
        }
        "install" => {
            let target = positional
                .first()
                .ok_or_else(|| CliError::usage("install 要给扩展名、.xvext 的地址或本地文件"))?;
            let (bytes, expect, _from) =
                ext::fetch_for_install(target, registry.as_deref(), sha.as_deref())
                    .map_err(CliError::Data)?;
            let r = ext::install_bytes(&dir_path(), &bytes, expect.as_deref())
                .map_err(CliError::Data)?;
            let mut msg = format!("已安装 {} {} → {}", r.name, r.version, r.file.display());
            if r.replaced {
                msg.push_str("（替换了旧版本）");
            }
            Ok(msg)
        }
        "remove" => {
            let name = positional
                .first()
                .ok_or_else(|| CliError::usage("remove 要给扩展名"))?;
            ext::remove(&dir_path(), name).map_err(CliError::Data)
        }
        other => Err(CliError::usage(format!(
            "ext 不认识子命令 {other}（pack | validate | list | install | remove）"
        ))),
    }
}

fn cmd_completion(args: &[String]) -> Result<String, CliError> {
    let shell = args
        .first()
        .ok_or_else(|| CliError::usage("要指定 shell：bash | zsh | fish | powershell"))?;
    cli::completion_script(shell)
        .map(str::to_string)
        .ok_or_else(|| {
            CliError::usage(format!(
                "不认识的 shell：{shell}（bash | zsh | fish | powershell）"
            ))
        })
}

/// 校验包完整性。`--conformance <目录>` 不校验单个包，改为跑目录里的格式一致性向量（R2）。
fn cmd_validate(args: &[String]) -> Result<String, CliError> {
    if args.first().map(String::as_str) == Some("--conformance") {
        let dir = args
            .get(1)
            .ok_or_else(|| CliError::usage("validate --conformance 后面要跟放向量的目录"))?;
        let report = conformance::run(std::path::Path::new(dir))?;
        // 逐项结果走标准输出；没过的那几项连原因一起列在结论后面
        let mut failed = Vec::new();
        for r in &report.results {
            if r.pass {
                println!("ok   {}", r.id);
            } else {
                println!("FAIL {}", r.id);
                failed.push(format!("{}：{}", r.id, r.detail));
            }
        }
        return if report.failures() == 0 {
            Ok(report.summary())
        } else {
            Err(data!("{}\n{}", report.summary(), failed.join("\n")))
        };
    }
    let path = args
        .first()
        .ok_or_else(|| CliError::usage("缺包路径（目录或 .xvp bundle）"))?;
    let source = match &args[1..] {
        [] => None,
        [flag, value] if flag == "--source" => Some(Path::new(value)),
        _ => {
            return Err(CliError::usage(
                "validate <pkg-dir|pkg.xvp> [--source recording]",
            ))
        }
    };
    let report = validate::validate_path(Path::new(path), source)?;
    for w in &report.warnings {
        println!("WARN {w}");
    }
    if !report.errors.is_empty() || report.blocks != report.crc_checked {
        for e in &report.errors {
            println!("ERR {e}");
        }
        return Err(data!(
            "校验失败：{} 个错误（{} 轨 / {} 通道 / {} 块，CRC 校验 {}）",
            report.errors.len(),
            report.tracks,
            report.channels,
            report.blocks,
            report.crc_checked
        ));
    }
    Ok(format!(
        "OK 包完整：{} 轨 / {} 通道 / {} 块（CRC 校验 {}，{} 警告）",
        report.tracks,
        report.channels,
        report.blocks,
        report.crc_checked,
        report.warnings.len()
    ))
}

/// 批量转换认的文件：扩展名是 .mcap / .bag / .db3 之一（不分大小写）。
fn is_recording_file(path: &std::path::Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "mcap" | "bag" | "db3"))
}

/// 视频相关的命令行参数（`convert` 与 `convert-batch` 共用，N6）：一个档位，加显式覆盖。
///
/// 档位 `--profile archival|standard|bandwidth|tiny`（默认 standard）给出一组默认编码参数；
/// `--codec` / `--crf` / `--preset` / `--max-width` 显式给了的以显式值为准（`--max-width 0` = 不限，
/// 用来去掉档位自带的上限）。
#[derive(Default)]
struct VideoArgs {
    // Lossless block compression is independent of optional camera transcoding.
    compression: Option<i32>,
    enabled: bool,
    profile: xv_convert::VideoProfile,
    codec: Option<String>,
    crf: Option<u32>,
    preset: Option<String>,
    max_width: Option<u32>,
    gop_seconds: Option<f64>,
    jpeg_policy: Option<xv_convert::JpegPolicy>,
}

impl VideoArgs {
    fn recognizes(flag: &str) -> bool {
        matches!(
            flag,
            "--video"
                | "--compression"
                | "--profile"
                | "--codec"
                | "--video-codec"
                | "--crf"
                | "--preset"
                | "--max-width"
                | "--gop"
                | "--jpeg-policy"
                | "--ffmpeg"
        )
    }

    /// 从 `args[i]` 起解析一个视频参数，返回消耗的参数个数。
    fn take(&mut self, args: &[String], i: usize) -> Result<usize, String> {
        let value = |what: &str| {
            args.get(i + 1)
                .cloned()
                .ok_or_else(|| format!("{what} 需要值"))
        };
        let (flag, n) = (args[i].as_str(), if args[i] == "--video" { 1 } else { 2 });
        match flag {
            "--video" => self.enabled = true,
            // 安装包不捆绑 ffmpeg：路径由用户给（环境变量 XV_FFMPEG 也行），编码器统一从那一个入口取
            "--ffmpeg" => xv_convert::set_ffmpeg_program(value("--ffmpeg")?),
            "--compression" => {
                self.compression = match value("--compression")?.as_str() {
                    "fast" => Some(1),
                    "balanced" => None,
                    "compact" => Some(14),
                    _ => return Err("--compression 取值 fast|balanced|compact".into()),
                };
            }
            "--profile" => {
                self.profile = xv_convert::VideoProfile::parse(&value("--profile")?)
                    .ok_or("--profile 取值 archival|standard|bandwidth|tiny")?;
            }
            "--codec" | "--video-codec" => {
                let v = value(flag)?;
                if v != "hevc" && v != "avc" && v != "h264" {
                    return Err(format!("{flag} 取值 hevc|avc，得到 {v:?}"));
                }
                self.codec = Some(v);
            }
            "--crf" => {
                self.crf = Some(
                    value("--crf")?
                        .parse()
                        .map_err(|_| "--crf 需要数值（0 无损，越小越清晰）")?,
                );
            }
            "--preset" => self.preset = Some(value("--preset")?),
            "--max-width" => {
                let w = value("--max-width")?
                    .parse::<u32>()
                    .map_err(|_| "--max-width 需要数值（像素；0 = 不限）")?;
                if w == 1 {
                    return Err("--max-width 取 0（不限）或不小于 2 的像素数".into());
                }
                self.max_width = Some(w);
            }
            "--gop" => {
                self.gop_seconds = Some(
                    value("--gop")?
                        .parse()
                        .map_err(|_| "--gop 需要数字（秒）")?,
                );
            }
            "--jpeg-policy" => {
                self.jpeg_policy = Some(
                    xv_convert::JpegPolicy::parse(&value("--jpeg-policy")?)
                        .ok_or("--jpeg-policy 取值 keep|transcode")?,
                );
            }
            _ => unreachable!("recognizes 放行过的参数"),
        }
        Ok(n)
    }

    /// 生效的最大宽度：显式给的优先（0 = 不限），没给用档位的。
    fn effective_max_width(&self) -> Option<u32> {
        match self.max_width {
            Some(0) => None,
            explicit => explicit.or(self.profile.defaults().3),
        }
    }

    /// 档位默认值 + 显式覆盖 → ConvertOptions 的视频部分。
    fn options(&self) -> xv_convert::ConvertOptions {
        let (codec, crf, preset, _) = self.profile.defaults();
        let mut opts = xv_convert::ConvertOptions {
            video_enabled: self.enabled,
            video_codec: self.codec.as_deref().unwrap_or(codec).into(),
            video_crf: self.crf.unwrap_or(crf),
            video_preset: self.preset.as_deref().unwrap_or(preset).into(),
            video_max_width: self.effective_max_width(),
            video_gop_seconds: self.gop_seconds.unwrap_or(2.0),
            jpeg_policy: self.jpeg_policy.unwrap_or_default(),
            ..Default::default()
        };
        if let Some(level) = self.compression {
            opts.zstd_level_state = level;
            opts.zstd_level_midrate = level;
        }
        opts
    }

    /// 摘要里的一行：档位与实际生效的参数。
    fn describe(&self) -> String {
        let (codec, crf, preset, _) = self.profile.defaults();
        format!(
            "{}（{}，CRF {}，preset {}，最大宽度 {}）",
            self.profile.as_str(),
            self.codec.as_deref().unwrap_or(codec),
            self.crf.unwrap_or(crf),
            self.preset.as_deref().unwrap_or(preset),
            self.effective_max_width()
                .map(|w| w.to_string())
                .unwrap_or_else(|| "不限".into())
        )
    }
}

/// 批量转换：输入目录下的录制（.mcap / .bag / .db3）→ 输出目录同名 .xvp（多线程，已完成包跳过）。
/// 与单文件转换、桌面批量面板认同样的三种格式；只看目录这一层，不往下递归。
fn cmd_convert_batch(args: &[String]) -> Result<String, CliError> {
    let mut in_dir: Option<String> = None;
    let mut out_dir: Option<String> = None;
    let mut jobs = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    let mut force = false;
    let mut video = VideoArgs::default();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-o" | "--output" => {
                out_dir = Some(
                    args.get(i + 1)
                        .ok_or_else(|| CliError::usage("--output 需要值"))?
                        .clone(),
                );
                i += 2;
            }
            "--jobs" => {
                jobs = args
                    .get(i + 1)
                    .ok_or_else(|| CliError::usage("--jobs 需要值"))?
                    .parse()
                    .map_err(|_| CliError::usage("--jobs 需要正整数"))?;
                i += 2;
            }
            "--force" => {
                force = true;
                i += 1;
            }
            _ if VideoArgs::recognizes(&args[i]) => {
                i += video.take(args, i).map_err(CliError::usage)?;
            }
            other => {
                if in_dir.is_none() {
                    in_dir = Some(other.to_string());
                } else {
                    return Err(CliError::usage(format!("多余参数：{other}")));
                }
                i += 1;
            }
        }
    }
    let in_dir = in_dir.ok_or_else(|| CliError::usage("缺少输入目录"))?;
    let out_dir = out_dir.ok_or_else(|| CliError::usage("缺少 -o 输出目录"))?;
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("创建输出目录失败：{e}"))?;
    let mut inputs: Vec<std::path::PathBuf> = std::fs::read_dir(&in_dir)
        .map_err(|e| format!("读取输入目录失败：{e}"))?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.is_file() && is_recording_file(p))
        .collect();
    inputs.sort();
    if inputs.is_empty() {
        return Err(data!("输入目录里没有录制（.mcap / .bag / .db3）：{in_dir}"));
    }

    // 确定性输出名：<stem>.xvp 目录
    let tasks: Vec<(std::path::PathBuf, std::path::PathBuf)> = inputs
        .iter()
        .map(|src| {
            let stem = src.file_stem().unwrap().to_string_lossy().into_owned();
            let out = std::path::Path::new(&out_dir).join(format!("{stem}.xvp"));
            (src.clone(), out)
        })
        .collect();

    let mut outputs = std::collections::HashSet::new();
    for (_, out) in &tasks {
        if !outputs.insert(out.to_string_lossy().to_lowercase()) {
            return Err(data!(
                "多个输入文件会写入同一路径，请分别转换：{}",
                out.display()
            ));
        }
    }
    let opts_template = xv_convert::ConvertOptions {
        force,
        ..video.options()
    };
    println!(
        "批量转换 {} 个文件，{} 线程 → {}{}",
        tasks.len(),
        jobs,
        out_dir,
        if video.enabled {
            format!("；视频档位 {}", video.describe())
        } else {
            String::new()
        }
    );
    let jobs = jobs.max(1);
    let failures: Vec<String> = std::thread::scope(|scope| {
        let mut failures: Vec<String> = Vec::new();
        let jobs = jobs.max(1);
        // 分批并发：每批 jobs 个任务，批内并行、批间串行（简单有界并发）
        for chunk in tasks.chunks(jobs) {
            let handles: Vec<_> = chunk
                .iter()
                .map(|(src, out)| {
                    let src = src.clone();
                    let out = out.clone();
                    let opts = opts_template.clone();
                    scope.spawn(move || {
                        if !opts.force && out.join("manifest.json").exists() {
                            let manifest = std::fs::File::open(out.join("manifest.json"))
                                .map_err(|e| e.to_string())?;
                            let manifest: serde_json::Value =
                                serde_json::from_reader(manifest).map_err(|e| e.to_string())?;
                            if !out.join(".build-complete").is_file()
                                || !out.join("index.bin").is_file()
                                || manifest["source"]["recipe"]
                                    != xv_convert::conversion_recipe(&opts)
                                || manifest["source"]["full_sha256"]
                                    != xv_convert::source_sha256(&src).map_err(|e| e.to_string())?
                            {
                                return Err(format!(
                                    "已有包不完整、源文件或选项不一致，请换输出目录：{}",
                                    out.display()
                                ));
                            }
                            println!("跳过（已完成）：{}", out.display());
                            return Ok(());
                        }
                        let t0 = std::time::Instant::now();
                        match xv_convert::convert_mcap_to_xvp(&src, &out, &opts) {
                            Ok(stats) => {
                                println!(
                                    "完成 {}（{} 条消息，{} 字节包，{:.1}s）",
                                    src.display(),
                                    stats.message_count,
                                    stats.package_bytes,
                                    t0.elapsed().as_secs_f64()
                                );
                                Ok(())
                            }
                            Err(e) => Err(format!("{} 失败：{e}", src.display())),
                        }
                    })
                })
                .collect();
            for h in handles {
                match h.join() {
                    Ok(Ok(())) => {}
                    Ok(Err(msg)) => failures.push(msg),
                    Err(_) => failures.push("转换线程异常退出".into()),
                }
            }
        }
        failures
    });
    if failures.is_empty() {
        Ok(format!("批量转换完成：{} 个全部成功", tasks.len()))
    } else {
        Err(data!(
            "批量转换：{}/{} 成功；失败：\n{}",
            tasks.len() - failures.len(),
            tasks.len(),
            failures.join("\n")
        ))
    }
}

fn cmd_convert(args: &[String]) -> Result<String, CliError> {
    let mut input: Option<String> = None;
    let mut output: Option<String> = None;
    let mut shell = Shell::Dir;
    let mut force = false;
    let mut video = VideoArgs::default();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-o" | "--output" => {
                output = Some(
                    args.get(i + 1)
                        .ok_or_else(|| CliError::usage("--output 需要值"))?
                        .clone(),
                );
                i += 2;
            }
            "--format" => {
                shell = match args.get(i + 1).map(String::as_str) {
                    Some("dir") => Shell::Dir,
                    Some("bundle") => Shell::Bundle,
                    Some("both") => Shell::Both,
                    other => {
                        return Err(CliError::usage(format!(
                            "--format 取值 dir|bundle|both，得到 {other:?}"
                        )))
                    }
                };
                i += 2;
            }
            "--force" => {
                force = true;
                i += 1;
            }
            _ if VideoArgs::recognizes(&args[i]) => {
                i += video.take(args, i).map_err(CliError::usage)?;
            }
            s if !s.starts_with('-') && input.is_none() => {
                input = Some(s.to_string());
                i += 1;
            }
            other => return Err(CliError::usage(format!("未知参数：{other}"))),
        }
    }
    let input = input.ok_or_else(|| CliError::usage("缺少输入文件"))?;
    let output = output.ok_or_else(|| CliError::usage("缺少 -o 输出目录"))?;
    let src_path = Path::new(&input).to_path_buf();
    if !src_path.exists() {
        return Err(data!("输入文件不存在：{input}"));
    }
    let opts = ConvertOptions {
        shell,
        force,
        ..video.options()
    };
    let t0 = std::time::Instant::now();
    let result = convert_mcap_to_xvp(&src_path, Path::new(&output), &opts);
    let stats = result.map_err(|e| format!("转换失败：{e}"))?;
    let secs = t0.elapsed().as_secs_f64();
    let src_mb = stats.source_bytes as f64 / 1e6;
    let pkg_mb = stats.package_bytes as f64 / 1e6;
    let ratio = if stats.source_bytes > 0 {
        stats.source_bytes as f64 / stats.package_bytes as f64
    } else {
        0.0
    };
    let video_note = if stats.video_raw_bytes > 0 {
        format!(
            "\n  视频轨：{}MB 原始 -> {}MB {}（{:.1}x），档位 {}",
            stats.video_raw_bytes / 1024 / 1024,
            stats.video_es_bytes / 1024 / 1024,
            match opts.video_codec.as_str() {
                "avc" | "h264" => "AVC",
                _ => "HEVC",
            },
            stats.video_raw_bytes as f64 / stats.video_es_bytes as f64,
            video.describe()
        )
    } else {
        String::new()
    };
    Ok(format!(
        "转换完成（{secs:.1}s）：{} -> {} \n  消息 {}/{}，轨道 {}，块 {}，pack {}\n  体积 {src_mb:.1}MB -> {pkg_mb:.1}MB（{ratio:.1}x）{video_note}",
        input,
        if shell==Shell::Bundle{xv_convert::bundle_path_for(Path::new(&output),shell).display().to_string()}else{output},
        stats.message_count,
        stats.input_message_count,
        stats.track_count,
        stats.block_count,
        stats.pack_count,
    ))
}

fn cmd_inspect(args: &[String]) -> Result<String, CliError> {
    let mut pkg: Option<String> = None;
    let mut json = false;
    let mut verify = false;
    for a in args {
        match a.as_str() {
            "--json" => json = true,
            "--verify" => verify = true,
            s if !s.starts_with('-') => {
                if pkg.is_none() {
                    pkg = Some(s.to_string());
                }
            }
            other => return Err(CliError::usage(format!("未知参数：{other}"))),
        }
    }
    let pkg = pkg.ok_or_else(|| CliError::usage("缺少包路径"))?;
    let path = Path::new(&pkg);

    let package = xv_cli::package::Package::open(path)?;
    if verify {
        let report = validate::validate_path(path, None)?;
        if !report.errors.is_empty() || report.blocks != report.crc_checked {
            return Err(data!("校验失败：{:?}", report.errors));
        }
        if !json {
            println!("CRC 校验通过（{} 块）", report.crc_checked);
        }
    }
    let idx = package.index("")?;
    if json {
        // 极简 JSON 输出（与 manifest 字段对齐）
        let mut s = String::from("{");
        s.push_str(&format!("\"track_count\":{},", idx.tracks.len()));
        s.push_str(&format!("\"block_count\":{},", idx.blocks.len()));
        s.push_str(&format!("\"channel_count\":{},", idx.channels.len()));
        s.push_str(&format!("\"schema_count\":{},", idx.schemas.len()));
        let total_msgs: u64 = idx.blocks.iter().map(|b| b.message_count).sum();
        s.push_str(&format!("\"message_count\":{total_msgs},"));
        s.push_str(&format!("\"start_ns\":\"{}\",", idx.start_time_ns));
        s.push_str(&format!("\"end_ns\":\"{}\"", idx.end_time_ns));
        s.push('}');
        return Ok(s);
    }

    let mut out = format!(
        "XVP v2 包：{}\n  时间范围：{} .. {}（{:.3}s）\n  通道 {}，schema {}，轨道 {}，块 {}，消息 {}\n",
        pkg,
        idx.start_time_ns,
        idx.end_time_ns,
        (idx.end_time_ns.saturating_sub(idx.start_time_ns)) as f64 / 1e9,
        idx.channels.len(),
        idx.schemas.len(),
        idx.tracks.len(),
        idx.blocks.len(),
        idx.blocks.iter().map(|b| b.message_count).sum::<u64>(),
    );
    out.push_str("  轨道：\n");
    for t in &idx.tracks {
        let blocks = idx.track_blocks(t);
        let uncompressed: u64 = blocks.iter().map(|b| b.uncompressed_size).sum();
        let stored: u64 = blocks.iter().map(|b| b.stored_size).sum();
        let ratio = if stored > 0 {
            uncompressed as f64 / stored as f64
        } else {
            0.0
        };
        out.push_str(&format!(
            "    track {:03} [{}] 通道 {}，块 {}，消息 {}，{}->{:.1}MiB（{ratio:.2}x），{}ms\n",
            t.track_id,
            t.kind.as_str(),
            t.channel_ids.len(),
            t.block_count,
            blocks.iter().map(|b| b.message_count).sum::<u64>(),
            uncompressed / 1024 / 1024,
            stored as f64 / 1024.0 / 1024.0,
            t.block_target_ms,
        ));
    }
    Ok(out)
}

fn cmd_export(args: &[String]) -> Result<String, CliError> {
    let mut pkg: Option<String> = None;
    let mut channel_id: Option<u16> = None;
    let mut t0: u64 = 0;
    let mut t1: u64 = u64::MAX;
    let mut path = "__size".to_string();
    let mut filter = String::new();
    let mut fmt = "csv".to_string();
    let mut output: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--channel" => {
                channel_id = Some(
                    args.get(i + 1)
                        .and_then(|v| v.parse::<u16>().ok())
                        .ok_or_else(|| CliError::usage("--channel 需要通道 ID"))?,
                );
                i += 2;
            }
            "--t0" => {
                t0 = args
                    .get(i + 1)
                    .and_then(|v| v.parse().ok())
                    .ok_or_else(|| CliError::usage("--t0 需要纳秒"))?;
                i += 2;
            }
            "--t1" => {
                t1 = args
                    .get(i + 1)
                    .and_then(|v| v.parse().ok())
                    .ok_or_else(|| CliError::usage("--t1 需要纳秒"))?;
                i += 2;
            }
            "--path" => {
                path = args
                    .get(i + 1)
                    .cloned()
                    .ok_or_else(|| CliError::usage("--path 需要值"))?;
                i += 2;
            }
            "--filter" => {
                filter = args
                    .get(i + 1)
                    .cloned()
                    .ok_or_else(|| CliError::usage("--filter 需要表达式"))?;
                i += 2;
            }
            "--fmt" => {
                fmt = args
                    .get(i + 1)
                    .cloned()
                    .ok_or_else(|| CliError::usage("--fmt 需要值（csv|jsonl）"))?;
                i += 2;
            }
            "-o" | "--output" => {
                output = Some(
                    args.get(i + 1)
                        .cloned()
                        .ok_or_else(|| CliError::usage("-o 需要输出路径"))?,
                );
                i += 2;
            }
            s if !s.starts_with('-') && pkg.is_none() => {
                pkg = Some(s.to_string());
                i += 1;
            }
            other => return Err(CliError::usage(format!("未知参数：{other}"))),
        }
    }
    let pkg_path = pkg.ok_or_else(|| CliError::usage("缺少包路径"))?;
    let out_path = output.ok_or_else(|| CliError::usage("缺少 -o 输出路径"))?;
    let package = xv_cli::package::Package::open(Path::new(&pkg_path))?;

    // 过滤表达式预解析（提前失败）
    let filter_expr = if filter.is_empty() {
        None
    } else {
        Some(
            xv_query::parse(&filter)
                .map_err(|e| CliError::usage(format!("过滤表达式错误：{e}")))?,
        )
    };

    let index = package.index("")?;
    let channel_id = channel_id.ok_or_else(|| CliError::usage("缺少 --channel"))?;
    let Some((channel, schema_name)) = xv_query::channel_schema(&index, channel_id) else {
        return Err(data!("通道 {channel_id} 不存在"));
    };
    let topic = channel.topic.clone();
    let track = index
        .tracks
        .iter()
        .find(|t| t.track_id == channel.track_id)
        .ok_or_else(|| data!("通道未入轨"))?;
    if matches!(
        track.kind,
        xv_format::TrackKind::Video | xv_format::TrackKind::Image
    ) {
        return Err(data!("视频轨请通过解码器读取"));
    }
    let is_json = channel.message_encoding.eq_ignore_ascii_case("json");
    let path_is_size = path == "__size";
    if !path_is_size && !is_json {
        return Err(CliError::usage(format!(
            "通道 {channel_id}（{}）非 json 编码：--path 只能是 __size（尺寸曲线）",
            channel.message_encoding
        )));
    }

    // 遍历 + 提取 + 过滤
    let mut rows: Vec<(u64, f64, usize, Vec<u8>)> = Vec::new();
    let mut count_scanned = 0u64;
    let mut count_passed = 0u64;
    for block in index
        .blocks
        .iter()
        .filter(|b| b.track_id == channel.track_id && b.end_time_ns >= t0 && b.start_time_ns <= t1)
    {
        let pack = index
            .file_paths
            .get(block.pack_path_id as usize)
            .ok_or_else(|| data!("数据块路径越界"))?;
        let bytes = package.read(pack, Some((block.pack_offset, block.block_length)))?;
        xv_query::walk::visit_block(
            &bytes,
            |id| id == channel_id,
            t0,
            t1,
            |m| {
                let t = m.log_time_ns;
                let data = &m.data;

                count_scanned += 1;
                let json_msg = if is_json {
                    serde_json::from_slice::<serde_json::Value>(data).ok()
                } else {
                    None
                };
                if let Some(expr) = &filter_expr {
                    let pass = xv_query::eval(expr, json_msg.as_ref(), data.len()).truthy();
                    if !pass {
                        return Ok(true);
                    }
                }
                let value = if path_is_size {
                    Some(data.len() as f64)
                } else {
                    xv_query::json_path_value(data, &path)
                };
                if let Some(v) = value {
                    count_passed += 1;
                    rows.push((
                        t,
                        v,
                        data.len(),
                        if fmt == "jsonl" { m.data } else { Vec::new() },
                    ));
                }
                Ok(true)
            },
        )
        .map_err(|e| format!("遍历失败：{e}"))?;
    }
    // 写出
    let _t0_str = t0.to_string();
    let _t1_str = if t1 == u64::MAX {
        "max".to_string()
    } else {
        t1.to_string()
    };
    let written = match fmt.as_str() {
        // X3.3：parquet（time_ns INT64 / value DOUBLE / size INT64；不压缩，PLAIN 编码）
        "parquet" => {
            use parquet::basic::{Compression, Repetition, Type as PrimType};
            use parquet::data_type::{DoubleType, Int64Type};
            use parquet::file::properties::WriterProperties;
            use parquet::file::writer::SerializedFileWriter;
            use parquet::schema::types::Type as SchemaType;
            let schema = SchemaType::group_type_builder("series")
                .with_fields(vec![
                    std::sync::Arc::new(
                        SchemaType::primitive_type_builder("time_ns", PrimType::INT64)
                            .with_repetition(Repetition::REQUIRED)
                            .build()
                            .map_err(|e| data!("schema 失败：{e}"))?,
                    ),
                    std::sync::Arc::new(
                        SchemaType::primitive_type_builder("value", PrimType::DOUBLE)
                            .with_repetition(Repetition::REQUIRED)
                            .build()
                            .map_err(|e| data!("schema 失败：{e}"))?,
                    ),
                    std::sync::Arc::new(
                        SchemaType::primitive_type_builder("size", PrimType::INT64)
                            .with_repetition(Repetition::REQUIRED)
                            .build()
                            .map_err(|e| data!("schema 失败：{e}"))?,
                    ),
                ])
                .build()
                .map_err(|e| data!("schema 失败：{e}"))?;
            let props = WriterProperties::builder()
                .set_compression(Compression::UNCOMPRESSED)
                .build();
            let file = std::fs::File::create(Path::new(&out_path))
                .map_err(|e| data!("写不出 {out_path}：{e}"))?;
            let mut writer = SerializedFileWriter::new(
                file,
                std::sync::Arc::new(schema),
                std::sync::Arc::new(props),
            )
            .map_err(|e| data!("parquet 写出失败：{e}"))?;
            {
                let mut rg = writer
                    .next_row_group()
                    .map_err(|e| data!("parquet 写出失败：{e}"))?;
                let mut col = rg
                    .next_column()
                    .map_err(|e| data!("parquet 写列失败：{e}"))?
                    .ok_or_else(|| data!("parquet 列缺失"))?;
                col.typed::<Int64Type>()
                    .write_batch(
                        &rows
                            .iter()
                            .map(|(t, _, _, _)| *t as i64)
                            .collect::<Vec<_>>(),
                        None,
                        None,
                    )
                    .map_err(|e| data!("parquet 写列失败：{e}"))?;
                col.close().map_err(|e| data!("parquet 收列失败：{e}"))?;
                let mut col = rg
                    .next_column()
                    .map_err(|e| data!("parquet 写列失败：{e}"))?
                    .ok_or_else(|| data!("parquet 列缺失"))?;
                col.typed::<DoubleType>()
                    .write_batch(
                        &rows.iter().map(|(_, v, _, _)| *v).collect::<Vec<_>>(),
                        None,
                        None,
                    )
                    .map_err(|e| data!("parquet 写列失败：{e}"))?;
                col.close().map_err(|e| data!("parquet 收列失败：{e}"))?;
                let mut col = rg
                    .next_column()
                    .map_err(|e| data!("parquet 写列失败：{e}"))?
                    .ok_or_else(|| data!("parquet 列缺失"))?;
                col.typed::<Int64Type>()
                    .write_batch(
                        &rows
                            .iter()
                            .map(|(_, _, size, _)| *size as i64)
                            .collect::<Vec<_>>(),
                        None,
                        None,
                    )
                    .map_err(|e| data!("parquet 写列失败：{e}"))?;
                col.close().map_err(|e| data!("parquet 收列失败：{e}"))?;
                rg.close().map_err(|e| data!("parquet 收行组失败：{e}"))?;
            }
            writer.close().map_err(|e| data!("parquet 收尾失败：{e}"))?;
            rows.len()
        }
        "csv" => {
            let mut w = xv_query::CsvSeriesWriter::create(
                Path::new(&out_path),
                &["time_ns", "value", "size"],
            )
            .map_err(|e| e.to_string())?;
            for (t, v, size, _) in &rows {
                w.row(&[t.to_string(), v.to_string(), size.to_string()])
                    .map_err(|e| e.to_string())?;
            }
            w.finish().map_err(|e| e.to_string())?;
            rows.len()
        }
        "jsonl" => {
            let mut w =
                xv_query::JsonlWriter::create(Path::new(&out_path)).map_err(|e| e.to_string())?;
            for (t, _v, size, data) in &rows {
                let line = if is_json {
                    format!(
                        r#"{{"topic":{},"t":{t},"size":{size},"message":{}}}"#,
                        serde_json::to_string(&topic).unwrap(),
                        String::from_utf8_lossy(data)
                    )
                } else {
                    format!(
                        r#"{{"topic":{},"t":{t},"size":{size},"base64":{}}}"#,
                        serde_json::to_string(&topic).unwrap(),
                        serde_json::to_string(&base64_encode(data)).unwrap()
                    )
                };
                w.line(&line).map_err(|e| e.to_string())?;
            }
            w.finish().map_err(|e| e.to_string())?;
            rows.len()
        }
        other => {
            return Err(CliError::usage(format!(
                "--fmt 取值 csv|jsonl|parquet，得到 {other}"
            )))
        }
    };

    Ok(format!(
        "导出完成：{topic} [{schema}]
  扫描 {count_scanned} 条，通过过滤+路径提取 {count_passed} 条，写出 {written} 行
  过滤器：{}
  输出：{}",
        if filter.is_empty() {
            "（无）"
        } else {
            &filter
        },
        out_path,
        schema = schema_name.unwrap_or("-"),
    ))
}

/// 把包（或一段时间窗 / 一组话题）导出成标准 MCAP，可选择字段脱敏。
fn cmd_export_mcap(args: &[String]) -> Result<String, CliError> {
    let mut pkg: Option<String> = None;
    let mut t0: u64 = 0;
    let mut t1: u64 = u64::MAX;
    let mut topics: Option<Vec<String>> = None;
    let mut output: Option<String> = None;
    let mut strip_metadata = false;
    let mut redact_policy = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--t0" => {
                t0 = args
                    .get(i + 1)
                    .and_then(|v| v.parse().ok())
                    .ok_or_else(|| CliError::usage("--t0 需要纳秒"))?;
                i += 2;
            }
            "--t1" => {
                t1 = args
                    .get(i + 1)
                    .and_then(|v| v.parse().ok())
                    .ok_or_else(|| CliError::usage("--t1 需要纳秒"))?;
                i += 2;
            }
            "--topics" => {
                let v = args
                    .get(i + 1)
                    .cloned()
                    .ok_or_else(|| CliError::usage("--topics 需要话题清单"))?;
                topics = Some(
                    v.split(',')
                        .map(|x| x.trim().to_string())
                        .filter(|x| !x.is_empty())
                        .collect(),
                );
                i += 2;
            }
            "--strip-metadata" => {
                strip_metadata = true;
                i += 1;
            }
            flag @ ("--redact-json" | "--redact-fields") => {
                if redact_policy.is_some() {
                    return Err(CliError::usage("请只提供一份字段脱敏策略"));
                }
                let path = args
                    .get(i + 1)
                    .filter(|v| !v.starts_with('-'))
                    .ok_or_else(|| CliError::usage(format!("{flag} 需要 JSON 策略文件")))?;
                redact_policy = Some((path, flag == "--redact-fields"));
                i += 2;
            }
            "-o" | "--output" => {
                output = Some(
                    args.get(i + 1)
                        .cloned()
                        .ok_or_else(|| CliError::usage("-o 需要输出路径"))?,
                );
                i += 2;
            }
            s if !s.starts_with('-') && pkg.is_none() => {
                pkg = Some(s.to_string());
                i += 1;
            }
            other => return Err(CliError::usage(format!("未知参数：{other}"))),
        }
    }
    let pkg_path = pkg.ok_or_else(|| CliError::usage("缺少包路径"))?;
    let out_path = output.ok_or_else(|| CliError::usage("缺少 -o 输出路径"))?;
    if redact_policy.is_some() && topics.is_some() {
        return Err(CliError::usage("字段脱敏由策略指定话题，无需使用 --topics"));
    }
    let include_binary = redact_policy.is_some_and(|(_, binary)| binary);
    let mut redaction = redact_policy
        .map(|(path, _)| redaction::Redaction::read(Path::new(path)))
        .transpose()?;
    let package = xv_cli::package::Package::open(Path::new(&pkg_path))?;
    let index = package.index("")?;
    // 视频轨不导出（原始帧编码不是 ROS/JSON 消息，别处的工具链读不了）
    let video_channels: std::collections::HashSet<u16> = index
        .tracks
        .iter()
        .filter(|t| t.kind == xv_format::TrackKind::Video || t.kind == xv_format::TrackKind::Image)
        .flat_map(|t| t.channel_ids.iter().copied())
        .collect();
    let selected: Vec<&xv_format::ChannelRecord> = index
        .channels
        .iter()
        .filter(|c| !video_channels.contains(&c.channel_id))
        .filter(|c| {
            redaction
                .as_ref()
                .is_none_or(|rule| rule.includes(&c.topic))
        })
        .filter(|c| match &topics {
            None => true,
            Some(list) => list
                .iter()
                .any(|t| t == &c.topic || t.parse::<u16>() == Ok(c.channel_id)),
        })
        .collect();
    let mut binary_decoders = std::collections::HashMap::new();
    if let Some(rule) = &redaction {
        let channels: std::collections::HashSet<_> = selected
            .iter()
            .map(|channel| channel.topic.as_str())
            .collect();
        for topic in rule.topics() {
            if !channels.contains(topic) {
                return Err(data!("策略指定的话题 {topic} 不存在或属于图像/视频轨"));
            }
        }
        if include_binary && channels.len() != selected.len() {
            return Err(data!("脱敏策略中的话题对应多个通道，请先消除同名通道"));
        }
        for channel in &selected {
            if channel.message_encoding.eq_ignore_ascii_case("json") {
                continue;
            }
            if !include_binary {
                return Err(data!("话题 {} 的消息编码不支持 JSON 脱敏", channel.topic));
            }
            let schema = index
                .schemas
                .iter()
                .find(|s| s.schema_id == channel.schema_id)
                .ok_or_else(|| data!("话题 {} 缺少二进制消息定义", channel.topic))?;
            let decoder = redaction_binary::BinaryDecoder::new(&channel.message_encoding, schema)
                .map_err(|e| data!("话题 {} 无法应用字段脱敏：{e}", channel.topic))?;
            binary_decoders.insert(channel.channel_id, decoder);
        }
    }
    if selected.is_empty() {
        return Err(data!(
            "没有可导出的通道（视频轨不参与；--topics 里没有匹配的话题？）"
        ));
    }
    let track_ids: std::collections::HashSet<_> = selected.iter().map(|c| c.track_id).collect();
    if track_ids.contains(&xv_format::types::UNASSIGNED_TRACK) {
        return Err(data!("导出通道未入轨"));
    }
    let ids: std::collections::HashSet<_> = selected.iter().map(|c| c.channel_id).collect();
    let mut blocks: Vec<_> = index
        .blocks
        .iter()
        .filter(|b| track_ids.contains(&b.track_id) && b.end_time_ns >= t0 && b.start_time_ns <= t1)
        .collect();
    blocks.sort_by_key(|b| b.start_time_ns);
    // Redacted output must not appear at its destination until every rule
    // has matched successfully. Keep both recorder stages in a private directory.
    let destination = Path::new(&out_path);
    let staging = if redaction.is_some() {
        if destination
            .try_exists()
            .map_err(|e| data!("检查输出路径失败：{e}"))?
        {
            return Err(data!("输出已存在，请选择新路径：{out_path}"));
        }
        let parent = destination
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        std::fs::create_dir_all(parent).map_err(|e| data!("无法创建输出目录：{e}"))?;
        Some(
            tempfile::Builder::new()
                .prefix(".traxis-export-")
                .tempdir_in(parent)
                .map_err(|e| data!("无法创建临时导出目录：{e}"))?,
        )
    } else {
        None
    };
    let staged_path = staging.as_ref().map(|dir| dir.path().join("export.mcap"));
    let mut rec = xv_record::McapRecorder::<std::fs::File>::start(
        staged_path.as_deref().unwrap_or(destination),
        xv_record::RecordOptions::default(),
    )
    .map_err(|e| format!("写不出 {out_path}：{e}"))?;
    let manifest = if strip_metadata || redaction.is_some() {
        serde_json::Value::Null
    } else {
        package.manifest("")?
    };
    let source = &manifest["source"];
    // Do not include global attachments in a filtered clip.
    if topics.is_none() && t0 == 0 && t1 == u64::MAX {
        if let Some(digest) = source["auxiliary_sha256"].as_str() {
            rec.copy_auxiliary(std::io::BufReader::new(package.auxiliary("", digest)?))
                .map_err(|e| data!("附件导出失败：{e}"))?;
        }
    }
    let mut total_messages = 0u64;
    let mut schemas = std::collections::HashSet::new();
    for ch in &selected {
        let schema_id = if redaction.is_some() {
            // MCAP schema ID zero declares the output channel schema-less.
            0
        } else {
            if let Some(schema) = index
                .schemas
                .iter()
                .find(|s| s.schema_id == ch.schema_id)
                .filter(|s| schemas.insert(s.schema_id))
            {
                rec.add_schema(
                    schema.schema_id,
                    &schema.name,
                    &schema.encoding,
                    &schema.data,
                )
                .map_err(|e| format!("写 schema 失败：{e}"))?;
            }
            ch.schema_id
        };
        let metadata = source["channel_metadata"]
            .get(ch.channel_id.to_string())
            .cloned()
            .map(serde_json::from_value)
            .transpose()
            .map_err(|e| data!("通道元数据解析失败：{e}"))?
            .unwrap_or_default();
        rec.add_channel_with_metadata(
            xv_record::RecordingChannel {
                id: ch.channel_id,
                schema_id,
                topic: ch.topic.clone(),
                message_encoding: if include_binary {
                    "json".into()
                } else {
                    ch.message_encoding.clone()
                },
                track_id: ch.track_id,
            },
            &metadata,
        )
        .map_err(|e| format!("写通道失败：{e}"))?;
    }
    // 块内按通道分组，多个轨道还可在时间上重叠。只保留尚未越过下一块起点的
    // 消息。相同时间戳沿用原块和 cell 顺序，保留原序列号与两个时钟。
    let names: std::collections::HashMap<_, _> = selected
        .iter()
        .map(|ch| (ch.channel_id, ch.topic.as_str()))
        .collect();
    let mut pending = std::collections::BTreeMap::<u64, Vec<xv_format::MessageRecord>>::new();
    for (i, block) in blocks.iter().enumerate() {
        let path = index
            .file_paths
            .get(block.pack_path_id as usize)
            .ok_or_else(|| data!("数据块路径越界"))?;
        let bytes = package.read(path, Some((block.pack_offset, block.block_length)))?;
        xv_query::walk::visit_block(
            &bytes,
            |id| ids.contains(&id),
            t0,
            t1,
            |mut m| {
                if let Some(rule) = &mut redaction {
                    let projected = (|| -> Result<Vec<u8>, String> {
                        if let Some(decoder) = binary_decoders.get(&m.channel_id) {
                            let decoded = decoder.decode(&m.data)?;
                            rule.redact(names[&m.channel_id], &decoded)
                                .map_err(str::to_owned)
                        } else {
                            rule.redact(names[&m.channel_id], &m.data)
                                .map_err(str::to_owned)
                        }
                    })();
                    m.data = projected.map_err(|reason| {
                        xv_format::FormatError::InconsistentIndex(format!(
                            "通道 {} 在 {} ns 的脱敏失败：{reason}",
                            m.channel_id, m.log_time_ns
                        ))
                    })?;
                }
                pending.entry(m.log_time_ns).or_default().push(m);
                Ok(true)
            },
        )
        .map_err(|e| data!("遍历 {path} 失败：{e}"))?;
        let next = blocks.get(i + 1).map_or(u64::MAX, |b| b.start_time_ns);
        while pending.first_key_value().is_some_and(|(&t, _)| t <= next) {
            let (_, messages) = pending.pop_first().unwrap();
            for m in messages {
                rec.record_message(xv_record::RecordingMessage {
                    channel_id: m.channel_id,
                    sequence: m.sequence,
                    log_time_ns: m.log_time_ns,
                    publish_time_ns: m.publish_time_ns,
                    data: m.data,
                })
                .map_err(|e| data!("写出通道 {} 失败：{e}", m.channel_id))?;
                total_messages += 1;
            }
        }
    }
    if let Some(rule) = &redaction {
        rule.verify()?;
    }
    let mut written = rec.finish().map_err(|e| format!("收尾失败：{e}"))?;
    if staging.is_some() {
        tempfile::TempPath::try_from_path(written)
            .and_then(|path| path.persist_noclobber(destination).map_err(|e| e.error))
            .map_err(|e| data!("发布脱敏文件失败：{e}"))?;
        written = destination.to_path_buf();
    }
    let size = std::fs::metadata(&written).map(|m| m.len()).unwrap_or(0);
    Ok(format!(
        "导出完成：{} 个通道、{total_messages} 条消息 → {}（{:.1} MB）\n时间窗：{} … {}\n视频轨不参与导出。",
        selected.len(),
        written.display(),
        size as f64 / 1024.0 / 1024.0,
        t0,
        if t1 == u64::MAX { "包尾".to_string() } else { t1.to_string() },
    ))
}

fn base64_encode(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [
            chunk[0],
            chunk.get(1).copied().unwrap_or(0),
            chunk.get(2).copied().unwrap_or(0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        out.push(TABLE[(n >> 18) as usize & 63] as char);
        out.push(TABLE[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            TABLE[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

// ================================ sidecar（随包文件） ================================

/// 单文件包的 sidecar（annotations.json / layout.json / robot.urdf 等）：目录包里放在包目录下的
/// 随包文件，在 bundle 里是根上的同名条目（Web 端打开包时自动读）。只重写文件尾部，多大的包
/// 都只写几 KB；旧的中央目录留在文件里成为死数据（见 xv_bundle::patch_bundle_file）。
/// 用法与子命令见 cli.rs 的命令表（`xvdata sidecar --help`）。
fn cmd_sidecar(args: &[String]) -> Result<String, CliError> {
    if args.is_empty() {
        return Err(CliError::usage(
            "缺少单文件包路径与子命令（list | get | set | rm）",
        ));
    }
    let path = Path::new(&args[0]);
    if !path.is_file() {
        return Err(data!("不是文件：{}", path.display()));
    }
    let mut file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .map_err(|e| format!("打开失败：{}：{e}", path.display()))?;
    let entries = xv_bundle::read_file_entries(&mut file)
        .map_err(|e| format!("不是单文件包（读不出中央目录）：{e}"))?;
    let index_entry = entries
        .iter()
        .find(|e| e.name == "index.bin")
        .ok_or_else(|| String::from("bundle 里没有 index.bin"))?;
    let index_bytes = xv_bundle::read_file_entry(&mut file, index_entry)
        .map_err(|e| format!("读取 index.bin 失败：{e}"))?;
    let idx =
        xv_format::PackageIndex::decode(&index_bytes).map_err(|e| format!("索引解码失败：{e}"))?;
    // 包自己的条目：索引、清单、索引里登记的各 pack、发布哨兵。它们不能当 sidecar 改
    let is_package_entry = |name: &str| {
        name == "index.bin"
            || name == "manifest.json"
            || name == ".build-complete"
            || idx.file_paths.iter().any(|p| p == name)
    };
    let cmd = args
        .get(1)
        .ok_or_else(|| CliError::usage("缺少子命令（list | get | set | rm）"))?
        .as_str();
    match cmd {
        "list" => {
            let mut out = String::new();
            for e in &entries {
                out.push_str(&format!(
                    "{}  {} 字节  {}\n",
                    e.name,
                    e.size,
                    if is_package_entry(&e.name) {
                        "包内"
                    } else {
                        "sidecar"
                    }
                ));
            }
            Ok(out)
        }
        "get" => {
            let name = args.get(2).ok_or_else(|| CliError::usage("缺少条目名字"))?;
            let e = entries
                .iter()
                .find(|e| e.name == *name)
                .ok_or_else(|| format!("没有这个条目：{name}"))?;
            let data = xv_bundle::read_file_entry(&mut file, e)
                .map_err(|err| format!("读取失败：{err}"))?;
            match (args.get(3).map(String::as_str), args.get(4)) {
                (Some("-o"), Some(out)) => {
                    std::fs::write(out, &data).map_err(|err| format!("写出失败：{err}"))?;
                    Ok(format!("{name}（{} 字节）-> {out}", data.len()))
                }
                (None, _) => Ok(String::from_utf8_lossy(&data).into_owned()),
                _ => Err(CliError::usage(
                    "get 的写法：xvdata sidecar <pkg.xvp> get <名字> [-o <输出文件>]",
                )),
            }
        }
        "set" => {
            let mut add: Vec<(String, Vec<u8>)> = Vec::new();
            for a in &args[2..] {
                let (name, file) = a
                    .split_once('=')
                    .ok_or_else(|| CliError::usage(format!("要写成 <名字>=<文件>：{a}")))?;
                check_sidecar_name(name, &is_package_entry).map_err(CliError::usage)?;
                let data = std::fs::read(file).map_err(|e| format!("读取失败：{file}：{e}"))?;
                add.push((name.to_string(), data));
            }
            if add.is_empty() {
                return Err(CliError::usage("没有要写入的条目（<名字>=<文件>）"));
            }
            let refs: Vec<(&str, &[u8])> = add
                .iter()
                .map(|(n, d)| (n.as_str(), d.as_slice()))
                .collect();
            let r = xv_bundle::patch_bundle_file(path, &refs, &[])
                .map_err(|e| format!("写入失败：{e}"))?;
            let mut out = String::new();
            if r.rolled_back {
                out.push_str("上次写入被中断：已先把文件截回改动前的长度，这次重新写入了\n");
            }
            for (name, data) in &add {
                out.push_str(&format!("已写入 {name}（{} 字节）\n", data.len()));
            }
            out.push_str(&format!(
                "目录 {} -> {} 个条目，文件 {} 字节",
                r.entries_before,
                r.entries_after,
                std::fs::metadata(path).map_err(|e| e.to_string())?.len()
            ));
            Ok(out)
        }
        "rm" => {
            let names: Vec<&str> = args[2..].iter().map(String::as_str).collect();
            if names.is_empty() {
                return Err(CliError::usage("没有要移除的条目"));
            }
            for name in &names {
                check_sidecar_name(name, &is_package_entry).map_err(CliError::usage)?;
                if !entries.iter().any(|e| e.name == *name) {
                    return Err(data!("没有这个条目：{name}"));
                }
            }
            let r = xv_bundle::patch_bundle_file(path, &[], &names)
                .map_err(|e| format!("写入失败：{e}"))?;
            let mut out = String::new();
            if r.rolled_back {
                out.push_str("上次写入被中断：已先把文件截回改动前的长度，这次重新写入了\n");
            }
            out.push_str(&format!(
                "已移除 {}；目录 {} -> {} 个条目",
                names.join("、"),
                r.entries_before,
                r.entries_after
            ));
            Ok(out)
        }
        other => Err(CliError::usage(format!(
            "不认识的子命令：sidecar {other}（list | get | set | rm）"
        ))),
    }
}

/// sidecar 的名字：根上的一个文件名（不带路径），不能与包自己的条目重名。
fn check_sidecar_name(name: &str, is_package_entry: &impl Fn(&str) -> bool) -> Result<(), String> {
    if name.is_empty() || name.starts_with('.') || name.contains(['/', '\\']) || name.contains('=')
    {
        return Err(format!(
            "sidecar 的名字不对（根上的一个文件名，不带路径）：{name:?}"
        ));
    }
    if is_package_entry(name) {
        return Err(format!("{name} 是包自己的条目，不能当 sidecar 改"));
    }
    Ok(())
}

// ================================ serve（H2：弱网模拟静态分发） ================================

use std::io::{Read, Write as IoWrite};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::time::{Duration, Instant};

/// serve 参数：目录 + 弱网模拟（每响应前延迟 + 带宽限速 KB/s）。
struct ServeOpts {
    root: PathBuf,
    delay_ms: u64,
    bandwidth_kbps: u64,
}

/// 解析请求首部得到的东西：(方法, 路径, Range 起止可选, 客户端是否声明能解 gzip)。
type ParsedRequest = (String, String, Option<(u64, Option<u64>)>, bool);

/// 解析请求首行与头部。
fn parse_request(stream: &mut TcpStream) -> Result<ParsedRequest, String> {
    let mut buf = [0u8; 4096];
    let mut req = Vec::new();
    // 读到 \r\n\r\n（请求头结束）
    loop {
        let n = stream.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("连接关闭".into());
        }
        req.extend_from_slice(&buf[..n]);
        if req.windows(4).any(|w| w == b"\r\n\r\n") || req.len() > 64 * 1024 {
            break;
        }
    }
    let text = String::from_utf8_lossy(&req);
    let mut lines = text.lines();
    let first = lines.next().ok_or("空请求")?;
    let mut parts = first.split_whitespace();
    let method = parts.next().ok_or("缺方法")?.to_string();
    let path = parts.next().ok_or("缺路径")?.to_string();
    // Range 三形态：bytes=from-to / bytes=from- / bytes=-suffix（末尾 N 字节，E5 的中央目录探测用）
    let mut range = None;
    let mut accept_gzip = false;
    for line in lines {
        if let Some(v) = line.strip_prefix("Range: bytes=") {
            let mut it = v.splitn(2, '-');
            let a = it.next().unwrap_or("").trim();
            let b = it.next().unwrap_or("").trim();
            if a.is_empty() {
                if let Ok(n) = b.parse::<u64>() {
                    range = Some((u64::MAX, Some(n))); // 后缀式：由读文件处换算
                }
            } else if let Ok(from) = a.parse::<u64>() {
                range = Some((from, b.parse::<u64>().ok()));
            }
        } else if line
            .get(..16)
            .is_some_and(|h| h.eq_ignore_ascii_case("Accept-Encoding:"))
        {
            accept_gzip = line[16..]
                .split(',')
                .any(|t| t.trim().eq_ignore_ascii_case("gzip"));
        }
    }
    Ok((method, path, range, accept_gzip))
}

/// `.gz` 邻居能不能顶替原文件发：它不能比原文件旧（转换之后忘了重新预压缩，就不能发旧内容）。
/// 读不到修改时间就当它是新的（静态服务器的 gzip_static 也不核对）。
fn precompressed_is_fresh(original: &Path, gz: &Path) -> bool {
    fn modified(p: &Path) -> Option<std::time::SystemTime> {
        std::fs::metadata(p).ok()?.modified().ok()
    }
    match (modified(original), modified(gz)) {
        (Some(a), Some(b)) => b >= a,
        _ => true,
    }
}

/// 路径 → 磁盘文件（拒绝 .. 逃逸；目录请求映射 index.bin? 不——目录包按相对路径取文件）。
fn resolve_file(root: &Path, path: &str) -> Option<PathBuf> {
    let rel = path.trim_start_matches('/');
    if rel.contains("..") {
        return None;
    }
    let p = root.join(rel);
    if p.is_file() {
        Some(p)
    } else {
        None
    }
}

/// 限速写：按 bandwidth KB/s 分块写 + 睡眠。0 = 不限速。
fn write_throttled(stream: &mut TcpStream, data: &[u8], bandwidth_kbps: u64) -> Result<(), String> {
    if bandwidth_kbps == 0 {
        return stream.write_all(data).map_err(|e| e.to_string());
    }
    let chunk = (bandwidth_kbps * 1024).clamp(1024, 1 << 20) as usize;
    let per_chunk_ms = 1000f64 * chunk as f64 / (bandwidth_kbps * 1024) as f64;
    for (i, c) in data.chunks(chunk).enumerate() {
        stream.write_all(c).map_err(|e| e.to_string())?;
        if i + 1 < data.len().div_ceil(chunk) {
            std::thread::sleep(Duration::from_millis(per_chunk_ms as u64));
        }
    }
    Ok(())
}

/// Range 请求按文件长度归一化后的结果。
#[derive(Debug, PartialEq, Eq)]
enum RangeResult {
    /// 无 Range 头：整个文件。
    Full,
    /// [start, end]，含两端。
    Partial { start: usize, end: usize },
    /// 起点越界 / 区间为空：回 416。
    Unsatisfiable,
}

/// 把 Range 头的解析值按文件长度归一化。`bytes=from-to` **含两端**（bytes=0-7 是 8 字节）；
/// (u64::MAX, Some(n)) 是后缀式 `bytes=-n` 的内部表示（见 parse_request）。
///
/// 回归：曾按 [from, to) 切——每个 Range 响应都少 1 字节（bytes=0-7 只回 7 字节，还标成
/// bytes 0-6），bytes=10-10 回空体；起点越界时回 200 + 整个文件，客户端（Web 端稀疏取数、
/// 原生 HttpReader）会误判成「服务器不支持 Range」。
fn resolve_range(len: usize, range: Option<(u64, Option<u64>)>) -> RangeResult {
    match range {
        None => RangeResult::Full,
        Some((u64::MAX, Some(n))) => {
            let n = n.min(len as u64) as usize;
            if n == 0 {
                RangeResult::Unsatisfiable
            } else {
                RangeResult::Partial {
                    start: len - n,
                    end: len - 1,
                }
            }
        }
        Some((from, to_opt)) => {
            let Some(last) = len.checked_sub(1) else {
                return RangeResult::Unsatisfiable;
            };
            let end = to_opt.map(|t| t.min(last as u64) as usize).unwrap_or(last);
            if from <= end as u64 {
                RangeResult::Partial {
                    start: from as usize,
                    end,
                }
            } else {
                RangeResult::Unsatisfiable
            }
        }
    }
}

fn handle_client(mut stream: TcpStream, opts: &ServeOpts) {
    let started = Instant::now();
    let (method, path, range, accept_gzip) = match parse_request(&mut stream) {
        Ok(v) => v,
        Err(_) => return,
    };
    // 跨域：包数据服务器与页面本体（vite/静态站）通常不同源（H2 基准 e2e 即如此）
    const CORS: &str = "Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Range, Content-Type\r\nAccess-Control-Expose-Headers: Content-Range, Content-Length\r\n";
    if method == "OPTIONS" {
        let resp = format!(
            "HTTP/1.1 204 No Content\r\n{CORS}Content-Length: 0\r\nConnection: close\r\n\r\n"
        );
        let _ = stream.write_all(resp.as_bytes());
        return;
    }
    if opts.delay_ms > 0 {
        std::thread::sleep(Duration::from_millis(opts.delay_ms));
    }
    let Some(file) = resolve_file(&opts.root, &path) else {
        let _ = write_throttled(
            &mut stream,
            format!(
                "HTTP/1.1 404 Not Found\r\n{CORS}Content-Length: 0\r\nConnection: close\r\n\r\n"
            )
            .as_bytes(),
            0,
        );
        return;
    };
    // N7：预压缩的邻居（index.bin.gz 等）。只在「整份取 + 客户端声明能解 gzip」时用；Range 请求
    // 一律走原文件——字节区间是对解压后的内容说的，压过的表示没法按区间切。
    if range.is_none() && accept_gzip {
        if let Some(gz) = resolve_file(&opts.root, &format!("{path}.gz"))
            .filter(|gz| precompressed_is_fresh(&file, gz))
        {
            // .gz 读不出来：退回原文件，不因为一个附带的文件把请求弄失败
            if let Ok(body) = std::fs::read(&gz) {
                let header = format!(
                    "HTTP/1.1 200 OK\r\n{CORS}Content-Encoding: gzip\r\nVary: Accept-Encoding\r\nContent-Length: {}\r\nContent-Type: application/octet-stream\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(header.as_bytes());
                let _ = write_throttled(&mut stream, &body, opts.bandwidth_kbps);
                let _ = stream.flush();
                return;
            }
        }
    }
    let Ok(mut data) = std::fs::read(&file) else {
        let _ = write_throttled(
            &mut stream,
            b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\n\r\n",
            0,
        );
        return;
    };
    // Range：返回 206 + 对应切片（E1/E5 的稀疏拉取依赖）。区间含两端，见 resolve_range
    let len = data.len();
    let (status, body): (Vec<u8>, Vec<u8>) = match resolve_range(len, range) {
        RangeResult::Partial { start, end } => {
            let slice = data[start..=end].to_vec();
            let header = format!(
                "HTTP/1.1 206 Partial Content\r\n{CORS}Content-Range: bytes {}-{}/{}\r\nContent-Length: {}\r\nContent-Type: application/octet-stream\r\nConnection: close\r\n\r\n",
                start,
                end,
                len,
                slice.len()
            );
            (header.as_bytes().to_vec(), slice)
        }
        RangeResult::Unsatisfiable => {
            let header = format!(
                "HTTP/1.1 416 Range Not Satisfiable\r\n{CORS}Content-Range: bytes */{}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                len
            );
            (header.into_bytes(), Vec::new())
        }
        RangeResult::Full => {
            let header = format!(
                "HTTP/1.1 200 OK\r\n{CORS}Content-Length: {}\r\nContent-Type: application/octet-stream\r\nConnection: close\r\n\r\n",
                len
            );
            (header.as_bytes().to_vec(), std::mem::take(&mut data))
        }
    };
    let _ = stream.write_all(&status);
    let _ = write_throttled(&mut stream, &body, opts.bandwidth_kbps);
    let _ = stream.flush();
    let _ = started.elapsed();
}

/// H2：弱网模拟静态分发。用法：xvdata serve <dir> [--port 8080] [--delay-ms 20] [--bandwidth 12500]
/// --bandwidth 单位 KB/s（12500 ≈ 100 Mbps）。
fn cmd_serve(args: &[String]) -> Result<String, CliError> {
    let mut root: Option<String> = None;
    let mut port = 8080u16;
    let mut delay_ms = 0u64;
    let mut bandwidth_kbps = 0u64;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--port" | "-p" => {
                i += 1;
                port = args
                    .get(i)
                    .ok_or_else(|| CliError::usage("--port 缺值"))?
                    .parse()
                    .map_err(|_| CliError::usage("--port 非数字"))?;
            }
            "--delay-ms" => {
                i += 1;
                delay_ms = args
                    .get(i)
                    .ok_or_else(|| CliError::usage("--delay-ms 缺值"))?
                    .parse()
                    .map_err(|_| CliError::usage("--delay-ms 非数字"))?;
            }
            "--bandwidth" | "--bw" => {
                i += 1;
                bandwidth_kbps = args
                    .get(i)
                    .ok_or_else(|| CliError::usage("--bandwidth 缺值"))?
                    .parse()
                    .map_err(|_| CliError::usage("--bandwidth 非数字"))?;
            }
            other if !other.starts_with('-') => root = Some(other.to_string()),
            other => return Err(CliError::usage(format!("未知参数：{other}"))),
        }
        i += 1;
    }
    let root = PathBuf::from(root.ok_or_else(|| CliError::usage("缺目录参数"))?);
    if !root.is_dir() {
        return Err(data!("目录不存在：{}", root.display()));
    }
    let addr = format!("127.0.0.1:{port}");
    let listener = TcpListener::bind(&addr).map_err(|e| format!("端口占用：{e}"))?;
    println!(
        "serve {} @ http://{addr}/（delay {}ms，bandwidth {}KB/s；Ctrl+C 停止）",
        root.display(),
        delay_ms,
        if bandwidth_kbps == 0 {
            "不限".to_string()
        } else {
            bandwidth_kbps.to_string()
        }
    );
    for stream in listener.incoming() {
        let Ok(stream) = stream else { continue };
        let opts = ServeOpts {
            root: root.clone(),
            delay_ms,
            bandwidth_kbps,
        };
        std::thread::spawn(move || handle_client(stream, &opts));
    }
    Ok(String::new())
}

// ================================ precompress（N7：索引预压缩） ================================

/// 预压缩哪些文件：整份取、按内容解释的索引与清单。pack（tracks/*.bin）和单文件包（.xvp）不压——
/// 它们按字节区间稀疏读取，区间是对解压后的内容说的。
const PRECOMPRESS_NAMES: [&str; 2] = ["index.bin", "manifest.json"];

/// gzip 一段内容。头部不带时间戳和文件名：同样的输入永远得到同样的输出（部署产物可比对）。
fn gzip_bytes(data: &[u8]) -> Vec<u8> {
    use flate2::Compression;
    use std::io::Write;
    let mut enc = flate2::GzBuilder::new()
        .mtime(0)
        .write(Vec::new(), Compression::best());
    enc.write_all(data).expect("写进 Vec 不会失败");
    enc.finish().expect("写进 Vec 不会失败")
}

/// 列出目录下（含子目录）所有需要预压缩的文件。
fn collect_precompress_targets(root: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    let mut entries: Vec<_> = entries.filter_map(|e| e.ok()).map(|e| e.path()).collect();
    entries.sort();
    for p in entries {
        if p.is_dir() {
            collect_precompress_targets(&p, out);
        } else if p
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| PRECOMPRESS_NAMES.contains(&n))
        {
            out.push(p);
        }
    }
}

fn precompress_size(n: u64) -> String {
    match n {
        0..=9999 => format!("{n} 字节"),
        10_000..=999_999 => format!("{:.1} KB", n as f64 / 1024.0),
        _ => format!("{:.2} MB", n as f64 / 1048576.0),
    }
}

/// N7：部署前把包目录（或放了一堆包目录的部署目录）里的 index.bin、manifest.json 预压缩成
/// `.gz` 邻居。1 小时 4 路视频的索引是 1.41 MB，压完几十 KB，远程打开的首包主要就是它。
/// 静态服务器 / CDN 遇到 `Accept-Encoding: gzip` 直接发 `.gz` 并带 `Content-Encoding: gzip`
/// （nginx 开 `gzip_static on`；`xvdata serve` 也认），浏览器透明解压，读端不用改。
/// 格式不变：原文件还在，不声明能解 gzip 的客户端照常拿原文件。
///
/// 用法：xvdata precompress <dir> [--force]
/// `.gz` 比原文件新就跳过（重新转换过才会重做）；`--force` 全部重做。
fn cmd_precompress(args: &[String]) -> Result<String, CliError> {
    let mut root: Option<&str> = None;
    let mut force = false;
    for a in args {
        match a.as_str() {
            "--force" => force = true,
            other if !other.starts_with('-') => root = Some(other),
            other => return Err(CliError::usage(format!("未知参数：{other}"))),
        }
    }
    let root = PathBuf::from(root.ok_or_else(|| CliError::usage("缺目录参数"))?);
    if !root.is_dir() {
        return Err(data!("目录不存在：{}", root.display()));
    }
    let mut targets = Vec::new();
    collect_precompress_targets(&root, &mut targets);
    if targets.is_empty() {
        return Err(data!(
            "{} 里没有可预压缩的文件（index.bin / manifest.json）",
            root.display()
        ));
    }
    let fresh = |src: &Path| -> Option<bool> {
        let gz = PathBuf::from(format!("{}.gz", src.display()));
        gz.is_file().then(|| precompressed_is_fresh(src, &gz))
    };
    let (mut done, mut skipped) = (0usize, 0usize);
    let mut before = 0u64;
    let mut after = 0u64;
    for src in &targets {
        if !force && fresh(src) == Some(true) {
            skipped += 1;
            continue;
        }
        let data = std::fs::read(src).map_err(|e| format!("读 {} 失败：{e}", src.display()))?;
        let gz = gzip_bytes(&data);
        let out = PathBuf::from(format!("{}.gz", src.display()));
        std::fs::write(&out, &gz).map_err(|e| format!("写 {} 失败：{e}", out.display()))?;
        before += data.len() as u64;
        after += gz.len() as u64;
        done += 1;
    }
    let ratio = if after > 0 {
        before as f64 / after as f64
    } else {
        0.0
    };
    Ok(format!(
        "预压缩 {} 个文件（{} -> {}，{ratio:.1}x）{}",
        done,
        precompress_size(before),
        precompress_size(after),
        if skipped > 0 {
            format!("；{skipped} 个已是最新")
        } else {
            String::new()
        }
    ))
}

#[cfg(test)]
mod video_args_tests {
    use super::*;

    fn parse(args: &[&str]) -> Result<VideoArgs, String> {
        let owned: Vec<String> = args.iter().map(|s| s.to_string()).collect();
        let mut v = VideoArgs::default();
        let mut i = 0;
        while i < owned.len() {
            i += v.take(&owned, i)?;
        }
        Ok(v)
    }

    #[test]
    fn lossless_compression_is_orthogonal_to_video() {
        let defaults = parse(&[]).unwrap().options();
        for (mode, a, b) in [("fast", 1, 1), ("balanced", 9, 10), ("compact", 14, 14)] {
            let opts = parse(&["--compression", mode]).unwrap().options();
            assert!(!opts.video_enabled);
            assert_eq!((opts.zstd_level_state, opts.zstd_level_midrate), (a, b));
            assert_eq!(
                xv_convert::conversion_recipe(&defaults) == xv_convert::conversion_recipe(&opts),
                mode == "balanced"
            );
        }
        assert!(parse(&["--compression", "unknown"]).is_err());
        assert!(parse(&["--compression"]).is_err());
    }

    /// 档位给出默认参数；显式给的以显式值为准，`--max-width 0` 去掉档位自带的上限。
    #[test]
    fn profile_defaults_and_overrides() {
        let bw = parse(&["--video", "--profile", "bandwidth"]).unwrap();
        assert!(bw.enabled);
        assert_eq!(bw.options().video_max_width, Some(640));
        assert_eq!(bw.options().video_crf, 26);
        let mixed = parse(&[
            "--profile",
            "bandwidth",
            "--max-width",
            "0",
            "--crf",
            "30",
            "--codec",
            "avc",
        ])
        .unwrap();
        let o = mixed.options();
        assert_eq!(o.video_max_width, None, "0 = 不限，覆盖档位的上限");
        assert_eq!(o.video_crf, 30);
        assert_eq!(o.video_codec, "avc");
        assert!(!o.video_enabled, "没给 --video 就不转码");
        assert!(mixed.describe().contains("最大宽度 不限"));
        assert_eq!(
            parse(&["--jpeg-policy", "transcode"])
                .unwrap()
                .options()
                .jpeg_policy,
            xv_convert::JpegPolicy::Transcode
        );
        assert_eq!(
            parse(&[]).unwrap().options().video_max_width,
            None,
            "默认档位不限宽"
        );
    }

    #[test]
    fn bad_values_are_rejected() {
        assert!(parse(&["--profile", "ultra"]).is_err());
        assert!(parse(&["--max-width", "1"]).is_err());
        assert!(parse(&["--max-width", "abc"]).is_err());
        assert!(parse(&["--jpeg-policy", "drop"]).is_err());
        assert!(parse(&["--codec", "vp9"]).is_err());
        assert!(parse(&["--crf"]).is_err(), "缺值");
    }
}

#[cfg(test)]
mod serve_tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::path::{Path, PathBuf};

    #[test]
    fn range_end_is_inclusive() {
        // bytes=0-7 是 8 字节；回归：曾解析成 [0, 7) 共 7 字节
        assert_eq!(
            resolve_range(306_277, Some((0, Some(7)))),
            RangeResult::Partial { start: 0, end: 7 }
        );
        // 单字节区间：11 字节文件的最后一号字节（10 字节文件没有第 10 号，见 unsatisfiable_ranges）
        assert_eq!(
            resolve_range(11, Some((10, Some(10)))),
            RangeResult::Partial { start: 10, end: 10 }
        );
        assert_eq!(
            resolve_range(10, Some((0, Some(0)))),
            RangeResult::Partial { start: 0, end: 0 }
        );
    }

    #[test]
    fn range_clamped_to_file() {
        // 开区间 / 终点越界 / 后缀长于文件：都截到文件末尾
        assert_eq!(
            resolve_range(10, Some((3, None))),
            RangeResult::Partial { start: 3, end: 9 }
        );
        assert_eq!(
            resolve_range(10, Some((0, Some(999)))),
            RangeResult::Partial { start: 0, end: 9 }
        );
        assert_eq!(
            resolve_range(10, Some((u64::MAX, Some(3)))),
            RangeResult::Partial { start: 7, end: 9 }
        );
        assert_eq!(
            resolve_range(10, Some((u64::MAX, Some(999)))),
            RangeResult::Partial { start: 0, end: 9 }
        );
    }

    #[test]
    fn unsatisfiable_ranges() {
        // 起点越界 / 终点小于起点 / 后缀长为 0 / 空文件：416，而不是 200 + 整个文件
        for r in [
            (10, Some(10)),
            (11, None),
            (5, Some(2)),
            (u64::MAX, Some(0)),
            (u64::MAX, None),
        ] {
            assert_eq!(
                resolve_range(10, Some(r)),
                RangeResult::Unsatisfiable,
                "{r:?}"
            );
        }
        assert_eq!(
            resolve_range(0, Some((0, None))),
            RangeResult::Unsatisfiable
        );
        assert_eq!(resolve_range(0, None), RangeResult::Full);
        assert_eq!(resolve_range(10, None), RangeResult::Full);
    }

    fn gunzip(data: &[u8]) -> Vec<u8> {
        use std::io::Read;
        let mut out = Vec::new();
        flate2::read::GzDecoder::new(data)
            .read_to_end(&mut out)
            .unwrap();
        out
    }

    /// N7：预压缩的邻居——客户端声明能解 gzip 且整份取时发 `.gz` 并带 Content-Encoding；
    /// 没声明的、带 Range 的一律走原文件（字节区间是对解压后的内容说的）。
    #[test]
    fn precompressed_neighbor_is_served_with_content_encoding() {
        let dir = fixture();
        let original = b"0123456789".repeat(200);
        std::fs::write(dir.join("index.bin"), &original).unwrap();
        let gz = gzip_bytes(&original);
        std::fs::write(dir.join("index.bin.gz"), &gz).unwrap();
        let resp = serve_once(
            &dir,
            "GET /index.bin HTTP/1.1\r\nHost: t\r\nAccept-Encoding: gzip, deflate, br\r\n\r\n",
        );
        let (status, head, body) = split(&resp);
        assert_eq!(status, "HTTP/1.1 200 OK");
        assert!(head.contains("Content-Encoding: gzip"), "{head}");
        assert!(head.contains("Vary: Accept-Encoding"), "{head}");
        assert!(
            head.contains(&format!("Content-Length: {}", gz.len())),
            "{head}"
        );
        assert_eq!(body, gz);
        assert_eq!(gunzip(&body), original);

        let (_, head, body) = split(&serve_once(
            &dir,
            "GET /index.bin HTTP/1.1\r\nHost: t\r\nAccept-Encoding: deflate\r\n\r\n",
        ));
        assert!(!head.contains("Content-Encoding"));
        assert_eq!(body, original);
        let (status, _, body) = split(&serve_once(&dir, "GET /index.bin HTTP/1.1\r\nHost: t\r\nAccept-Encoding: gzip\r\nRange: bytes=2-5\r\n\r\n"));
        assert_eq!(status, "HTTP/1.1 206 Partial Content");
        assert_eq!(body, b"2345");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// `.gz` 比原文件旧（转换之后忘了重新预压缩）：不发旧内容。
    #[test]
    fn stale_precompressed_neighbor_is_ignored() {
        let dir = fixture();
        std::fs::write(dir.join("index.bin"), b"new content").unwrap();
        std::fs::write(dir.join("index.bin.gz"), gzip_bytes(b"old content")).unwrap();
        let later = std::time::SystemTime::now() + std::time::Duration::from_secs(3600);
        std::fs::File::options()
            .write(true)
            .open(dir.join("index.bin"))
            .unwrap()
            .set_modified(later)
            .unwrap();
        let (_, head, body) = split(&serve_once(
            &dir,
            "GET /index.bin HTTP/1.1\r\nHost: t\r\nAccept-Encoding: gzip\r\n\r\n",
        ));
        assert!(!head.contains("Content-Encoding"));
        assert_eq!(body, b"new content");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// precompress：只压 index.bin / manifest.json（含子目录），解回来与原文件一致，输出可重现；
    /// pack 与单文件包不碰；`.gz` 比原文件新就跳过，`--force` 重做。
    #[test]
    fn precompress_command_targets_index_and_manifest_only() {
        let root = std::env::temp_dir().join(format!("xv-precompress-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let pkg = root.join("pkg");
        std::fs::create_dir_all(pkg.join("tracks")).unwrap();
        let index: Vec<u8> = (0..50_000u32).map(|i| (i % 7) as u8).collect();
        std::fs::write(pkg.join("index.bin"), &index).unwrap();
        std::fs::write(pkg.join("manifest.json"), b"{\"hello\": 1}").unwrap();
        std::fs::write(pkg.join("tracks/a.bin"), b"pack").unwrap();
        std::fs::write(pkg.join("other.xvp"), b"bundle").unwrap();

        let arg = root.display().to_string();
        let out = cmd_precompress(std::slice::from_ref(&arg)).unwrap();
        assert!(out.contains("2 个文件"), "{out}");
        let gz = std::fs::read(pkg.join("index.bin.gz")).unwrap();
        assert_eq!(gunzip(&gz), index);
        assert_eq!(gz, gzip_bytes(&index), "同样的输入得到同样的输出");
        assert_eq!(
            gunzip(&std::fs::read(pkg.join("manifest.json.gz")).unwrap()),
            b"{\"hello\": 1}".to_vec()
        );
        assert!(!pkg.join("tracks/a.bin.gz").exists() && !pkg.join("other.xvp.gz").exists());

        let again = cmd_precompress(std::slice::from_ref(&arg)).unwrap();
        assert!(
            again.contains("0 个文件") && again.contains("2 个已是最新"),
            "{again}"
        );
        let forced = cmd_precompress(&[arg, "--force".into()]).unwrap();
        assert!(
            forced.contains("2 个文件") && !forced.contains("已是最新"),
            "{forced}"
        );
        assert!(
            cmd_precompress(&[pkg.join("tracks").display().to_string()]).is_err(),
            "没有可压的文件要报错"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 临时目录里的一个 10 字节文件（内容 "0123456789"）。
    fn fixture() -> PathBuf {
        static SEQ: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("xv-serve-test-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.bin"), b"0123456789").unwrap();
        dir
    }

    /// 起一个只接一次连接的 serve，发原始 HTTP 请求，返回完整响应字节。
    fn serve_once(root: &Path, request: &str) -> Vec<u8> {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let opts = ServeOpts {
            root: root.to_path_buf(),
            delay_ms: 0,
            bandwidth_kbps: 0,
        };
        let server = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            handle_client(stream, &opts);
        });
        let mut client = TcpStream::connect(addr).unwrap();
        client.write_all(request.as_bytes()).unwrap();
        let mut buf = Vec::new();
        client.read_to_end(&mut buf).unwrap();
        server.join().unwrap();
        buf
    }

    /// 拆响应：(状态行, 其余头部, 响应体)
    fn split(resp: &[u8]) -> (String, String, Vec<u8>) {
        let at = resp.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
        let head = String::from_utf8_lossy(&resp[..at]).into_owned();
        let mut lines = head.split("\r\n");
        let status = lines.next().unwrap().to_string();
        (
            status,
            lines.collect::<Vec<_>>().join("\n"),
            resp[at + 4..].to_vec(),
        )
    }

    #[test]
    fn wire_range_returns_every_requested_byte() {
        let dir = fixture();
        // 回归：bytes=2-5 曾只回 "234"，并标成 bytes 2-4
        let resp = serve_once(
            &dir,
            "GET /a.bin HTTP/1.1\r\nHost: t\r\nRange: bytes=2-5\r\n\r\n",
        );
        let (status, head, body) = split(&resp);
        assert_eq!(status, "HTTP/1.1 206 Partial Content");
        assert!(head.contains("Content-Range: bytes 2-5/10"), "{head}");
        assert!(head.contains("Content-Length: 4"), "{head}");
        assert_eq!(body, b"2345");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn wire_single_byte_open_ended_and_suffix() {
        let dir = fixture();
        let (_, head, body) = split(&serve_once(
            &dir,
            "GET /a.bin HTTP/1.1\r\nHost: t\r\nRange: bytes=7-7\r\n\r\n",
        ));
        assert!(
            head.contains("Content-Length: 1") && head.contains("bytes 7-7/10"),
            "{head}"
        );
        assert_eq!(body, b"7");
        let (_, _, body) = split(&serve_once(
            &dir,
            "GET /a.bin HTTP/1.1\r\nHost: t\r\nRange: bytes=8-\r\n\r\n",
        ));
        assert_eq!(body, b"89");
        let (status, head, body) = split(&serve_once(
            &dir,
            "GET /a.bin HTTP/1.1\r\nHost: t\r\nRange: bytes=-3\r\n\r\n",
        ));
        assert_eq!(status, "HTTP/1.1 206 Partial Content");
        assert!(head.contains("Content-Range: bytes 7-9/10"), "{head}");
        assert_eq!(body, b"789");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn wire_unsatisfiable_is_416_not_whole_file() {
        let dir = fixture();
        let (status, head, body) = split(&serve_once(
            &dir,
            "GET /a.bin HTTP/1.1\r\nHost: t\r\nRange: bytes=10-\r\n\r\n",
        ));
        assert_eq!(status, "HTTP/1.1 416 Range Not Satisfiable");
        assert!(head.contains("Content-Range: bytes */10"), "{head}");
        assert!(body.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn wire_without_range_is_full_file() {
        let dir = fixture();
        let (status, head, body) =
            split(&serve_once(&dir, "GET /a.bin HTTP/1.1\r\nHost: t\r\n\r\n"));
        assert_eq!(status, "HTTP/1.1 200 OK");
        assert!(head.contains("Content-Length: 10"), "{head}");
        assert_eq!(body, b"0123456789");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod batch_tests {
    use super::*;

    /// 批量转换认三种录制格式，不分大小写；别的扩展名和没有扩展名的都不算
    #[test]
    fn recognises_three_recording_formats() {
        for p in ["a.mcap", "b.MCAP", "c.bag", "d.Db3", "e.db3"] {
            assert!(is_recording_file(std::path::Path::new(p)), "{p}");
        }
        for p in ["x.txt", "y.xvp", "z.mcap.bak", "mcap", "noext"] {
            assert!(!is_recording_file(std::path::Path::new(p)), "{p}");
        }
    }
}

/// X6.1：MCP stdio 服务（协议与工具在 xv-mcp）。每行一条 JSON-RPC 消息；Ctrl+D 结束。
fn cmd_mcp(_args: &[String]) -> Result<String, CliError> {
    use std::io::BufRead;
    let stdin = std::io::stdin();
    let mut store = xv_mcp::PackageStore::default();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let Ok(msg) = serde_json::from_str::<serde_json::Value>(&line) else {
            // 单行坏 JSON：按协议回一个 parse error（有 id 才回）
            eprintln!("xvdata mcp：这一行不是合法 JSON（忽略）");
            continue;
        };
        if let Some(reply) = xv_mcp::handle_request(&msg, &mut store) {
            println!("{}", serde_json::to_string(&reply).unwrap_or_default());
        }
    }
    Ok(String::new())
}
