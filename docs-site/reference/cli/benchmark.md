# xvdata benchmark

Report open and index readiness times as JSON, then sample up to 64 block prefixes of up to 64 KiB each in interleaved order. Times are in nanoseconds with OS caching enabled. Decoding and network latency are excluded.

```sh
xvdata benchmark <pkg-dir|pkg.xvp>
```
