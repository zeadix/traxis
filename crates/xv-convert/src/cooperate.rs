//! On very small Linux CPU sets a serial compressor can still occupy half
//! the available cores. Give runnable peers short, bounded opportunities to
//! finish their work. Never renice, pin a thread or change the encoded data.
use std::time::{Duration, Instant};

const SAMPLE: Duration = Duration::from_millis(100);
const QUANTUM: Duration = Duration::from_millis(7);

// Cumulative nanoseconds runnable but not scheduled, excluding I/O and sleep.
fn wait_ns() -> Option<u64> {
    std::fs::read_to_string("/proc/thread-self/schedstat")
        .ok()?
        .split_whitespace()
        .nth(1)?
        .parse()
        .ok()
}

fn under_load(old: u64, new: u64, elapsed: Duration) -> bool {
    u128::from(new.saturating_sub(old)) * 10 > elapsed.as_nanos()
}

pub struct CpuShare {
    wait: u64,
    sample: Instant,
    next: Instant,
    busy: bool,
}

impl CpuShare {
    pub fn new() -> Option<Self> {
        if std::thread::available_parallelism().ok()?.get() > 2 {
            return None;
        }
        let wait = wait_ns()?;
        let sample = Instant::now();
        Some(Self {
            wait,
            sample,
            next: sample + SAMPLE,
            busy: false,
        })
    }

    // At message or validation block boundaries only. A large block or delayed callback never
    // accumulates sleep debt. If stats disappear, resume normal throughput.
    pub fn checkpoint(slot: &mut Option<Self>) {
        let Some(state) = slot else { return };
        let now = Instant::now();
        if now < state.next {
            return;
        }
        let elapsed = now.duration_since(state.sample);
        if elapsed >= SAMPLE {
            let Some(wait) = wait_ns() else {
                *slot = None;
                return;
            };
            state.busy = under_load(state.wait, wait, elapsed);
            state.wait = wait;
            state.sample = now;
        }
        if state.busy {
            std::thread::sleep(Duration::from_micros(2500));
            state.next = Instant::now() + QUANTUM;
        } else {
            state.next = now + SAMPLE;
        }
    }
}

#[test]
fn only_real_scheduler_contention_yields() {
    assert!(!under_load(5, 5, SAMPLE));
    assert!(!under_load(50, 0, SAMPLE));
    assert!(!under_load(0, 9_000_000, SAMPLE));
    assert!(under_load(0, 15_000_000, SAMPLE));
    assert!(!under_load(0, 15_000_000, SAMPLE * 2));
}
