// 一次性夹具生成：写 public/convert-fixture.mcap（run via cargo test -p xv-record --test write_fixture -- --nocapture）
use xv_record::{McapRecorder, RecordOptions, RecordingChannel, RecordingMessage};

#[test]
fn write_convert_fixture() {
    let mut rec = McapRecorder::start_in_memory(RecordOptions::default()).unwrap();
    rec.add_schema(1, "test/Cmd", "ros2msg", b"uint32 seq\nfloat64 v")
        .unwrap();
    rec.add_channel(RecordingChannel {
        id: 1,
        schema_id: 1,
        topic: "/cmd".into(),
        message_encoding: "cdr".into(),
        track_id: 0,
    })
    .unwrap();
    for i in 0..50u64 {
        // CDR 封装：4 字节封装头 + seq(u32) + v(f64)
        let mut data = vec![0u8, 1, 0, 0];
        data.extend_from_slice(&(i as u32).to_le_bytes());
        data.extend_from_slice(&(i as f64 * 0.5).to_le_bytes());
        rec.record_message(RecordingMessage {
            channel_id: 1,
            sequence: i as u32,
            log_time_ns: 1_000_000_000 + i * 100_000_000,
            publish_time_ns: 1_000_000_000 + i * 100_000_000,
            data,
        })
        .unwrap();
    }
    let bytes = rec.finish_into_vec().unwrap();
    let out = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../apps/web/public/convert-fixture.mcap"
    );
    let len = bytes.len();
    std::fs::write(out, &bytes).unwrap();
    println!("written {} bytes to {}", len, out);
}
