# xvdata inspect

Time range, counts of channels, schemas, tracks and blocks, and the compression ratio of each track.

```sh
xvdata inspect <pkg-dir|pkg.xvp>
```

## Options

| Option | Description |
| --- | --- |
| `--json` | Print one line of JSON (fields aligned with the manifest) |
| `--verify` | Also verify the block header CRCs (entry CRCs for a single-file package) |
