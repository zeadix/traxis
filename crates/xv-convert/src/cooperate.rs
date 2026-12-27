//! On very small Linux CPU sets a serial compressor can still occupy half
//! the available cores. Give runnable peers short, bounded opportunities to
//! finish their work. Never renice, pin a thread or change the encoded data.
use std::time::{Duration, Instant};

const SAMPLE: Duration = Duration::from_millis(100);
// More frequent, shorter handoffs at safe boundaries. The requested pause
// fraction is at most 1/(4+1), below the old 2.5/(7+2.5) ceiling.
const QUANTUM: Duration = Duration::from_millis(4);
const PAUSE: Duration = Duration::from_millis(1);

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

    // No accumulated sleep debt. If scheduler statistics disappear, disable
    // cooperation for the remainder of this operation.
    pub fn checkpoint(slot: &mut Option<Self>) {
        let Some(state) = slot else { return };
        let next = state.check_at(Instant::now(), wait_ns, |pause| {
            std::thread::sleep(pause);
            Instant::now()
        });
        if next.is_none() {
            *slot = None;
        }
    }

    fn check_at(
        &mut self,
        now: Instant,
        wait: impl FnOnce() -> Option<u64>,
        pause: impl FnOnce(Duration) -> Instant,
    ) -> Option<()> {
        if now < self.next {
            return Some(());
        }
        let elapsed = now.duration_since(self.sample);
        if elapsed >= SAMPLE {
            let wait = wait()?;
            self.busy = under_load(self.wait, wait, elapsed);
            self.wait = wait;
            self.sample = now;
        }
        self.next = if self.busy {
            pause(PAUSE) + QUANTUM
        } else {
            now + SAMPLE
        };
        Some(())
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

#[test]
fn short_pauses_preserve_budget_and_never_catch_up_after_a_long_cell() {
    let start = Instant::now();
    let mut state = CpuShare {
        wait: 0,
        sample: start,
        next: start + SAMPLE,
        busy: false,
    };
    let mut paused = Duration::ZERO;
    // Model a dense stream of checkpoints without relying on scheduler timing.
    let mut now = start;
    while now < start + SAMPLE * 2 {
        state
            .check_at(
                now,
                || Some(20_000_000),
                |duration| {
                    paused += duration;
                    now + duration
                },
            )
            .unwrap();
        now += Duration::from_micros(100);
    }
    assert!(paused > Duration::ZERO);
    assert!(paused * 19 <= SAMPLE * 5); // previous upper bound: 2.5 / 9.5
    let delayed = now + SAMPLE * 3;
    let resumed = delayed + Duration::from_millis(8);
    state
        .check_at(
            delayed,
            || Some(120_000_000),
            |duration| {
                assert_eq!(duration, PAUSE);
                resumed
            },
        )
        .unwrap();
    assert_eq!(state.next, resumed + QUANTUM);
    state
        .check_at(
            resumed,
            || panic!("resampled early"),
            |_| panic!("sleep debt"),
        )
        .unwrap();
    assert!(state
        .check_at(resumed + SAMPLE, || None, |_| panic!("stats unavailable"))
        .is_none());
}
