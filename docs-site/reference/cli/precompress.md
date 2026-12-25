# xvdata precompress

Compresses `index.bin` and `manifest.json` in a directory, subdirectories included, into `.gz` neighbours that `xvdata serve` and nginx's `gzip_static` serve directly.

```sh
xvdata precompress <dir>
```

## Options

| Option | Description |
| --- | --- |
| `--force` | Redo the files whose `.gz` already exists |
