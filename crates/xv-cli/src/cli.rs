//! 命令行外壳（R4）：错误的种类与退出码、命令一览（帮助与补全脚本的唯一来源）、补全。
//!
//! 退出码：成功 0；用法错误 2（参数不对、缺值、命令不认识）；数据错误 1（文件不存在、转换失败、
//! 校验不过）。被中断（Ctrl+C）由系统按信号结束进程，shell 里看到的是 130，不用自己处理。

/// 一次命令行调用的失败。
#[derive(Debug)]
pub enum CliError {
    /// 用法错误（退出码 2）：命令行本身不对——缺参数、值不合法、命令不认识。
    Usage(String),
    /// 数据错误（退出码 1）：命令行没问题，是数据或环境的问题。
    Data(String),
}

impl CliError {
    pub fn usage(msg: impl Into<String>) -> Self {
        CliError::Usage(msg.into())
    }

    pub fn data(msg: impl Into<String>) -> Self {
        CliError::Data(msg.into())
    }
}

/// 库函数返回的错误文字一律是数据错误；命令行解析里的用法错误要显式写 `CliError::usage`。
impl From<String> for CliError {
    fn from(msg: String) -> Self {
        CliError::Data(msg)
    }
}

/// 一个选项：长名必有，短名可无；`value` 非空表示要带一个值。
#[derive(Debug, PartialEq, Eq)]
pub struct Flag {
    pub short: &'static str,
    pub long: &'static str,
    /// 值在帮助里的写法；空 = 不带值的开关
    pub value: &'static str,
    /// 取值有限的选项列出全部取值（补全用）；空 = 不限
    pub choices: &'static [&'static str],
    pub help: &'static str,
}

/// 带子命令的命令（sidecar）里的一级子命令。
#[derive(Debug, PartialEq, Eq)]
pub struct Sub {
    pub name: &'static str,
    pub args: &'static str,
    pub summary: &'static str,
}

/// 一条命令：帮助与补全都从这张表出。
#[derive(Debug, PartialEq, Eq)]
pub struct Command {
    pub name: &'static str,
    /// 位置参数的写法（帮助里「用法」那一行）
    pub args: &'static str,
    pub summary: &'static str,
    pub detail: &'static str,
    pub flags: &'static [Flag],
    /// 这条命令也接受 VIDEO_FLAGS（convert / convert-batch）
    pub video_flags: bool,
    /// 一级子命令（只有 sidecar 用）
    pub subs: &'static [Sub],
    /// 第一个位置参数的取值有限时列出全部（只有 completion 用）
    pub arg_choices: &'static [&'static str],
}

/// 子命令排在第一个词的命令（其余带子命令的命令第一个位置参数是包路径）。
const SUBS_FIRST: &[&str] = &["ext"];

/// 选项的别名：补全与帮助里提到，解析时各命令自己认。
pub const ALIASES: &[(&str, &str)] = &[("--video-codec", "--codec"), ("--bw", "--bandwidth")];

impl Command {
    /// 全部选项（命令自己的，加上共用的视频参数）。
    pub fn all_flags(&self) -> Vec<&'static Flag> {
        let mut out: Vec<&'static Flag> = self.flags.iter().collect();
        if self.video_flags {
            out.extend(VIDEO_FLAGS.iter());
        }
        out
    }

    /// 这个词是不是本命令的选项（认长名、短名与别名）。
    fn flag_of(&self, word: &str) -> Option<&'static Flag> {
        let word = ALIASES
            .iter()
            .find(|(alias, _)| *alias == word)
            .map(|(_, long)| *long)
            .unwrap_or(word);
        self.all_flags()
            .into_iter()
            .find(|f| f.long == word || (!f.short.is_empty() && f.short == word))
    }
}

const fn flag(
    short: &'static str,
    long: &'static str,
    value: &'static str,
    help: &'static str,
) -> Flag {
    Flag {
        short,
        long,
        value,
        choices: &[],
        help,
    }
}

const fn choice(
    long: &'static str,
    value: &'static str,
    choices: &'static [&'static str],
    help: &'static str,
) -> Flag {
    Flag {
        short: "",
        long,
        value,
        choices,
        help,
    }
}

/// 转换与批量转换共用的视频参数
const VIDEO_FLAGS: &[Flag] = &[
    choice(
        "--compression",
        "fast|balanced|compact",
        &["fast", "balanced", "compact"],
        "无损块压缩档位（默认 balanced），不会开启视频转码",
    ),
    flag(
        "",
        "--video",
        "",
        "开启视频转码：相机话题编码成 HEVC / H.264 视频轨（需要 ffmpeg）",
    ),
    flag(
        "",
        "--ffmpeg",
        "ffmpeg路径",
        "ffmpeg 可执行文件（默认在 PATH 上找；也可以用环境变量 XV_FFMPEG）",
    ),
    choice(
        "--profile",
        "archival|standard|bandwidth|tiny",
        &["archival", "standard", "bandwidth", "tiny"],
        "码率档位（默认 standard）；下面的显式参数优先",
    ),
    choice(
        "--codec",
        "hevc|avc",
        &["hevc", "avc"],
        "视频编码（默认 hevc）；别名 --video-codec",
    ),
    flag("", "--crf", "N", "质量：0 无损，越小越清晰、体积越大"),
    flag(
        "",
        "--preset",
        "P",
        "编码器 preset（如 medium / fast / slow）",
    ),
    flag(
        "",
        "--max-width",
        "N",
        "输出画面的最大宽度（像素，等比缩放）；0 = 不限",
    ),
    flag("", "--gop", "SEC", "两个关键帧之间的秒数（默认 2）"),
    choice(
        "--jpeg-policy",
        "keep|transcode",
        &["keep", "transcode"],
        "JPEG 图片原样保留（默认）或解码后重编码进视频轨",
    ),
];

const SHELLS: &[&str] = &["bash", "zsh", "fish", "powershell"];

pub const COMMANDS: &[Command] = &[
    Command {
        name: "convert",
        args: "<in.mcap|.bag|.db3> -o <out-dir>",
        summary: "把录制转换成 XVP 包",
        detail: "MCAP、ROS 1 的 .bag、ROS 2 的 .db3 都能转。默认只转结构化数据（压缩图片原样保留）。",
        flags: &[
            flag("-o", "--output", "out-dir", "输出目录（必需）"),
            choice("--format", "dir|bundle|both", &["dir", "bundle", "both"], "目录包、单文件 .xvp，或两者都要（默认 dir）"),
            flag("", "--force", "", "输出目录已有内容时覆盖"),
        ],
        video_flags: true,
        subs: &[],
        arg_choices: &[],
    },
    Command {
        name: "bundle",
        args: "<pkg-dir> -o <file.xvp>",
        summary: "把已有目录包流式封装成单文件 XVP",
        detail: "保留相机预览、附件和随包文件。禁止覆盖已有文件。",
        flags: &[flag("-o","--output","file.xvp","单文件输出路径")],
        video_flags: false,
        subs: &[],
        arg_choices: &[],
    },
    Command {
        name: "convert-batch",
        args: "<in-dir> -o <out-dir>",
        summary: "目录下的录制批量转换",
        detail: "输入目录里的每个 .mcap / .bag / .db3 转成输出目录下的同名包，多线程并行，已经转过的跳过。",
        flags: &[
            flag("-o", "--output", "out-dir", "输出目录（必需）"),
            flag("", "--jobs", "N", "并发数（默认 = CPU 核数）"),
            flag("", "--force", "", "已经转过的也重转"),
        ],
        video_flags: true,
        subs: &[],
        arg_choices: &[],
    },
    Command {
        name: "inspect",
        args: "<pkg-dir|pkg.xvp>",
        summary: "看包的概况",
        detail: "时间范围、通道 / schema / 轨道 / 块的数量，每条轨道的压缩比。",
        flags: &[
            flag("", "--json", "", "输出一行 JSON（字段与 manifest 对齐）"),
            flag("", "--verify", "", "顺带校验块头 CRC（单文件包校验条目 CRC）"),
        ],
        video_flags: false,
        subs: &[],
        arg_choices: &[],
    },
    Command {
        name: "export",
        args: "<pkg> --channel N -o <out>",
        summary: "导出通道数据",
        detail: "按时间窗导出一个通道的消息，CSV 或 JSONL；表达式语法见文档的查询一节。",
        flags: &[
            flag("", "--channel", "N", "通道 ID（必需）"),
            flag("", "--t0", "NS", "时间窗起点（纳秒时间戳，默认包的开头）"),
            flag("", "--t1", "NS", "时间窗终点（默认包的结尾）"),
            flag("", "--path", "a.b.0.c", "数值字段路径（默认 __size）"),
            flag("", "--filter", "EXPR", "过滤表达式（留空 = 全部）"),
            choice("--fmt", "csv|jsonl|parquet", &["csv", "jsonl", "parquet"], "输出格式（默认 csv）"),
            flag("-o", "--output", "out", "输出文件（必需）"),
        ],
        video_flags: false,
        subs: &[],
        arg_choices: &[],
    },
    Command {
        name: "export-mcap",
        args: "<pkg-dir|pkg.xvp> -o <out.mcap>",
        summary: "把包导出成 MCAP",
        detail: "把一个 XVP 包（或一段时间窗、一组话题）导出成标准 MCAP 文件。默认保留消息字节和 schema。使用字段脱敏策略时，只保留策略指定的话题和字段。视频和图像轨不参与导出。",
        flags: &[
            flag("", "--t0", "NS", "时间窗起点（纳秒时间戳，默认包的开头）"),
            flag("", "--t1", "NS", "时间窗终点（默认包的结尾）"),
            flag("", "--topics", "a,b,c", "话题清单（逗号分隔；缺省 = 全部非视频通道）"),
            flag("", "--strip-metadata", "", "省略源通道元数据、附加元数据与附件；保留话题名、模式和消息内容"),
            flag("", "--redact-json", "policy.json", "由 JSON 对象指定话题及保留的 JSON Pointer 路径列表。数组用 * 匹配各元素。脱敏移除 schema、源元数据和附件，只写入新路径。不能与 --topics 同用。"),
            flag("", "--redact-fields", "policy.json", "沿用 JSON Pointer 白名单。支持 JSON、ROS1 .msg、ROS2 .msg 的普通 CDR1/CDR2、ROS2 IDL 的 CDR1/CDR2（含 PL_CDR 和 PL_CDR2），以及带 FileDescriptorSet 的 Protobuf。所选通道统一写为无 schema 的 JSON，省略源元数据与附件。二进制消息和定义各限 4 MiB；只写入新路径。不能与 --redact-json 或 --topics 同用。"),
            flag("-o", "--output", "out.mcap", "输出文件（必需）"),
        ],
        video_flags: false,
        subs: &[],
        arg_choices: &[],
    },
    Command {
        name: "mcp",
        args: "",
        summary: "起 MCP stdio 服务",
        detail: "以 Model Context Protocol（stdio 传输）把本地包的只读工具面提供给 AI 客户端：open / list_channels / series / query / export_clip / make_layout。每行一条 JSON-RPC 消息；Ctrl+D 结束。配置进 Claude 等 MCP 客户端时命令填 xvdata，参数填 [\"mcp\"]。",
        flags: &[],
        video_flags: false,
        subs: &[],
        arg_choices: &[],
    },
    Command {
        name: "serve",
        args: "<dir>",
        summary: "起本地 HTTP 服务",
        detail: "给网页查看器提供包目录：支持按字节区间取数（Range）、跨域头，可选弱网模拟。只监听本机（127.0.0.1）。",
        flags: &[
            flag("-p", "--port", "N", "监听端口（默认 8080）"),
            flag("", "--delay-ms", "N", "每个请求附加的延迟（弱网模拟）"),
            flag("", "--bandwidth", "KB/s", "带宽上限（弱网模拟）；别名 --bw"),
        ],
        video_flags: false,
        subs: &[],
        arg_choices: &[],
    },
    Command {
        name: "validate",
        args: "<pkg-dir|pkg.xvp> [--source recording]",
        summary: "校验包完整性",
        detail: "结构引用不越界、时间单调、逐块 CRC；precompress 生成的 .gz 邻居一并核对。",
        flags: &[flag("","--source","recording","逐字节核对原录制 SHA-256"),flag(
            "",
            "--conformance",
            "dir",
            "不校验单个包，改为跑目录里的格式一致性向量（第三方实现照着自测）",
        )],
        video_flags: false,
        subs: &[],
        arg_choices: &[],
    },
    Command {
        name: "verify",
        args: "<pkg-dir|pkg.xvp> [--source recording]",
        summary: "校验包完整性（同 validate）",
        detail: "结构引用不越界、时间单调、逐块 CRC；precompress 生成的 .gz 邻居一并核对。",
        flags: &[flag("","--source","recording","逐字节核对原录制 SHA-256"),flag(
            "",
            "--conformance",
            "dir",
            "不校验单个包，改为跑目录里的格式一致性向量（第三方实现照着自测）",
        )],
        video_flags: false,
        subs: &[],
        arg_choices: &[],
    },

    Command {
        name: "benchmark",
        args: "<pkg-dir|pkg.xvp>",
        summary: "测量打开和读取延迟",
        detail: "输出 JSON，记录打开和索引就绪时间，交错读取最多 64 个块各自的前 64 KiB。计时单位为纳秒，保留系统缓存，不代表解码或网络性能。",
        flags: &[],
        video_flags: false, subs: &[], arg_choices: &[],
    },
    Command {
        name: "repair",
        args: "<file.xvp> -o <new.xvp>",
        summary: "重建丢失的单文件中央目录",
        detail: "只支持本地条目完整且尾部中央目录截断的原始 XVP 单文件。拒绝已追加随包文件的多代目录和负载损坏。校验全部通过后才发布新文件，保留输入。",
        flags: &[flag("-o","--output","new.xvp","新文件路径，禁止覆盖")],
        video_flags: false, subs: &[], arg_choices: &[],
    },
    Command {
        name: "sidecar",
        args: "<pkg.xvp> <list|get|set|rm> …",
        summary: "单文件包的随包文件",
        detail: "标注、布局、机器人模型这类随包走的文件：列出来、取出来、放进去、删掉。只重写文件尾部。",
        flags: &[flag("-o", "--output", "out", "get 时写到哪个文件（默认打印到标准输出）")],
        video_flags: false,
        subs: &[
            Sub {
                name: "list",
                args: "",
                summary: "列出全部条目",
            },
            Sub {
                name: "get",
                args: "<name> [-o <out>]",
                summary: "取出一个条目",
            },
            Sub {
                name: "set",
                args: "<name>=<file> …",
                summary: "放入文件（同名的旧条目被替换）",
            },
            Sub {
                name: "rm",
                args: "<name> …",
                summary: "删除条目",
            },
        ],
        arg_choices: &[],
    },
    Command {
        name: "ext",
        args: "<pack|validate|list|install|remove> …",
        summary: "扩展包（.xvext）",
        detail: "查看器扩展的打包、校验，以及对着静态注册表列出、安装、移除。装进本机的一个目录（默认 ~/.xvdata/extensions），目录里同时生成一份 index.json（带 sha256），用静态服务器提供出去就能当注册表给查看器用。",
        flags: &[
            flag("-o", "--output", "out", "pack：输出文件（默认 <目录名>.xvext）"),
            flag("", "--registry", "url", "注册表地址（静态 JSON，本机路径或 http(s) 地址）"),
            flag("", "--dir", "dir", "扩展目录（默认 ~/.xvdata/extensions，或 $XV_EXT_DIR）"),
            flag("", "--sha256", "hex", "install：核对下载内容的 sha256"),
        ],
        video_flags: false,
        subs: &[
            Sub {
                name: "pack",
                args: "<dir> [-o out.xvext]",
                summary: "把一个目录打成扩展包（manifest.json 在根下）",
            },
            Sub {
                name: "validate",
                args: "<file.xvext>",
                summary: "校验扩展包：清单、入口文件、条目名",
            },
            Sub {
                name: "list",
                args: "[--registry url] [--dir dir]",
                summary: "列出注册表里的（或已安装的）扩展",
            },
            Sub {
                name: "install",
                args: "<name|url|file> [--registry url] [--dir dir] [--sha256 hex]",
                summary: "安装：按名字从注册表装（核对 sha256），或给地址 / 本地文件",
            },
            Sub {
                name: "remove",
                args: "<name> [--dir dir]",
                summary: "移除一个已安装的扩展",
            },
        ],
        arg_choices: &[],
    },
    Command {
        name: "precompress",
        args: "<dir>",
        summary: "部署前预压缩索引",
        detail: "把目录（含子目录）里的 index.bin、manifest.json 压成 .gz 邻居；xvdata serve 与 nginx 的 gzip_static 直接发它。",
        flags: &[flag("", "--force", "", "已有 .gz 也重做")],
        video_flags: false,
        subs: &[],
        arg_choices: &[],
    },
    Command {
        name: "completion",
        args: "<bash|zsh|fish|powershell>",
        summary: "生成命令行补全脚本",
        detail: "把输出写进 shell 的补全目录，或者 `source <(xvdata completion bash)`。",
        flags: &[],
        video_flags: false,
        subs: &[],
        arg_choices: SHELLS,
    },
];

const VERSION: &str = env!("CARGO_PKG_VERSION");

pub fn version_line() -> String {
    format!("xvdata {VERSION}")
}

pub fn find(name: &str) -> Option<&'static Command> {
    COMMANDS.iter().find(|c| c.name == name)
}

/// 主帮助（stdout）。
pub fn main_help() -> String {
    let mut out = format!(
        "xvdata {VERSION} —— 机器人录制的转换、回放与查看\n\n用法：xvdata <命令> [参数]\n\n命令：\n"
    );
    for c in COMMANDS {
        let head = format!("  {} {}", c.name, c.args);
        out.push_str(&format!("{head:<52} {}\n", c.summary));
    }
    out.push_str(
        "\n选项：\n  -h, --help     这份帮助；`xvdata <命令> --help` 看某个命令的\n  -V, --version  版本号\n\n\
         退出码：0 成功；2 用法错误；1 数据错误（文件不存在、转换失败、校验不过）\n",
    );
    out
}

/// 某个命令的帮助（stdout）。参数写法那行把选项摊开，方便照抄。
pub fn command_help(name: &str) -> Option<String> {
    let c = find(name)?;
    let mut out = format!("用法：xvdata {} {}\n\n{}\n\n", c.name, c.args, c.detail);
    if !c.subs.is_empty() {
        out.push_str("子命令：\n");
        for s in c.subs {
            let head = format!("  {} {}", s.name, s.args);
            out.push_str(&format!("{head:<44} {}\n", s.summary));
        }
        out.push('\n');
    }
    let flags = c.all_flags();
    if !flags.is_empty() {
        out.push_str("选项：\n");
        let lefts: Vec<String> = flags
            .iter()
            .map(|f| match (f.short, f.value) {
                ("", "") => format!("      {}", f.long),
                ("", v) => format!("      {} <{}>", f.long, v),
                (s, "") => format!("  {}, {}", s, f.long),
                (s, v) => format!("  {}, {} <{}>", s, f.long, v),
            })
            .collect();
        // 左边全是 ASCII，按字符数对齐就是终端里的样子
        let width = lefts.iter().map(String::len).max().unwrap_or(0);
        for (left, f) in lefts.iter().zip(flags) {
            out.push_str(&format!("{left:<width$}  {}\n", f.help, width = width));
        }
    }
    Some(out)
}

/// 命令表的机器可读形式（文档站的命令行参考从它生成：`xvdata __commands`）。
/// 与帮助、补全出自同一张表；文案是中文，英文文档另配翻译表（docs-site/scripts/data/cli-en.json）。
pub fn table_json() -> serde_json::Value {
    let flag = |f: &Flag| {
        serde_json::json!({
            "short": f.short,
            "long": f.long,
            "value": f.value,
            "choices": f.choices,
            "help": f.help,
        })
    };
    serde_json::json!({
        "version": VERSION,
        "commands": COMMANDS
            .iter()
            .map(|c| {
                serde_json::json!({
                    "name": c.name,
                    "args": c.args,
                    "summary": c.summary,
                    "detail": c.detail,
                    "flags": c.all_flags().iter().map(|f| flag(f)).collect::<Vec<_>>(),
                    "subs": c.subs
                        .iter()
                        .map(|s| serde_json::json!({ "name": s.name, "args": s.args, "summary": s.summary }))
                        .collect::<Vec<_>>(),
                })
            })
            .collect::<Vec<_>>(),
        "aliases": ALIASES,
    })
}

/// 还没开始执行命令就有的结果：打印一段文字，正常退出（0）或用法错误（2）。
#[derive(Debug, PartialEq, Eq)]
pub enum Handled {
    /// 标准输出，退出码 0
    Print(String),
    /// 标准错误，退出码 2
    Usage(String),
}

/// 一进命令行先处理的全局情况：没有参数、`-h` / `--help`、`-V` / `--version`、不认识的命令、
/// `<命令> --help`。都没碰上就返回要执行的命令。
pub fn entry(args: &[String]) -> Result<&'static Command, Handled> {
    let Some(first) = args.first() else {
        return Err(Handled::Usage(format!("缺少命令。\n\n{}", main_help())));
    };
    match (first.as_str(), args.len()) {
        ("-h" | "--help", 1) => return Err(Handled::Print(main_help())),
        ("-V" | "--version" | "version", 1) => return Err(Handled::Print(version_line())),
        _ => {}
    }
    let cmd = find(first).ok_or_else(|| {
        Handled::Usage(format!(
            "不认识的命令：{first}\n\n运行 `xvdata --help` 看命令列表。"
        ))
    })?;
    if args[1..].iter().any(|a| a == "-h" || a == "--help") {
        return Err(Handled::Print(
            command_help(cmd.name).expect("命令在表里就有帮助"),
        ));
    }
    Ok(cmd)
}

// ---------------------------------------------------------------- 补全

/// `xvdata __complete <已写完的各个词…>`：给出下一个词的全部候选，一行一个，不做前缀过滤
/// （前缀由 shell 自己比）。`words` 是命令名之后、当前词之前的词。
pub fn candidates(words: &[&str]) -> Vec<String> {
    let Some((cmd, rest)) = words.split_first() else {
        return COMMANDS.iter().map(|c| c.name.to_string()).collect();
    };
    let Some(c) = find(cmd) else {
        return Vec::new();
    };
    // 上一个词是带值的选项：候选是它的取值；取值不限的交给文件名补全
    if let Some(prev) = rest.last() {
        if let Some(f) = c.flag_of(prev) {
            if !f.value.is_empty() {
                return f.choices.iter().map(|s| s.to_string()).collect();
            }
        }
    }
    if !c.subs.is_empty() {
        // 子命令排在第一个词的（ext）；sidecar 是第一个位置参数为包路径、第二个词才是子命令
        let sub_at = if SUBS_FIRST.contains(&c.name) { 0 } else { 1 };
        return if rest.len() == sub_at {
            c.subs.iter().map(|s| s.name.to_string()).collect()
        } else if SUBS_FIRST.contains(&c.name) && rest.len() == sub_at + 1 {
            // 子命令之后给选项（位置参数交给文件名补全）
            c.all_flags().iter().map(|f| f.long.to_string()).collect()
        } else {
            Vec::new()
        };
    }
    if rest.is_empty() && !c.arg_choices.is_empty() {
        return c.arg_choices.iter().map(|s| s.to_string()).collect();
    }
    let mut out: Vec<String> = c.all_flags().iter().map(|f| f.long.to_string()).collect();
    out.extend(
        ALIASES
            .iter()
            .filter(|(_, long)| c.flag_of(long).is_some())
            .map(|(alias, _)| alias.to_string()),
    );
    out.extend(
        c.all_flags()
            .iter()
            .filter(|f| !f.short.is_empty())
            .map(|f| f.short.to_string()),
    );
    out
}

/// 四种 shell 的补全脚本。脚本都很薄：候选都来自同一条 `xvdata __complete`，
/// 所以命令和选项变了只需要改 COMMANDS 这张表。
pub fn completion_script(shell: &str) -> Option<&'static str> {
    Some(match shell {
        "bash" => {
            "# bash 补全：xvdata（`xvdata completion bash` 生成，不要手改）\n\
             # 用法：source <(xvdata completion bash)，或把这段写进 ~/.bash_completion\n\
             _xvdata() {\n\
             \x20   local cur words out IFS=$'\\n'\n\
             \x20   COMPREPLY=()\n\
             \x20   cur=\"${COMP_WORDS[COMP_CWORD]}\"\n\
             \x20   # 命令名之后、当前词之前的各个词\n\
             \x20   words=(\"${COMP_WORDS[@]:1:$((COMP_CWORD - 1))}\")\n\
             \x20   out=$(xvdata __complete \"${words[@]}\" 2>/dev/null)\n\
             \x20   [[ -n $out ]] && COMPREPLY=($(compgen -W \"$out\" -- \"$cur\"))\n\
             \x20   return 0\n\
             }\n\
             # 没有候选时退回文件名补全（位置参数都是路径）\n\
             complete -o default -F _xvdata xvdata\n"
        }
        "zsh" => {
            "#compdef xvdata\n\
             # zsh 补全：xvdata（`xvdata completion zsh` 生成，不要手改）\n\
             # 用法：存进 $fpath 里某个目录下的 _xvdata 文件；或 source <(xvdata completion zsh)\n\
             _xvdata() {\n\
             \x20   local -a completions prev\n\
             \x20   # words[1] 是命令名本身；当前词是 words[CURRENT]\n\
             \x20   prev=(\"${(@)words[2,CURRENT-1]}\")\n\
             \x20   completions=(\"${(@f)$(xvdata __complete \"${prev[@]}\" 2>/dev/null)}\")\n\
             \x20   if (( ${#completions[@]} )); then\n\
             \x20     compadd -a completions\n\
             \x20   else\n\
             \x20     _files\n\
             \x20   fi\n\
             }\n\
             compdef _xvdata xvdata\n"
        }
        "fish" => {
            "# fish 补全：xvdata（`xvdata completion fish` 生成，不要手改）\n\
             # 用法：xvdata completion fish > ~/.config/fish/completions/xvdata.fish\n\
             function __xvdata_complete\n\
             \x20   # 命令名之后、当前词之前的各个词\n\
             \x20   set -l tokens (commandline -opc)\n\
             \x20   xvdata __complete $tokens 2>/dev/null\n\
             end\n\
             # 不加 -f：位置参数是文件路径，仍然给文件名补全\n\
             complete -c xvdata -a \"(__xvdata_complete)\"\n"
        }
        "powershell" => {
            "# PowerShell 补全：xvdata（`xvdata completion powershell` 生成，不要手改）\n\
             # 用法：写进 $PROFILE（notepad $PROFILE），或放进脚本目录\n\
             Register-ArgumentCompleter -CommandName 'xvdata' -ScriptBlock {\n\
             \x20   param($wordToComplete, $commandAst, $cursorPosition)\n\
             \x20   # 命令名之后、当前词之前的各个词（行尾多出来的空项和没写完的当前词都去掉）\n\
             \x20   $prev = @($commandAst.CommandElements | Select-Object -Skip 1 | ForEach-Object { \"$_\" })\n\
             \x20   if ($prev.Count -gt 0 -and ($prev[-1] -eq '' -or $prev[-1] -eq $wordToComplete)) {\n\
             \x20       $prev = @($prev | Select-Object -SkipLast 1)\n\
             \x20   }\n\
             \x20   xvdata __complete @prev 2>$null |\n\
             \x20       Where-Object { $_ -like \"$wordToComplete*\" } |\n\
             \x20       ForEach-Object { [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_) }\n\
             }\n"
        }
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn help_lists_every_command_and_its_flags() {
        let help = main_help();
        for c in COMMANDS {
            assert!(
                help.contains(&format!("\n  {} ", c.name)),
                "主帮助缺 {}",
                c.name
            );
            let h = command_help(c.name).expect("每个命令都有自己的帮助");
            assert!(h.starts_with(&format!("用法：xvdata {} {}", c.name, c.args)));
            for f in c.all_flags() {
                assert!(h.contains(f.long), "{} 的帮助缺 {}", c.name, f.long);
            }
        }
        assert!(help.contains("退出码"));
        assert!(version_line().starts_with("xvdata "));
        // 列举了取值的选项一定带值；带值的选项在帮助里写出了值的写法
        for c in COMMANDS {
            for f in c.all_flags() {
                if !f.choices.is_empty() {
                    assert!(
                        !f.value.is_empty(),
                        "{} {} 列了取值却是开关",
                        c.name,
                        f.long
                    );
                }
                if !f.value.is_empty() {
                    let h = command_help(c.name).unwrap();
                    assert!(
                        h.contains(&format!("<{}>", f.value)),
                        "{} 的帮助缺 {} 的值写法",
                        c.name,
                        f.long
                    );
                }
            }
        }
    }

    /// 文档站的命令行参考从 table_json 生成：每条命令、每个选项（含共用的视频参数）都得在
    #[test]
    fn table_json_covers_every_command_and_flag() {
        let t = table_json();
        let cmds = t["commands"].as_array().expect("commands 是数组");
        assert_eq!(cmds.len(), COMMANDS.len());
        for (c, jc) in COMMANDS.iter().zip(cmds) {
            assert_eq!(jc["name"], c.name);
            let flags = jc["flags"].as_array().expect("flags 是数组");
            assert_eq!(flags.len(), c.all_flags().len(), "{}", c.name);
            for f in flags {
                assert!(
                    f["long"].as_str().is_some_and(|l| l.starts_with("--")),
                    "{}",
                    c.name
                );
            }
            assert_eq!(jc["subs"].as_array().map(Vec::len), Some(c.subs.len()));
        }
    }

    #[test]
    fn flags_are_unique_per_command() {
        for c in COMMANDS {
            let mut longs: Vec<&str> = c.all_flags().iter().map(|f| f.long).collect();
            longs.sort_unstable();
            let n = longs.len();
            longs.dedup();
            assert_eq!(longs.len(), n, "{} 里有重复的选项", c.name);
        }
    }

    #[test]
    fn entry_handles_global_flags_and_unknown_commands() {
        assert!(matches!(entry(&[]), Err(Handled::Usage(_))));
        assert_eq!(entry(&["--help".into()]), Err(Handled::Print(main_help())));
        assert_eq!(entry(&["-V".into()]), Err(Handled::Print(version_line())));
        assert_eq!(
            entry(&["convert".into(), "--help".into()]),
            Err(Handled::Print(command_help("convert").unwrap()))
        );
        assert_eq!(
            entry(&["convert".into(), "a.mcap".into()]).map(|c| c.name),
            Ok("convert")
        );
        assert!(matches!(entry(&["nope".into()]), Err(Handled::Usage(_))));
    }

    #[test]
    fn candidates_follow_the_table() {
        let names: Vec<String> = COMMANDS.iter().map(|c| c.name.to_string()).collect();
        assert_eq!(candidates(&[]), names);
        let conv = candidates(&["convert"]);
        assert!(conv.contains(&"--video".to_string()) && conv.contains(&"-o".to_string()));
        assert!(
            conv.contains(&"--video-codec".to_string()),
            "别名也在候选里"
        );
        assert_eq!(
            candidates(&["convert", "a.mcap", "--format"]),
            ["dir", "bundle", "both"].map(String::from)
        );
        assert_eq!(
            candidates(&["convert", "--video-codec"]),
            ["hevc", "avc"].map(String::from)
        );
        assert!(
            candidates(&["convert", "--output"]).is_empty(),
            "取值不限的选项交给文件名补全"
        );
        assert_eq!(
            candidates(&["sidecar", "a.xvp"]),
            ["list", "get", "set", "rm"].map(String::from)
        );
        assert!(candidates(&["sidecar", "a.xvp", "get"]).is_empty());
        assert_eq!(
            candidates(&["completion"]),
            SHELLS.iter().map(|s| s.to_string()).collect::<Vec<_>>()
        );
        assert!(candidates(&["nope"]).is_empty());
    }

    #[test]
    fn completion_scripts_exist_and_delegate_to_complete() {
        for shell in SHELLS {
            let s = completion_script(shell).expect("每种 shell 都有脚本");
            assert!(
                s.contains("xvdata __complete"),
                "{shell} 的脚本没有走 __complete"
            );
        }
        assert!(completion_script("tcsh").is_none());
    }
}
