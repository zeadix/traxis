use xv_format::bytes::Reader;
use xv_record::{McapRecorder, RecordOptions, RecordingChannel, RecordingMessage, MCAP_MAGIC};

// Read inside the record boundary. xv-mcap currently consumes just the fixed
// fields, so a round trip through that reader alone misses a truncated map.
fn channel_counts(bytes: &[u8]) -> Vec<(u16, u64)> {
    let mut records = Reader::new(&bytes[MCAP_MAGIC.len()..]);
    loop {
        let opcode = records.u8().unwrap();
        let size = records.u64().unwrap() as usize;
        let payload = records.bytes(size).unwrap();
        if opcode == xv_mcap::OP_STATISTICS {
            let mut stats = Reader::new(payload);
            stats.bytes(42).unwrap(); // fixed fields up to and including message_end_time
            let mut counts = Reader::new(stats.len_prefixed_bytes().unwrap());
            assert_eq!(stats.remaining(), 0);
            let mut entries = Vec::new();
            while counts.remaining() > 0 {
                entries.push((counts.u16().unwrap(), counts.u64().unwrap()));
            }
            return entries;
        }
        assert_ne!(opcode, xv_mcap::OP_FOOTER, "missing Statistics");
    }
}

#[test]
fn statistics_preserves_empty_channel_map() {
    let recorder = McapRecorder::start_in_memory(RecordOptions::default()).unwrap();
    assert!(channel_counts(&recorder.finish_into_vec().unwrap()).is_empty());
}

#[test]
fn statistics_counts_messages_across_chunks() {
    let mut recorder = McapRecorder::start_in_memory(RecordOptions {
        chunk_target_bytes: 1,
        zstd_level: 0,
    })
    .unwrap();
    for id in [7, 401, 2] {
        recorder
            .add_channel(RecordingChannel {
                id,
                schema_id: 0,
                topic: format!("/sensor/{id}"),
                message_encoding: "json".into(),
                track_id: 0,
            })
            .unwrap();
    }
    for (i, channel_id) in [401, 2, 401].into_iter().enumerate() {
        recorder
            .record_message(RecordingMessage {
                channel_id,
                sequence: i as u32,
                log_time_ns: i as u64,
                publish_time_ns: i as u64,
                data: b"{}".to_vec(),
            })
            .unwrap();
    }
    assert_eq!(
        channel_counts(&recorder.finish_into_vec().unwrap()),
        [(2, 1), (7, 0), (401, 2)]
    );
}
