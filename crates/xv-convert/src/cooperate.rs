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

// Involuntary time on the run queue already gives CPU time to other
// processes. Avoid a double penalty under moderate contention. If the
// thread spends half the interval waiting, keep the full handoff to
// protect playback on a saturated machine.
fn handoff(old: u64, new: u64, elapsed: Duration) -> Duration {
    let queued = u128::from(new.saturating_sub(old));
    if !under_load(old, new, elapsed) {
        Duration::ZERO
    } else if queued * 4 > elapsed.as_nanos() && queued * 2 < elapsed.as_nanos() {
        PAUSE / 2
    } else {
        PAUSE
    }
}

pub struct CpuShare {
    wait: u64,
    sample: Instant,
    next: Instant,
    pause: Duration,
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
            pause: Duration::ZERO,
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
            self.pause = handoff(self.wait, wait, elapsed);
            self.wait = wait;
            self.sample = now;
        }
        self.next = if self.pause.is_zero() {
            now + SAMPLE
        } else {
            pause(self.pause) + QUANTUM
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
fn preemption_only_offsets_part_of_an_explicit_handoff() {
    assert_eq!(handoff(100, 0, SAMPLE), Duration::ZERO);
    assert_eq!(handoff(0, 10_000_000, SAMPLE), Duration::ZERO);
    assert_eq!(handoff(0, 25_000_000, SAMPLE), PAUSE);
    assert_eq!(handoff(0, 25_000_001, SAMPLE), PAUSE / 2);
    assert_eq!(handoff(0, 30_000_000, SAMPLE * 2), PAUSE);
    assert_eq!(handoff(0, 49_999_999, SAMPLE), PAUSE / 2);
    assert_eq!(handoff(0, 50_000_000, SAMPLE), PAUSE);
    assert_eq!(handoff(0, u64::MAX, SAMPLE), PAUSE);
}

#[test]
fn short_pauses_preserve_budget_and_never_catch_up_after_a_long_cell() {
    let start = Instant::now();
    let mut state = CpuShare {
        wait: 0,
        sample: start,
        next: start + SAMPLE,
        pause: Duration::ZERO,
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
