# xvdata validate

Structural references stay in range, time is monotonic and every block's CRC matches. The `.gz` neighbours written by `precompress` are checked as well.

```sh
xvdata validate <pkg-dir|pkg.xvp> [--source recording]
```

## Options

| Option | Description |
| --- | --- |
| ` --source &lt;recording&gt;` | Verify the SHA-256 digest of the source recording |
| ` --conformance &lt;dir&gt;` | Run the format conformance vectors in a directory instead of validating a single package (third-party implementations use them to check themselves) |
