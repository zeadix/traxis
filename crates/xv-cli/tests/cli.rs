//! 命令行外壳的端到端（R4）：退出码、帮助、补全——跑的是真正的 xvdata 可执行文件。

use std::path::{Path, PathBuf};
use std::process::{Command, Output};

fn xv(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_xvdata"))
        .args(args)
        .output()
        .expect("能启动 xvdata")
}

fn code(o: &Output) -> i32 {
    o.status.code().expect("正常退出（不是被信号结束）")
}

fn stdout(o: &Output) -> String {
    String::from_utf8_lossy(&o.stdout).into_owned()
}

fn stderr(o: &Output) -> String {
    String::from_utf8_lossy(&o.stderr).into_owned()
}

fn repo_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

const COMMANDS: [&str; 12] = [
    "convert",
    "convert-batch",
    "inspect",
    "benchmark",
    "repair",
    "verify",
    "export",
    "serve",
    "validate",
    "sidecar",
    "precompress",
    "completion",
];

#[test]
fn version_and_help_go_to_stdout_with_zero() {
    for flag in ["--version", "-V", "version"] {
        let o = xv(&[flag]);
        assert_eq!(code(&o), 0, "{}", stderr(&o));
        assert_eq!(
            stdout(&o),
            format!("xvdata {}\n", env!("CARGO_PKG_VERSION"))
        );
        assert!(stderr(&o).is_empty());
    }
    for flag in ["--help", "-h"] {
        let o = xv(&[flag]);
        assert_eq!(code(&o), 0);
        assert!(stderr(&o).is_empty(), "{}", stderr(&o));
        let text = stdout(&o);
        assert!(text.starts_with("xvdata "));
        for c in COMMANDS {
            assert!(text.contains(&format!("\n  {c} ")), "主帮助缺 {c}");
        }
        assert!(text.contains("退出码"));
    }
}

#[test]
fn no_args_and_unknown_command_are_usage_errors() {
    let o = xv(&[]);
    assert_eq!(code(&o), 2);
    assert!(stdout(&o).is_empty(), "用法错误不往标准输出写");
    assert!(stderr(&o).contains("用法：xvdata <命令>"), "{}", stderr(&o));

    let o = xv(&["nope"]);
    assert_eq!(code(&o), 2);
    assert!(stdout(&o).is_empty());
    assert!(stderr(&o).contains("不认识的命令：nope"), "{}", stderr(&o));
    assert!(
        !stderr(&o).contains("用法：xvdata convert"),
        "不认识的命令只指路，不倒出整份帮助"
    );
}

#[test]
fn every_command_has_help_with_its_flags() {
    for c in COMMANDS {
        let o = xv(&[c, "--help"]);
        assert_eq!(code(&o), 0, "{c} --help 失败：{}", stderr(&o));
        let text = stdout(&o);
        assert!(
            text.starts_with(&format!("用法：xvdata {c} ")),
            "{c} 的帮助：{text}"
        );
        assert!(stderr(&o).is_empty());
    }
    let conv = stdout(&xv(&["convert", "--help"]));
    for f in [
        "-o, --output",
        "--format",
        "--force",
        "--video",
        "--profile",
        "--codec",
        "--crf",
        "--max-width",
    ] {
        assert!(conv.contains(f), "convert 的帮助缺 {f}");
    }
    let side = stdout(&xv(&["sidecar", "--help"]));
    for s in ["list", "get", "set", "rm"] {
        assert!(
            side.contains(&format!("\n  {s} ")),
            "sidecar 的帮助缺子命令 {s}"
        );
    }
    // --help 写在哪个位置都算：参数解析之前就看
    let o = xv(&["convert", "a.mcap", "--help"]);
    assert_eq!(code(&o), 0);
    assert!(stdout(&o).starts_with("用法：xvdata convert "));
}

#[test]
fn usage_errors_exit_with_2() {
    let tmp = std::env::temp_dir().join(format!("xv-cli-usage-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&tmp);
    let out = tmp.join("out.xvp");
    let out = out.to_str().unwrap();
    let cases: [(&[&str], &str); 10] = [
        (&["convert"], "缺少输入文件"),
        (&["convert", "a.mcap"], "缺少 -o 输出目录"),
        (&["convert", "a.mcap", "-o"], "--output 需要值"),
        (
            &["convert", "a.mcap", "-o", out, "--format", "zip"],
            "--format 取值 dir|bundle|both",
        ),
        (
            &["convert", "a.mcap", "-o", out, "--crf", "x"],
            "--crf 需要数值",
        ),
        (
            &["convert", "a.mcap", "-o", out, "--nope"],
            "未知参数：--nope",
        ),
        (&["export"], "缺少包路径"),
        (&["validate", "--conformance"], "放向量的目录"),
        (&["completion", "tcsh"], "不认识的 shell：tcsh"),
        (&["inspect", "--json", "--bogus"], "未知参数：--bogus"),
    ];
    for (args, want) in cases {
        let o = xv(args);
        assert_eq!(code(&o), 2, "xvdata {args:?} 应退出 2：{}", stderr(&o));
        assert!(stdout(&o).is_empty(), "xvdata {args:?} 不该往标准输出写");
        let e = stderr(&o);
        assert!(
            e.contains(want),
            "xvdata {args:?} 的报错里没有「{want}」：{e}"
        );
        assert!(e.contains("--help"), "用法错误要指到 --help：{e}");
    }
    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn data_errors_exit_with_1() {
    let missing = tmp_path("missing.mcap");
    let o = xv(&[
        "convert",
        missing.to_str().unwrap(),
        "-o",
        tmp_path("out").to_str().unwrap(),
    ]);
    assert_eq!(code(&o), 1, "{}", stderr(&o));
    assert!(stderr(&o).contains("输入文件不存在"), "{}", stderr(&o));

    let o = xv(&["inspect", tmp_path("no-such-package").to_str().unwrap()]);
    assert_eq!(code(&o), 1);
    assert!(stderr(&o).contains("路径不存在"), "{}", stderr(&o));

    let o = xv(&["validate", tmp_path("no-such-package").to_str().unwrap()]);
    assert_eq!(code(&o), 1);
    assert!(stderr(&o).contains("index.bin"), "{}", stderr(&o));
    // 数据错误不指 --help：命令行本身没错
    assert!(!stderr(&o).contains("--help"), "{}", stderr(&o));
}

fn tmp_path(name: &str) -> PathBuf {
    std::env::temp_dir().join(format!("xv-cli-data-{}-{name}", std::process::id()))
}

#[test]
fn validate_conformance_runs_the_vectors() {
    let dir = repo_dir().join("format/conformance");
    let o = xv(&["validate", "--conformance", dir.to_str().unwrap()]);
    assert_eq!(code(&o), 0, "{}", stderr(&o));
    assert!(stdout(&o).contains("一致性向量："), "{}", stdout(&o));
    assert!(stderr(&o).is_empty());

    // 向量目录不对：是数据问题（1），不是用法问题
    let o = xv(&[
        "validate",
        "--conformance",
        tmp_path("no-vectors").to_str().unwrap(),
    ]);
    assert_eq!(code(&o), 1);
}

#[test]
fn completion_scripts_and_candidates() {
    for shell in ["bash", "zsh", "fish", "powershell"] {
        let o = xv(&["completion", shell]);
        assert_eq!(code(&o), 0, "{}", stderr(&o));
        let script = stdout(&o);
        assert!(
            script.contains("xvdata __complete"),
            "{shell} 的脚本没有走 __complete"
        );
        assert!(
            script.contains(shell) || script.contains("xvdata"),
            "{shell} 的脚本是空的"
        );
    }
    let o = xv(&["completion"]);
    assert_eq!(code(&o), 2);
    assert!(
        stderr(&o).contains("bash | zsh | fish | powershell"),
        "{}",
        stderr(&o)
    );

    // 候选：命令名 → 各命令的选项 → 列举取值的选项给出取值
    let lines = |o: &Output| stdout(o).lines().map(str::to_string).collect::<Vec<_>>();
    let all = lines(&xv(&["__complete"]));
    for c in COMMANDS {
        assert!(all.contains(&c.to_string()), "命令候选缺 {c}");
    }
    let conv = lines(&xv(&["__complete", "convert"]));
    for f in [
        "-o",
        "--format",
        "--force",
        "--video",
        "--profile",
        "--video-codec",
    ] {
        assert!(conv.contains(&f.to_string()), "convert 的候选缺 {f}");
    }
    assert_eq!(
        lines(&xv(&["__complete", "convert", "a.mcap", "--format"])),
        ["dir", "bundle", "both"].map(String::from)
    );
    assert!(
        lines(&xv(&["__complete", "convert", "--output"])).is_empty(),
        "取值不限的选项不给候选"
    );
    assert_eq!(
        lines(&xv(&["__complete", "sidecar", "a.xvp"])),
        ["list", "get", "set", "rm"].map(String::from)
    );
    assert_eq!(
        lines(&xv(&["__complete", "completion"])),
        ["bash", "zsh", "fish", "powershell"].map(String::from)
    );
    assert!(lines(&xv(&["__complete", "nope"])).is_empty());
}

#[test]
fn convert_batch_takes_all_three_recording_formats() {
    let dir = tmp_path("xv_cli_batch_formats");
    let _ = std::fs::remove_dir_all(&dir);
    let inp = dir.join("in");
    let out = dir.join("out");
    std::fs::create_dir_all(inp.join("nested.mcap")).unwrap();
    let sample = std::fs::read(repo_dir().join("apps/web/public/convert-fixture.mcap")).unwrap();
    std::fs::write(inp.join("a.mcap"), &sample).unwrap();
    std::fs::write(inp.join("b.MCAP"), &sample).unwrap();
    std::fs::write(inp.join("notes.txt"), b"not a recording").unwrap();
    let o = xv(&[
        "convert-batch",
        inp.to_str().unwrap(),
        "-o",
        out.to_str().unwrap(),
    ]);
    assert_eq!(code(&o), 0, "{}", stderr(&o));
    // 不分大小写地认 .mcap；别的文件不管；只看这一层，不往 nested.mcap/ 里递归
    assert!(out.join("a.xvp/index.bin").exists(), "{}", stdout(&o));
    assert!(out.join("b.xvp/index.bin").exists(), "{}", stdout(&o));
    assert!(!out.join("notes.xvp").exists());
    assert!(!out.join("nested.xvp").exists());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn export_mcap_round_trips_a_converted_package() {
    // 转一份目录包 → export-mcap → MCAP 头尾魔数 + 至少一条消息（用 inspect 反查通道数）
    let dir = tmp_path("xv_cli_export_mcap");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let pkg = dir.join("pkg.xvp");
    let sample = std::fs::read(repo_dir().join("apps/web/public/convert-fixture.mcap")).unwrap();
    std::fs::write(&pkg, &sample).unwrap();
    // 单文件包 → 目录包（export-mcap 走目录包）
    let o = xv(&[
        "convert",
        pkg.to_str().unwrap(),
        "-o",
        dir.join("out").to_str().unwrap(),
    ]);
    assert_eq!(code(&o), 0, "{}", stderr(&o));
    let root = dir.join("out");
    assert!(root.join("index.bin").exists());
    let o = xv(&[
        "export-mcap",
        root.to_str().unwrap(),
        "-o",
        dir.join("out.mcap").to_str().unwrap(),
    ]);
    assert_eq!(code(&o), 0, "{}", stderr(&o));
    assert!(stdout(&o).contains("导出完成"), "{}", stdout(&o));
    let mcap = std::fs::read(dir.join("out.mcap")).unwrap();
    assert_eq!(&mcap[..8], b"\x89MCAP0\r\n");
    assert_eq!(&mcap[mcap.len() - 8..], b"\x89MCAP0\r\n");
    // 时间窗：t0 在全部消息之后 → 0 条消息也能出合法的空 MCAP
    let o = xv(&[
        "export-mcap",
        root.to_str().unwrap(),
        "--t0",
        "18000000000000000000",
        "-o",
        dir.join("empty.mcap").to_str().unwrap(),
    ]);
    assert!(code(&o) == 0 || code(&o) == 1, "{}", stderr(&o));
    let _ = std::fs::remove_dir_all(&dir);
}

// The synthetic arm mixes 20 Hz feedback, 10 Hz scene updates and one-shot
// metadata. Writing entire channels in sequence moves the MCAP clock backwards.
fn round_trip_arm(case: &str, flags: &[&str], start: u64, end: u64, expected: &[(&str, u64)]) {
    struct Scratch(PathBuf);
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    struct Packs<'a>(&'a Path);
    impl xv_query::PackBytes for Packs<'_> {
        fn pack_bytes(&self, path: &str) -> Result<Vec<u8>, String> {
            std::fs::read(self.0.join(path)).map_err(|err| err.to_string())
        }
    }

    let tmp = tmp_path(case);
    std::fs::create_dir(&tmp).unwrap();
    let scratch = Scratch(tmp);
    let src = repo_dir().join("apps/web/public/samples/arm");
    let mcap = scratch.0.join("arm.mcap");
    let dst = scratch.0.join("converted");
    let mut args = vec![
        "export-mcap",
        src.to_str().unwrap(),
        "-o",
        mcap.to_str().unwrap(),
    ];
    args.extend_from_slice(flags);
    let export = xv(&args);
    assert_eq!(code(&export), 0, "{}", stderr(&export));
    let convert = xv(&[
        "convert",
        mcap.to_str().unwrap(),
        "-o",
        dst.to_str().unwrap(),
    ]);
    assert_eq!(code(&convert), 0, "{}", stderr(&convert));
    let validate = xv(&["validate", dst.to_str().unwrap()]);
    assert_eq!(code(&validate), 0, "{}", stderr(&validate));

    let bytes = std::fs::read(dst.join("index.bin")).unwrap();
    let index = xv_format::PackageIndex::decode(&bytes).unwrap();
    assert_eq!((index.start_time_ns, index.end_time_ns), (start, end));
    assert_eq!(index.channels.len(), expected.len());
    let total: u64 = expected.iter().map(|(_, n)| n).sum();
    assert_eq!(
        index.blocks.iter().map(|b| b.message_count).sum::<u64>(),
        total
    );
    for &(topic, count) in expected {
        let channel = index.channels.iter().find(|ch| ch.topic == topic).unwrap();
        let mut seen = 0;
        let period = if topic == "/scene" {
            100_000_000
        } else {
            50_000_000
        };
        xv_query::channel_messages(
            &index,
            &Packs(&dst),
            channel.channel_id,
            0,
            u64::MAX,
            |t, _| {
                assert_eq!(t, start + seen * period, "{topic} sample {seen}");
                seen += 1;
                Ok(true)
            },
        )
        .unwrap();
        assert_eq!(seen, count, "{topic}");
    }
}

#[test]
fn export_mcap_interleaves_arm_topics() {
    round_trip_arm(
        "arm-full",
        &[],
        1_700_000_000_000_000_000,
        1_700_000_016_000_000_000,
        &[
            ("/joint_states", 321),
            ("/joint_commands", 321),
            ("/tf", 321),
            ("/robot_description", 1),
            ("/tf_static", 1),
            ("/gripper", 321),
            ("/wrench", 321),
            ("/scene", 161),
            ("/tool_pose", 321),
            ("/target_pose", 321),
        ],
    );
}

#[test]
fn export_mcap_interleaves_filtered_arm_topics_inclusive() {
    round_trip_arm(
        "arm-window",
        &[
            "--topics",
            "/joint_states,/scene,/tool_pose",
            "--t0",
            "1700000003000000000",
            "--t1",
            "1700000007000000000",
        ],
        1_700_000_003_000_000_000,
        1_700_000_007_000_000_000,
        &[("/joint_states", 81), ("/scene", 41), ("/tool_pose", 81)],
    );
}

#[test]
fn export_parquet_writes_magic_and_rows() {
    let dir = tmp_path("xv_cli_export_parquet");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let pkg = dir.join("pkg.xvp");
    let sample = std::fs::read(repo_dir().join("apps/web/public/convert-fixture.mcap")).unwrap();
    std::fs::write(&pkg, &sample).unwrap();
    let o = xv(&[
        "convert",
        pkg.to_str().unwrap(),
        "-o",
        dir.join("out").to_str().unwrap(),
    ]);
    assert_eq!(code(&o), 0, "{}", stderr(&o));
    let root = dir.join("out");
    // convert-fixture 里只有一个通道（id 1）
    let channel = "1";
    let out = dir.join("s.parquet");
    let o = xv(&[
        "export",
        root.to_str().unwrap(),
        "--channel",
        channel,
        "--fmt",
        "parquet",
        "-o",
        out.to_str().unwrap(),
    ]);
    assert_eq!(code(&o), 0, "{}", stderr(&o));
    assert!(stdout(&o).contains("写出"), "{}", stdout(&o));
    let pq = std::fs::read(&out).unwrap();
    assert_eq!(&pq[..4], b"PAR1");
    assert_eq!(&pq[pq.len() - 4..], b"PAR1");
    // 不认识的 fmt 还是用法错误
    let o = xv(&[
        "export",
        root.to_str().unwrap(),
        "--channel",
        channel,
        "--fmt",
        "xlsx",
        "-o",
        dir.join("x.xlsx").to_str().unwrap(),
    ]);
    assert_eq!(code(&o), 2);
    assert!(stderr(&o).contains("csv|jsonl|parquet"), "{}", stderr(&o));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn unchunked_no_summary_preserves_source_context_and_rejects_stale_cache() {
    fn put(buf: &mut Vec<u8>, s: &str) {
        buf.extend_from_slice(&(s.len() as u32).to_le_bytes());
        buf.extend_from_slice(s.as_bytes());
    }
    fn record(buf: &mut Vec<u8>, op: u8, body: &[u8]) {
        buf.push(op);
        buf.extend_from_slice(&(body.len() as u64).to_le_bytes());
        buf.extend_from_slice(body);
    }
    let dir = tmp_path("xv_unindexed");
    let input = dir.join("input");
    std::fs::create_dir_all(&input).unwrap();
    let src = input.join("run.mcap");
    let mut bytes = xv_record::MCAP_MAGIC.to_vec();
    let mut header = Vec::new();
    put(&mut header, "");
    put(&mut header, "synthetic");
    record(&mut bytes, 1, &header);
    let mut channel = 1u32.to_le_bytes().to_vec();
    put(&mut channel, "/test");
    put(&mut channel, "json");
    let mut kv = Vec::new();
    put(&mut kv, "unit");
    put(&mut kv, "rpm");
    channel.extend_from_slice(&(kv.len() as u32).to_le_bytes());
    channel.extend(&kv);
    record(&mut bytes, 4, &channel);
    let mut msg = vec![0; 22];
    msg[0] = 1;
    msg.extend_from_slice(br#"{"n":1}"#);
    record(&mut bytes, 5, &msg);
    let mut extras = vec![];
    let mut metadata = Vec::new();
    put(&mut metadata, "custom");
    metadata.extend_from_slice(&0u32.to_le_bytes());
    record(&mut extras, 0x0c, &metadata);
    let mut attachment = vec![0; 16];
    put(&mut attachment, "calibration");
    put(&mut attachment, "text/plain");
    attachment.extend_from_slice(&3u64.to_le_bytes());
    attachment.extend(b"abc");
    attachment.extend_from_slice(&0u32.to_le_bytes());
    record(&mut extras, 9, &attachment);
    bytes.extend(&extras);
    record(&mut bytes, 0x0f, &0u32.to_le_bytes());
    record(&mut bytes, 2, &[0; 20]);
    bytes.extend(xv_record::MCAP_MAGIC);
    std::fs::write(&src, &bytes).unwrap();
    let batch = || {
        xv(&[
            "convert-batch",
            input.to_str().unwrap(),
            "-o",
            dir.to_str().unwrap(),
        ])
    };
    let build = batch();
    assert_eq!(code(&build), 0, "{}", stderr(&build));
    let pkg = dir.join("run.xvp");
    let manifest: serde_json::Value =
        serde_json::from_slice(&std::fs::read(pkg.join("manifest.json")).unwrap()).unwrap();
    assert_eq!(manifest["message_count"], "1");
    assert_eq!(manifest["source"]["message_count"], "1");
    assert_eq!(manifest["source"]["channel_metadata"]["1"]["unit"], "rpm");
    assert_eq!(code(&batch()), 0);
    let export = dir.join("export.mcap");
    let result = xv(&[
        "export-mcap",
        pkg.to_str().unwrap(),
        "-o",
        export.to_str().unwrap(),
    ]);
    assert_eq!(code(&result), 0, "{}", stderr(&result));
    let saved = std::fs::read(export).unwrap();
    for field in [&channel, &extras] {
        assert!(saved.windows(field.len()).any(|slice| slice == field));
    }
    let bundle = dir.join("run.bundled.xvp");
    let file = bundle.to_str().unwrap();
    let seal = xv(&["bundle", pkg.to_str().unwrap(), "-o", file]);
    assert_eq!(code(&seal), 0, "{}", stderr(&seal));
    assert_ne!(code(&xv(&["bundle", pkg.to_str().unwrap(), "-o", file])), 0);
    let valid = xv(&["validate", file, "--source", src.to_str().unwrap()]);
    assert_eq!(code(&valid), 0, "{}", stderr(&valid));
    assert_eq!(code(&xv(&["inspect", file, "--verify"])), 0);
    let round = dir.join("bundled.mcap");
    let export = xv(&["export-mcap", file, "-o", round.to_str().unwrap()]);
    assert_eq!(code(&export), 0, "{}", stderr(&export));
    assert_eq!(std::fs::read(round).unwrap(), saved);
    let csv = dir.join("speed.csv");
    let values = xv(&[
        "export",
        file,
        "--channel",
        "1",
        "--path",
        "n",
        "-o",
        csv.to_str().unwrap(),
    ]);
    assert_eq!(code(&values), 0, "{}", stderr(&values));
    assert_eq!(std::fs::read_to_string(csv).unwrap().lines().count(), 2);
    assert_ne!(code(&xv(&["validate", file, "--source", file])), 0);
    let embedded = dir.join("embedded.xvp");
    let conversion = xv(&[
        "convert",
        src.to_str().unwrap(),
        "-o",
        embedded.to_str().unwrap(),
        "--format",
        "bundle",
    ]);
    assert_eq!(code(&conversion), 0, "{}", stderr(&conversion));
    assert!(embedded.is_file());
    assert!(!dir.join("embedded.bundle.xvp").exists());
    std::fs::write(pkg.join(xv_convert::MCAP_AUXILIARY), b"broken").unwrap();
    let result = xv(&[
        "export-mcap",
        pkg.to_str().unwrap(),
        "-o",
        dir.join("bad.mcap").to_str().unwrap(),
    ]);
    assert_ne!(code(&result), 0);
    let filtered_mcap = dir.join("stripped.mcap");
    let result = xv(&[
        "export-mcap",
        pkg.to_str().unwrap(),
        "--strip-metadata",
        "-o",
        filtered_mcap.to_str().unwrap(),
    ]);
    assert_eq!(code(&result), 0, "{}", stderr(&result));
    let filtered = std::fs::read(&filtered_mcap).unwrap();
    for field in [b"rpm".as_slice(), b"custom", b"calibration"] {
        assert!(!filtered.windows(field.len()).any(|slice| slice == field));
    }
    let filtered_pkg = dir.join("stripped-reopened");
    let result = xv(&[
        "convert",
        filtered_mcap.to_str().unwrap(),
        "-o",
        filtered_pkg.to_str().unwrap(),
    ]);
    assert_eq!(code(&result), 0, "{}", stderr(&result));
    let reopened: serde_json::Value =
        serde_json::from_slice(&std::fs::read(filtered_pkg.join("manifest.json")).unwrap())
            .unwrap();
    assert_eq!(reopened["message_count"], "1");
    bytes[30] ^= 1;
    std::fs::write(src, bytes).unwrap();
    assert_ne!(code(&batch()), 0);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn recover_only_an_intact_store_with_truncated_directory() {
    let tmp = tempfile::tempdir().unwrap();
    let src = repo_dir().join("apps/web/public/convert-fixture.mcap");
    let dir = tmp.path().join("dir");
    let pkg = tmp.path().join("good.xvp");
    let bad = tmp.path().join("broken.xvp");
    let new = tmp.path().join("restored.xvp");
    let args = ["repair", bad.to_str().unwrap(), "-o", new.to_str().unwrap()];
    for out in [
        xv(&[
            "convert",
            src.to_str().unwrap(),
            "-o",
            dir.to_str().unwrap(),
        ]),
        xv(&["bundle", dir.to_str().unwrap(), "-o", pkg.to_str().unwrap()]),
    ] {
        assert_eq!(code(&out), 0, "{}", stderr(&out));
    }
    for path in [&dir, &pkg] {
        let result = xv(&["benchmark", path.to_str().unwrap()]);
        assert_eq!(code(&result), 0, "{}", stderr(&result));
        let report: serde_json::Value = serde_json::from_slice(&result.stdout).unwrap();
        assert!(report["sample_count"].as_u64().unwrap() > 0);
        assert!(report["sample_bytes"].as_u64().unwrap() <= 64 * 65536);
        assert!(report["read_p95_ns"].as_u64() <= report["read_max_ns"].as_u64());
    }
    let original = std::fs::read(&pkg).unwrap();
    let footer = original.len() - 22;
    let cd = u32::from_le_bytes(original[footer + 16..footer + 20].try_into().unwrap()) as usize;
    for len in [cd, cd + 1, cd + 19, original.len() - 5] {
        std::fs::write(&bad, &original[..len]).unwrap();
        let out = xv(&args);
        assert_eq!(code(&out), 0, "{}", stderr(&out));
        assert_eq!(std::fs::read(&new).unwrap(), original);
        assert_eq!(
            code(&xv(&[
                "verify",
                new.to_str().unwrap(),
                "--source",
                src.to_str().unwrap()
            ])),
            0
        );
        assert_eq!(code(&xv(&args)), 1);
        assert_eq!(std::fs::read(&bad).unwrap(), original[..len]);
        std::fs::remove_file(&new).unwrap();
    }
    for pos in [0, 8, cd - 1, cd + 12] {
        let mut corrupted = original[..footer].to_vec();
        corrupted[pos] ^= 1;
        std::fs::write(&bad, &corrupted).unwrap();
        assert_eq!(code(&xv(&args)), 1);
        assert!(!new.exists());
    }
    std::fs::write(&bad, &original).unwrap();
    xv_bundle::patch_bundle_file(&bad, &[("custom.json", b"{}")], &[]).unwrap();
    let f = std::fs::OpenOptions::new().write(true).open(&bad).unwrap();
    f.set_len(f.metadata().unwrap().len() - 8).unwrap();
    drop(f);
    assert_eq!(code(&xv(&args)), 1);
    assert!(!new.exists());
}

#[test]
fn export_mcap_redacts_json_fields_without_publishing_failed_exports() {
    use xv_record::{McapRecorder, RecordOptions, RecordingChannel, RecordingMessage};

    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("source.mcap");
    let package = dir.path().join("package");
    let dest = dir.path().join("share.mcap");
    let policy = dir.path().join("policy.json");
    let mut rec = McapRecorder::<std::fs::File>::start(&source, RecordOptions::default()).unwrap();
    rec.add_schema(
        7,
        "source-secret",
        "jsonschema",
        br#"{"properties":{"secret":{"type":"string"}}}"#,
    )
    .unwrap();
    rec.add_channel_with_metadata(
        RecordingChannel {
            id: 1,
            schema_id: 7,
            topic: "/drive".into(),
            message_encoding: "json".into(),
            track_id: 0,
        },
        &std::collections::BTreeMap::from([("source-key".into(), "not for export".into())]),
    )
    .unwrap();
    rec.add_channel(RecordingChannel {
        id: 2,
        schema_id: 0,
        topic: "/opaque".into(),
        message_encoding: "custom".into(),
        track_id: 0,
    })
    .unwrap();
    for (i, (channel_id, data)) in [
        (
            1,
            br#"{"speed":7,"secret":"omit","actors":[{"id":12,"token":"omit"}]}"#.as_slice(),
        ),
        (2, b"opaque payload"),
        (1, br#"{"speed":8,"actors":[{"id":13},{"name":"omit"}]}"#),
        (1, br#"{"speed":9,"speed":20}"#),
    ]
    .into_iter()
    .enumerate()
    {
        let stamp = (i as u64 + 1) * 1_000_000_000;
        rec.record_message(RecordingMessage {
            channel_id,
            sequence: i as u32 + 100,
            log_time_ns: stamp,
            publish_time_ns: stamp - 25,
            data: data.to_vec(),
        })
        .unwrap();
    }
    rec.finish().unwrap();
    let convert = xv(&[
        "convert",
        source.to_str().unwrap(),
        "-o",
        package.to_str().unwrap(),
    ]);
    assert_eq!(code(&convert), 0, "{}", stderr(&convert));

    let export = |output: &std::path::Path, extra: &[&str]| {
        let mut flags = vec![
            "export-mcap",
            package.to_str().unwrap(),
            "--redact-json",
            policy.to_str().unwrap(),
            "-o",
            output.to_str().unwrap(),
        ];
        flags.extend_from_slice(extra);
        xv(&flags)
    };

    let good_rules = br#"{"/drive":["/speed","/actors/*/id"]}"#;
    std::fs::write(&policy, good_rules).unwrap();
    let result = export(&dest, &["--t1", "3000000000"]);
    assert_eq!(code(&result), 0, "{}", stderr(&result));
    let summary = xv_mcap::read_summary(&dest).unwrap();
    assert!(summary.schemas.is_empty());
    assert_eq!(summary.channels.len(), 1);
    assert_eq!(summary.channels[0].topic, "/drive");
    assert_eq!(summary.channels[0].schema_id, 0);
    assert!(summary.channels[0].metadata.is_empty());
    let mut stream = xv_mcap::MessageStream::open(&dest).unwrap();
    let first = stream.next_ref().unwrap().unwrap();
    assert_eq!(first.data, br#"{"actors":[{"id":12}],"speed":7}"#);
    assert_eq!(
        (first.sequence, first.log_time_ns, first.publish_time_ns),
        (100, 1_000_000_000, 999_999_975)
    );
    let second = stream.next_ref().unwrap().unwrap();
    assert_eq!(second.data, br#"{"actors":[{"id":13},null],"speed":8}"#);
    assert!(stream.next_ref().unwrap().is_none());
    drop(stream);
    let original_output = std::fs::read(&dest).unwrap();
    assert_eq!(code(&export(&dest, &["--t1", "3000000000"])), 1);
    assert_eq!(std::fs::read(&dest).unwrap(), original_output);

    let failure = dir.path().join("failure.mcap");
    let cases = [
        (good_rules.as_slice(), vec![], "重复字段"),
        (
            br#"{"/drive":["/misspelled"]}"#,
            vec!["--t1", "3000000000"],
            "从未找到",
        ),
        (br#"{"/unknown":["/speed"]}"#, vec![], "不存在"),
        (br#"{"/opaque":["/speed"]}"#, vec![], "不支持 JSON 脱敏"),
    ];
    for (rules, flags, error) in cases {
        std::fs::write(&policy, rules).unwrap();
        let result = export(&failure, &flags);
        assert_eq!(code(&result), 1, "{}", stderr(&result));
        assert!(stderr(&result).contains(error), "{}", stderr(&result));
        assert!(!failure.exists());
        assert!(!std::fs::read_dir(dir.path()).unwrap().any(|entry| entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".traxis-export-")));
    }
}

#[test]
fn export_mcap_projects_binary_messages_without_publish_on_failure() {
    use prost_reflect::prost::Message;
    use prost_reflect::prost_types::{
        field_descriptor_proto::{Label, Type},
        DescriptorProto, FieldDescriptorProto, FileDescriptorProto, FileDescriptorSet,
    };
    use xv_record::{McapRecorder, RecordOptions, RecordingChannel, RecordingMessage};

    let field = |name: &str, number, kind: Type| FieldDescriptorProto {
        name: Some(name.into()),
        number: Some(number),
        r#type: Some(kind as i32),
        ..Default::default()
    };
    let descriptors = FileDescriptorSet {
        file: vec![FileDescriptorProto {
            name: Some("redaction.proto".into()),
            package: Some("synthetic".into()),
            syntax: Some("proto3".into()),
            message_type: vec![
                DescriptorProto {
                    name: Some("Frame".into()),
                    field: vec![
                        field("measurement", 1, Type::Uint64),
                        field("secret", 2, Type::String),
                        FieldDescriptorProto {
                            label: Some(Label::Repeated as i32),
                            type_name: Some(".synthetic.Actor".into()),
                            ..field("actors", 3, Type::Message)
                        },
                    ],
                    ..Default::default()
                },
                DescriptorProto {
                    name: Some("Actor".into()),
                    field: vec![
                        field("id", 1, Type::Int32),
                        field("secret", 2, Type::String),
                    ],
                    ..Default::default()
                },
            ],
            ..Default::default()
        }],
    }
    .encode_to_vec();
    let ros_def = b"uint64 measurement\nstring secret\nexample/Actor[] actors\n==============\nMSG: example/Actor\nint32 id\nstring secret\n";
    let mut protobuf = vec![0x08];
    protobuf.extend([0xff; 9]); // UINT64_MAX, all bits preserved in the JSON output.
    protobuf.extend([0x01, 0x12, 1, b'x', 0x1a, 5, 8, 12, 0x12, 1, b'x']);
    protobuf.extend([0x42, 1, b'y']); // Unknown source field, never copied into output.
    let ros1 = [
        u64::MAX.to_le_bytes().as_slice(),
        &1u32.to_le_bytes(),
        b"x",
        &1u32.to_le_bytes(),
        &13i32.to_le_bytes(),
        &1u32.to_le_bytes(),
        b"x",
    ]
    .concat();
    let cdr = [
        [0, 1, 0, 0].as_slice(),
        &u64::MAX.to_le_bytes(),
        &2u32.to_le_bytes(),
        b"x\0",
        b"12", // CDR alignment bytes must never survive JSON projection.
        &1u32.to_le_bytes(),
        &14i32.to_le_bytes(),
        &2u32.to_le_bytes(),
        b"x\0",
    ]
    .concat();
    let mut malformed = cdr.clone();
    malformed[1] = 3; // PL_CDR is not the sequential CDR layout in the .msg.
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("source.mcap");
    let pkg = dir.path().join("package");
    let output = dir.path().join("share.mcap");
    let policy = dir.path().join("fields.json");

    let mut rec = McapRecorder::<std::fs::File>::start(&source, RecordOptions::default()).unwrap();
    for (id, name, encoding, schema_name, schema_encoding, schema, bytes) in [
        (
            1,
            "/proto",
            "protobuf",
            "synthetic.Frame",
            "protobuf",
            descriptors.as_slice(),
            protobuf,
        ),
        (
            2,
            "/ros1",
            "ros1",
            "example/Frame",
            "ros1msg",
            ros_def.as_slice(),
            ros1,
        ),
        (
            3,
            "/ros2",
            "cdr",
            "example/msg/Frame",
            "ros2msg",
            ros_def.as_slice(),
            cdr,
        ),
        (
            4,
            "/incompatible",
            "cdr",
            "example/msg/Frame",
            "ros2msg",
            ros_def.as_slice(),
            malformed,
        ),
    ] {
        rec.add_schema(id, schema_name, schema_encoding, schema)
            .unwrap();
        rec.add_channel_with_metadata(
            RecordingChannel {
                id,
                schema_id: id,
                topic: name.into(),
                message_encoding: encoding.into(),
                track_id: 0,
            },
            &std::collections::BTreeMap::from([("private".into(), "channel context".into())]),
        )
        .unwrap();
        rec.record_message(RecordingMessage {
            channel_id: id,
            sequence: u32::from(id) + 10,
            log_time_ns: u64::from(id) * 1_000_000,
            publish_time_ns: u64::from(id) * 1_000_000 - 5,
            data: bytes,
        })
        .unwrap();
    }
    rec.finish().unwrap();
    let original = std::fs::read(&source).unwrap();
    let result = xv(&[
        "convert",
        source.to_str().unwrap(),
        "-o",
        pkg.to_str().unwrap(),
    ]);
    assert_eq!(code(&result), 0, "{}", stderr(&result));

    let policy_for = |names: &[&str]| {
        let fields: std::collections::BTreeMap<_, _> = names
            .iter()
            .map(|name| (*name, ["/measurement", "/actors/*/id"]))
            .collect();
        std::fs::write(&policy, serde_json::to_vec(&fields).unwrap()).unwrap();
    };
    let export = |destination: &std::path::Path, flag: &str| {
        xv(&[
            "export-mcap",
            pkg.to_str().unwrap(),
            flag,
            policy.to_str().unwrap(),
            "-o",
            destination.to_str().unwrap(),
        ])
    };
    policy_for(&["/proto", "/ros1", "/ros2"]);
    let result = export(&output, "--redact-fields");
    assert_eq!(code(&result), 0, "{}", stderr(&result));
    let summary = xv_mcap::read_summary(&output).unwrap();
    assert!(summary.schemas.is_empty());
    assert_eq!(summary.channels.len(), 3);
    assert!(summary
        .channels
        .iter()
        .all(|ch| ch.message_encoding == "json" && ch.schema_id == 0 && ch.metadata.is_empty()));
    let mut messages = xv_mcap::MessageStream::open(&output).unwrap();
    for id in 1..=3 {
        let message = messages.next_ref().unwrap().unwrap();
        let expected = serde_json::json!({"measurement":u64::MAX, "actors":[{"id":id + 11}]});
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(message.data).unwrap(),
            expected
        );
        assert_eq!(message.sequence, id + 10);
        assert_eq!(message.log_time_ns, u64::from(id) * 1_000_000);
        assert_eq!(message.publish_time_ns, u64::from(id) * 1_000_000 - 5);
    }
    assert!(messages.next_ref().unwrap().is_none());

    let rejected = dir.path().join("rejected.mcap");
    assert_eq!(code(&export(&rejected, "--redact-json")), 1);
    policy_for(&["/proto", "/incompatible"]);
    let result = export(&rejected, "--redact-fields");
    assert_eq!(code(&result), 1, "{}", stderr(&result));
    assert!(stderr(&result).contains("普通 CDR1"), "{}", stderr(&result));
    assert!(!rejected.exists());
    assert_eq!(std::fs::read(&source).unwrap(), original);
    assert!(!std::fs::read_dir(dir.path()).unwrap().any(|entry| entry
        .unwrap()
        .file_name()
        .to_string_lossy()
        .starts_with(".traxis-export-")));
}

#[test]
fn export_mcap_projects_ros_idl_and_xcdr_without_publishing_malformed_messages() {
    use xv_record::{McapRecorder, RecordOptions, RecordingChannel, RecordingMessage};

    let positional =
        b"module auto_test { module msg { struct Telemetry { uint32 speed; string secret; }; }; };";
    let mutable = b"module auto_test { module msg { @mutable struct Telemetry { @id(2) uint32 speed; @id(8) string secret; }; }; };";
    let plain_cdr2 = [0, 7, 0, 0, 25, 0, 0, 0, 2, 0, 0, 0, b'x', 0];
    let pl_cdr = [
        0, 2, 0, 0, // Big endian.
        0, 8, 0, 6, 0, 0, 0, 2, b'x', 0, 71, 72, 0, 2, 0, 4, 0, 0, 0, 26, 0x7f, 2, 0, 0,
    ];
    let pl_cdr2 = [
        0, 0x0b, 0, 0, 22, 0, 0, 0, 2, 0, 0, 0x20, 27, 0, 0, 0, 8, 0, 0, 0x40, 6, 0, 0, 0, 2, 0, 0,
        0, b'x', 0,
    ];
    let mut unknown_required_member = pl_cdr2;
    unknown_required_member[8] = 9;
    unknown_required_member[11] |= 0x80;
    let mut duplicate_id = pl_cdr2;
    duplicate_id[16] = 2;
    let dir = tempfile::tempdir().unwrap();
    let input = dir.path().join("synthetic.mcap");
    let xvp = dir.path().join("synthetic-xvp");
    let output = dir.path().join("projected.mcap");
    let policy = dir.path().join("policy.json");
    let mut recorder =
        McapRecorder::<std::fs::File>::start(&input, RecordOptions::default()).unwrap();
    for (index, (topic, schema, payload)) in [
        ("/plain", &positional[..], &plain_cdr2[..]),
        ("/pl_cdr", &mutable[..], &pl_cdr[..]),
        ("/pl_cdr2", &mutable[..], &pl_cdr2[..]),
        ("/truncated", &mutable[..], &pl_cdr2[..pl_cdr2.len() - 1]),
        ("/required", &mutable[..], &unknown_required_member[..]),
        ("/duplicate", &mutable[..], &duplicate_id[..]),
    ]
    .into_iter()
    .enumerate()
    {
        let id = index as u16 + 1;
        recorder
            .add_schema(id, "auto_test/msg/Telemetry", "ros2idl", schema)
            .unwrap();
        recorder
            .add_channel(RecordingChannel {
                id,
                schema_id: id,
                topic: topic.into(),
                message_encoding: "cdr".into(),
                track_id: 0,
            })
            .unwrap();
        recorder
            .record_message(RecordingMessage {
                channel_id: id,
                sequence: u32::from(id) + 10,
                log_time_ns: u64::from(id) * 1_000_000,
                publish_time_ns: u64::from(id) * 1_000_000 - 3,
                data: payload.to_vec(),
            })
            .unwrap();
    }
    recorder.finish().unwrap();
    let original = std::fs::read(&input).unwrap();
    let converted = xv(&[
        "convert",
        input.to_str().unwrap(),
        "-o",
        xvp.to_str().unwrap(),
    ]);
    assert_eq!(code(&converted), 0, "{}", stderr(&converted));

    let project = |topics: &[&str], output: &std::path::Path| {
        let allowlist = topics
            .iter()
            .map(|topic| (*topic, ["/speed"]))
            .collect::<std::collections::BTreeMap<_, _>>();
        std::fs::write(&policy, serde_json::to_vec(&allowlist).unwrap()).unwrap();
        xv(&[
            "export-mcap",
            xvp.to_str().unwrap(),
            "--redact-fields",
            policy.to_str().unwrap(),
            "-o",
            output.to_str().unwrap(),
        ])
    };

    let result = project(&["/plain", "/pl_cdr", "/pl_cdr2"], &output);
    assert_eq!(code(&result), 0, "{}", stderr(&result));
    let summary = xv_mcap::read_summary(&output).unwrap();
    assert!(summary.schemas.is_empty());
    assert_eq!(summary.channels.len(), 3);
    assert!(summary
        .channels
        .iter()
        .all(|ch| ch.schema_id == 0 && ch.message_encoding == "json"));
    let mut messages = xv_mcap::MessageStream::open(&output).unwrap();
    for id in 1..=3 {
        let message = messages.next_ref().unwrap().unwrap();
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(message.data).unwrap(),
            serde_json::json!({"speed":24 + id})
        );
        assert_eq!(message.log_time_ns, u64::from(id) * 1_000_000);
        assert_eq!(message.publish_time_ns, u64::from(id) * 1_000_000 - 3);
        assert_eq!(message.sequence, id + 10);
    }
    assert!(messages.next_ref().unwrap().is_none());

    let rejected = dir.path().join("rejected.mcap");
    for (topic, expected) in [
        ("/truncated", "负载截断"),
        ("/required", "必识别成员"),
        ("/duplicate", "重复成员 ID"),
    ] {
        let result = project(&["/plain", topic], &rejected);
        assert_eq!(code(&result), 1, "{}", stderr(&result));
        assert!(stderr(&result).contains(expected), "{}", stderr(&result));
        assert!(!rejected.exists());
    }
    assert_eq!(std::fs::read(&input).unwrap(), original);
    assert!(!std::fs::read_dir(dir.path()).unwrap().any(|entry| entry
        .unwrap()
        .file_name()
        .to_string_lossy()
        .starts_with(".traxis-export-")));
}
